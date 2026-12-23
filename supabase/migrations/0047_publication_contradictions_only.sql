begin;

create or replace function public.publication_requirements_snapshot(
  p_revision public.article_revisions, p_owner uuid, p_lifecycle_token text
) returns jsonb language plpgsql stable set search_path = '' as $$
declare
  v_attempts jsonb := public.owner_review_attempts(p_revision.id);
  v_factual_job uuid := (v_attempts#>>'{results,factual}')::uuid;
  v_coverage jsonb := public.review_coverage_state(p_revision.id);
  v_latest public.jobs%rowtype;
  v_ids uuid[];
  v_failed_claims uuid[];
  v_incomplete boolean;
begin
  select j.* into v_latest from public.jobs j where j.revision_id = p_revision.id
    and j.owner_id = p_owner and j.kind = 'review' order by j.review_generation desc limit 1;
  -- A linked claim is rechecked on the revision that accepted its correction.
  -- Keep each failed attempt until that claim or a newer general check completes.
  with scoped as (
    select distinct on (j.review_finding_id) j.id, j.revision_id, j.review_generation,
      r.created_at as revision_created_at,
      j.status = 'succeeded' and public.review_phase_status(j, 'factual') = 'completed' as completed
    from public.jobs j
    join public.article_revisions r on r.id = j.revision_id
    where j.owner_id = p_owner and j.kind = 'review' and j.review_scope = 'claim'
      and j.status not in ('queued', 'running')
      and r.article_id = p_revision.article_id and r.locale = p_revision.locale and r.source_revision_id is null
      and (r.id = p_revision.id or public.review_same_visible(r.id, p_revision.id)
        or public.review_claim_anchor_matches(r.id, p_revision.id, j.payload->>'claimQuote'))
    order by j.review_finding_id, j.review_generation desc
  ), general as (
    select j.*, r.created_at as revision_created_at
    from public.review_coverage_jobs(p_revision.id) coverage
    join public.jobs j on j.id = coverage.general_id
    join public.article_revisions r on r.id = j.revision_id
    where public.review_phase_status(j, 'factual') = 'completed'
  )
  select coalesce(array_agg(scoped.id order by scoped.id), '{}') into v_failed_claims
  from scoped
  where not scoped.completed
    and not exists (
      select 1 from general where
        (general.revision_id = scoped.revision_id and general.review_generation > scoped.review_generation)
        or (general.revision_id <> scoped.revision_id and
          (general.revision_id = p_revision.id or general.revision_created_at > scoped.revision_created_at))
    );
  v_incomplete := (v_coverage->>'gap')::boolean or cardinality(v_failed_claims) > 0;

  select coalesce(array_agg(expected.id order by expected.id), '{}') into v_ids from (
    select f.id from public.review_findings f
      where f.revision_id = p_revision.id and f.job_id = v_factual_job and f.phase = 'factual'
        and f.outcome = 'challenged' and f.decision is distinct from 'accepted'
        and not exists (
          select 1 from public.review_superseded_factual_findings(p_revision.id, p_owner) superseded(id)
            where superseded.id = f.id
        )
    union
    select (c.finding->>'id')::uuid from public.review_continuity_rows(p_revision.id, p_owner, v_factual_job) c
      where c.finding->>'outcome' = 'challenged'
        -- The original statement may remain in continuity so its correction can
        -- be rechecked. Do not demand acknowledgment of removed text.
        and (c.finding->>'decision' is distinct from 'accepted'
          or strpos(p_revision.body, c.finding->>'quote') > 0
          or public.review_same_visible((c.finding->>'sourceRevisionId')::uuid, p_revision.id)
          or exists (select 1 from public.review_visible_text t where t.revision_id = p_revision.id
            and strpos(t.visible_text, c.finding->>'quote') > 0))
  ) expected;

  -- Keep the RPC's compatibility flag false and expose the coverage warning
  -- separately. Evidence gaps still participate in optimistic fencing.
  return jsonb_build_object('ids', v_ids, 'gap', false, 'incomplete', v_incomplete,
    'token', encode(sha256(convert_to(jsonb_build_array('contradictions-only', p_revision.id, p_revision.hash, p_lifecycle_token,
      v_latest.id, v_latest.status, v_latest.review_generation, v_attempts, v_coverage, v_failed_claims, v_incomplete, v_ids)::text, 'UTF8')), 'hex'));
end;
$$;

commit;
