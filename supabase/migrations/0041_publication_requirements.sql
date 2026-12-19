begin;

alter table public.publication_approvals
  add column acknowledged_gap boolean not null default false,
  add column requirements_token text check (requirements_token ~ '^[0-9a-f]{64}$');

create function public.publication_requirements_snapshot(
  p_revision public.article_revisions, p_owner uuid, p_lifecycle_token text
) returns jsonb language plpgsql stable set search_path = '' as $$
declare
  v_attempts jsonb := public.owner_review_attempts(p_revision.id);
  v_factual_job uuid := (v_attempts#>>'{results,factual}')::uuid;
  v_coverage jsonb := public.review_coverage_state(p_revision.id);
  v_latest public.jobs%rowtype;
  v_ids uuid[];
  v_failed_claims uuid[];
  v_gap boolean;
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
  v_gap := (v_coverage->>'gap')::boolean or cardinality(v_failed_claims) > 0;

  select coalesce(array_agg(expected.id order by expected.id), '{}') into v_ids from (
    select f.id from public.review_findings f
      where f.revision_id = p_revision.id and f.job_id = v_factual_job and f.phase = 'factual'
        and f.outcome in ('challenged', 'mixed', 'insufficient')
        and not exists (
          select 1 from public.review_superseded_factual_findings(p_revision.id, p_owner) superseded(id)
            where superseded.id = f.id
        )
    union
    select (c.finding->>'id')::uuid from public.review_continuity_rows(p_revision.id, p_owner, v_factual_job) c
      where c.finding->>'outcome' in ('challenged', 'mixed', 'insufficient')
  ) expected;

  return jsonb_build_object('ids', v_ids, 'gap', v_gap,
    'token', encode(sha256(convert_to(jsonb_build_array(p_revision.id, p_revision.hash, p_lifecycle_token,
      v_latest.id, v_latest.status, v_latest.review_generation, v_attempts, v_coverage, v_failed_claims, v_gap, v_ids)::text, 'UTF8')), 'hex'));
end;
$$;

create function public.owner_publication_requirements(p_revision_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_owner uuid := auth.uid();
  v_revision public.article_revisions%rowtype;
  v_lifecycle jsonb;
begin
  if v_owner is null or not exists (select 1 from public.owners where user_id = v_owner) then
    raise exception using errcode = '42501', message = 'UNAUTHORIZED';
  end if;
  select r.* into v_revision from public.article_revisions r
    join public.articles a on a.id = r.article_id and a.source_locale = r.locale
    join public.article_heads h on h.article_id = a.id and h.locale = a.source_locale and h.revision_id = r.id
    where r.id = p_revision_id and a.owner_id = v_owner and a.deleted_at is null and r.source_revision_id is null;
  if not found then raise exception using errcode = '40001', message = 'STALE'; end if;
  v_lifecycle := public.publication_lifecycle_snapshot(v_revision.article_id, v_revision.locale);
  return public.publication_requirements_snapshot(v_revision, v_owner, v_lifecycle->>'lifecycleToken');
end;
$$;

create function public.approve_and_publish_review_v4(
  p_revision_id uuid,
  p_expected_hash text,
  p_acknowledged_finding_ids uuid[],
  p_expected_review_job_id uuid,
  p_expected_review_status text,
  p_expected_lifecycle_token text,
  p_acknowledged_gap boolean,
  p_expected_requirements_token text
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_owner uuid := auth.uid();
  v_revision public.article_revisions%rowtype;
  v_publication_id uuid;
  v_source_locale text;
  v_review_job_id uuid;
  v_review_status text;
  v_requirements jsonb;
  v_expected_ids uuid[];
  v_publication public.publications%rowtype;
  v_event_id uuid;
  v_version bigint;
  v_lifecycle jsonb;
begin
  if v_owner is null or not exists (select 1 from public.owners where user_id = v_owner) then
    raise exception using errcode = '42501', message = 'UNAUTHORIZED';
  end if;
  select r.* into v_revision
    from public.article_revisions r join public.articles a on a.id = r.article_id
    where r.id = p_revision_id and a.owner_id = v_owner and a.deleted_at is null for update of a;
  if not found then raise exception using errcode = 'P0002', message = 'NOT_FOUND'; end if;
  select source_locale into v_source_locale from public.articles where id = v_revision.article_id;
  if v_revision.locale <> v_source_locale or v_revision.source_revision_id is not null then
    raise exception using errcode = '22023', message = 'ORIGINAL_ONLY';
  end if;

  -- The article lock serializes against whole-article withdrawal and
  -- other original publications. A pre-0018 promotion may have left a
  -- different original live or a historical translation in this locale.
  -- Never overwrite either as a side effect of the ordinary publish action.
  v_lifecycle := public.publication_lifecycle_snapshot(v_revision.article_id, v_source_locale);
  if (v_lifecycle->>'publicationSourceConflict')::boolean then
    raise exception using errcode = '40001', message = 'PUBLICATION_SOURCE_CONFLICT';
  end if;

  -- Retry the original acknowledgment only while that exact release is live.
  select p.id into v_publication_id from public.publications p
    join public.publication_approvals ack on ack.revision_id = p.revision_id and ack.locale = p.locale
    where p.article_id = v_revision.article_id and p.locale = v_revision.locale and p.revision_id = v_revision.id
      and p.hash = p_expected_hash and p.withdrawn_at is null and ack.approved_by = v_owner
      and ack.requirements_token = p_expected_requirements_token
      and p_acknowledged_finding_ids is not null and ack.acknowledged_gap = p_acknowledged_gap
      and ack.acknowledged_finding_ids = array(select id from unnest(p_acknowledged_finding_ids) as given(id) order by id);
  if found then return v_publication_id; end if;
  perform 1 from public.article_heads h where h.article_id = v_revision.article_id
    and h.locale = v_revision.locale and h.revision_id = v_revision.id;
  if not found or p_expected_hash is distinct from v_revision.hash then
    raise exception using errcode = '40001', message = 'STALE';
  end if;
  if p_expected_lifecycle_token is distinct from v_lifecycle->>'lifecycleToken' then
    raise exception using errcode = '40001', message = 'PUBLICATION_STALE';
  end if;
  select j.id, j.status into v_review_job_id, v_review_status
    from public.jobs j where j.revision_id = v_revision.id and j.kind = 'review'
    order by j.review_generation desc limit 1;
  if public.editorial_review_active(v_revision.id) then
    raise exception using errcode = '40001', message = 'REVIEW_ACTIVE';
  end if;
  if v_review_job_id is distinct from p_expected_review_job_id
    or v_review_status is distinct from p_expected_review_status then
    raise exception using errcode = '40001', message = 'REVIEW_STALE';
  end if;
  -- Read findings after taking the fence, while the locked article still
  -- guarantees this is the intended current head. Under READ COMMITTED the
  -- check sees any findings committed by an earlier holder of the fence.
  perform pg_catalog.pg_advisory_xact_lock(public.editorial_finding_lock_key(v_revision.id));
  v_requirements := public.publication_requirements_snapshot(v_revision, v_owner, v_lifecycle->>'lifecycleToken');
  if p_expected_requirements_token is distinct from v_requirements->>'token' then
    raise exception using errcode = '40001', message = 'REVIEW_STALE';
  end if;
  v_expected_ids := array(select id::uuid from jsonb_array_elements_text(v_requirements->'ids') as required(id) order by id::uuid);
  if p_acknowledged_gap is distinct from (v_requirements->>'gap')::boolean
    or p_acknowledged_finding_ids is null
    or v_expected_ids <> array(select id from unnest(p_acknowledged_finding_ids) as given(id) order by id) then
    raise exception using errcode = '22023', message = 'FINDINGS_UNACKNOWLEDGED';
  end if;

  -- A fresh read of an already live revision has no release side effects.
  select id into v_publication_id from public.publications where article_id = v_revision.article_id
    and locale = v_revision.locale and revision_id = v_revision.id
    and hash = p_expected_hash and withdrawn_at is null;
  if found then return v_publication_id; end if;

  insert into public.publication_approvals(article_id, revision_id, locale, revision_hash,
      acknowledged_finding_ids, acknowledged_gap, requirements_token, approved_by)
    values (v_revision.article_id, v_revision.id, v_revision.locale, v_revision.hash,
      v_expected_ids, p_acknowledged_gap, p_expected_requirements_token, v_owner)
    on conflict (revision_id, locale) do update set
      acknowledged_finding_ids = excluded.acknowledged_finding_ids,
      acknowledged_gap = excluded.acknowledged_gap,
      requirements_token = excluded.requirements_token,
      approved_by = excluded.approved_by,
      approved_at = excluded.approved_at;

  -- Explicit withdrawal makes the former translated URL unavailable.
  -- Preserve the exact withdrawn snapshot privately before reusing the
  -- locale's publication row for a new original.
  insert into public.article_edition_archive(article_id, snapshot)
    select p.article_id, to_jsonb(p) from public.publications p
    where p.article_id = v_revision.article_id and p.locale = v_source_locale
      and p.withdrawn_at is not null and p.source_revision_id is not null;

  -- Allocation and historical classification run under the locked article.
  select coalesce(max(publication_version), 0) + 1 into v_version
    from public.publication_outbox where article_id = v_revision.article_id;
  v_event_id := gen_random_uuid();

  insert into public.publications(article_id, revision_id, locale, title, slug, body, tags, hash, source_revision_id, source_pt_revision_id, published_at, withdrawn_at)
    values (v_revision.article_id, v_revision.id, v_revision.locale, v_revision.title, v_revision.slug,
      v_revision.body, v_revision.tags, v_revision.hash, v_revision.source_revision_id, v_revision.source_pt_revision_id, now(), null)
    on conflict (article_id, locale) do update set
      revision_id = excluded.revision_id, title = excluded.title, slug = excluded.slug,
      body = excluded.body, tags = excluded.tags, hash = excluded.hash,
      source_revision_id = excluded.source_revision_id, source_pt_revision_id = excluded.source_pt_revision_id,
      published_at = case when public.publications.revision_id = excluded.revision_id and public.publications.withdrawn_at is null
        then public.publications.published_at else excluded.published_at end, withdrawn_at = null
    returning * into v_publication;

  -- An unusual legacy array can still be published and copied faithfully.
  -- Dispatch validates the contract and fails only the delivery if invalid.
  insert into public.publication_outbox(event_id,article_id,publication_id,revision_id,publication_version,published_at,slug,snapshot,distribution_legacy)
    values (v_event_id,v_publication.article_id,v_publication.id,v_publication.revision_id,v_version,
      v_publication.published_at,v_publication.slug,
      jsonb_build_object('schemaVersion',1,'eventId',v_event_id,
        'eventType',case when not (v_lifecycle->>'wasPublished')::boolean then 'article.published' else 'article.updated' end,
        'articleId',v_publication.article_id,'publicationId',v_publication.id,'revisionId',v_publication.revision_id,
        'publicationVersion',v_version,'publishedAt',v_publication.published_at,'contentHash',v_publication.hash,
        'locale',v_publication.locale,'title',v_publication.title,'bodyMarkdown',v_publication.body,
        'tags',to_jsonb(v_publication.tags),'imageUrl',null),false);
  perform public.snapshot_buffer_distribution(v_event_id,v_owner,v_revision.id,(v_lifecycle->>'wasPublished')::boolean);
  return v_publication.id;
end;
$$;

revoke all on function public.approve_and_publish(uuid,text,uuid[]),
  public.approve_and_publish_review_v2(uuid,text,uuid[],uuid,text),
  public.approve_and_publish_review_v3(uuid,text,uuid[],uuid,text,text),
  public.publication_requirements_snapshot(public.article_revisions,uuid,text),
  public.owner_publication_requirements(uuid),
  public.approve_and_publish_review_v4(uuid,text,uuid[],uuid,text,text,boolean,text)
  from public, anon, authenticated, service_role;
grant execute on function public.owner_publication_requirements(uuid),
  public.approve_and_publish_review_v4(uuid,text,uuid[],uuid,text,text,boolean,text) to authenticated;

commit;
