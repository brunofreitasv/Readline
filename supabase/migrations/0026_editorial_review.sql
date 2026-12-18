-- Add two explicit review phases without rewriting any historical findings.
begin;

alter table public.review_findings
  add column phase text,
  add column editorial_category text,
  add column outcome text,
  add constraint review_finding_phase_contract check ((
    (phase is null and editorial_category is null and outcome is null)
    or (phase = 'editorial' and category = 'opinion' and status = 'inconclusive'
      and editorial_category in ('clarity','structure','grammar','repetition','argument')
      and outcome = 'suggestion' and suggestion is not null and evidence = '[]'::jsonb)
    or (phase = 'factual' and editorial_category is null and category = 'fact' and suggestion is null
      and ((outcome = 'supported' and status = 'supported')
        or (outcome = 'challenged' and status = 'contradicted')
        or (outcome in ('mixed','insufficient') and status = 'inconclusive')))
  ) is true);

-- Backfill historical runs once. All future generations are allocated under
-- the same article row lock used by approval; transaction-start timestamps
-- cannot reorder a review which was queued later.
alter table public.jobs add column review_generation bigint;
with ranked as (
  select id, row_number() over (partition by revision_id order by created_at, id) as generation
  from public.jobs where kind = 'review'
)
update public.jobs j set review_generation = ranked.generation from ranked where ranked.id = j.id;
alter table public.jobs add constraint jobs_review_generation_contract check ((
  (kind = 'review' and revision_id is not null and review_generation > 0)
  or (kind <> 'review' and review_generation is null)
) is true);
create unique index jobs_review_generation_unique on public.jobs(revision_id, review_generation desc)
  where kind = 'review';

-- Call only with the corresponding article row lock held by the transaction.
-- A running job whose lease expired is still retryable until cancelled/reaped.
create function public.editorial_review_active(p_revision_id uuid)
returns boolean language sql set search_path = '' as $$
  select exists (
    select 1 from public.jobs
    where kind = 'review' and revision_id = p_revision_id and status in ('queued','running')
  );
$$;
revoke all on function public.editorial_review_active(uuid) from public, anon, authenticated, service_role;

create or replace function public.enqueue_job(p_kind text, p_revision_id uuid, p_payload jsonb default '{}')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_owner uuid := auth.uid();
  v_job public.jobs%rowtype;
  v_revision public.article_revisions%rowtype;
begin
  if v_owner is null or not exists (select 1 from public.owners where user_id = v_owner) then
    raise exception using errcode = '42501', message = 'UNAUTHORIZED';
  end if;
  if p_kind is null or p_kind not in ('review', 'adaptation_linkedin', 'adaptation_substack') then
    raise exception using errcode = '22023', message = 'INVALID_JOB_KIND';
  end if;
  select r.* into v_revision from public.article_revisions r join public.articles a on a.id = r.article_id
    where r.id = p_revision_id and a.owner_id = v_owner and a.deleted_at is null
      and length(r.body) <= 100000 for update of a;
  if not found then raise exception using errcode = 'P0002', message = 'NOT_FOUND'; end if;

  if p_kind = 'review' and not exists (
    select 1 from public.articles a join public.article_heads h on h.article_id = a.id and h.locale = a.source_locale
    where a.id = v_revision.article_id and h.revision_id = v_revision.id and v_revision.source_revision_id is null
  ) then
    raise exception using errcode = '40001', message = 'STALE';
  end if;

  insert into public.jobs (owner_id, revision_id, kind, payload, review_generation)
    values (v_owner, p_revision_id, p_kind, p_payload, case when p_kind = 'review' then
      coalesce((select max(j.review_generation) from public.jobs j where j.revision_id = p_revision_id and j.kind = 'review'), 0) + 1
    end)
    on conflict (revision_id, kind) where status in ('queued', 'running')
    do update set revision_id = excluded.revision_id
    returning * into v_job;
  return to_jsonb(v_job);
end;
$$;

create or replace function public.finish_job_step(
  p_job_id uuid, p_lease_token uuid, p_status text, p_checkpoint jsonb,
  p_error_code text default null, p_retry boolean default false, p_findings jsonb default '[]'
) returns void language plpgsql security definer set search_path = '' as $$
declare v_job public.jobs%rowtype;
begin
  -- Review transitions serialize with enqueue, apply and publish. Non-review
  -- kinds keep the existing worker lock order and response shape.
  perform 1 from public.jobs j join public.article_revisions r on r.id = j.revision_id
    join public.articles a on a.id = r.article_id
    where j.id = p_job_id and j.kind = 'review' for update of a;
  select * into v_job from public.jobs where id = p_job_id and status = 'running'
    and lease_token = p_lease_token for update;
  if not found or v_job.lease_until <= clock_timestamp() then
    raise exception using errcode = '40001', message = 'STALE_LEASE';
  end if;
  if p_status is null or p_status not in ('queued', 'succeeded', 'failed', 'uncertain') then
    raise exception using errcode = '22023', message = 'INVALID_JOB_STATUS';
  end if;
  if v_job.kind = 'content_translation' and (p_status <> 'failed' or p_checkpoint is distinct from '{}'::jsonb) then
    raise exception using errcode='22023', message='INVALID_JOB_STATUS';
  end if;
  if p_retry then
    p_status := case when v_job.attempts >= 3 then 'failed' else 'queued' end;
  end if;
  if v_job.kind = 'review' and (
    p_status = 'succeeded' or (p_status = 'queued' and not p_retry and p_checkpoint->>'version' = '2')
  ) then
    insert into public.review_findings (id, job_id, revision_id, quote, category, status, explanation, suggestion, evidence,
      phase, editorial_category, outcome)
      select f.id, v_job.id, v_job.revision_id, f.quote, f.category, f.status, f.explanation, f.suggestion, f.evidence,
        f.phase, f."editorialCategory", f.outcome
      from jsonb_to_recordset(p_findings) f(id uuid, quote text, category text, status text, explanation text,
        suggestion text, evidence jsonb, phase text, "editorialCategory" text, outcome text);
  end if;
  update public.jobs set status = p_status, checkpoint = p_checkpoint, error_code = p_error_code,
    attempts = case when p_status = 'queued' and not p_retry then 0 else attempts end,
    available_at = case when p_status = 'queued' and p_retry
      then now() + make_interval(secs => 60 * attempts) else now() end,
    lease_token = null, lease_until = null, updated_at = now()
    where id = v_job.id;
  update public.ai_usage_reservations set state = 'uncertain' where job_id = v_job.id and state = 'reserved';
end;
$$;

-- Historical records remain readable, but neither legacy mutator is a
-- callable path around the exact review generation and revision contracts.
revoke all on function public.decide_review_finding(uuid,text,text,text),
  public.approve_and_publish(uuid,text,uuid[]) from public, anon, authenticated, service_role;

-- Independently reconstruct the exact bytes; client input is not authority
-- for the body, hash, job, reviewed revision or edit coordinates.
create function public.apply_editorial_suggestions(
  p_revision_id uuid, p_expected_hash text, p_finding_ids uuid[], p_new_body text, p_new_hash text
) returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_owner uuid := auth.uid();
  v_revision public.article_revisions%rowtype;
  v_job_id uuid;
  v_body text;
  v_digest text;
  v_next_id uuid;
  v_right integer;
  v_count integer := 0;
  v_edit record;
begin
  if v_owner is null or not exists (select 1 from public.owners where user_id = v_owner) then
    raise exception using errcode = '42501', message = 'UNAUTHORIZED';
  end if;
  select r.* into v_revision from public.article_revisions r join public.articles a on a.id = r.article_id
    where r.id = p_revision_id and a.owner_id = v_owner and a.deleted_at is null for update of a;
  if not found then raise exception using errcode = 'P0002', message = 'NOT_FOUND'; end if;
  if v_revision.hash is distinct from p_expected_hash or v_revision.source_revision_id is not null or not exists (
    select 1 from public.articles a join public.article_heads h on h.article_id = a.id and h.locale = a.source_locale
      where a.id = v_revision.article_id and h.revision_id = v_revision.id and h.locale = v_revision.locale
  ) then raise exception using errcode = '40001', message = 'STALE'; end if;
  if public.editorial_review_active(p_revision_id) then
    raise exception using errcode = '40001', message = 'REVIEW_ACTIVE';
  end if;

  if coalesce(cardinality(p_finding_ids), 0) not between 1 and 10
    or cardinality(p_finding_ids) <> (select count(distinct id) from unnest(p_finding_ids) as requested(id))
  then raise exception using errcode = '22023', message = 'INVALID_SELECTION'; end if;
  select id into v_job_id from public.jobs where revision_id = p_revision_id and kind = 'review'
    order by review_generation desc limit 1;
  perform pg_catalog.pg_advisory_xact_lock(public.editorial_finding_lock_key(p_revision_id));

  v_body := v_revision.body;
  v_right := length(v_body) + 1;
  for v_edit in
    select f.quote, f.suggestion, strpos(v_revision.body, f.quote) as start
    from public.review_findings f where f.id = any(p_finding_ids) and f.revision_id = p_revision_id
      and f.job_id = v_job_id and f.phase = 'editorial' and f.outcome = 'suggestion' and f.decision is null
    order by start desc, f.id
    for update of f
  loop
    v_count := v_count + 1;
    if v_edit.quote = '' or v_edit.start = 0
      or strpos(substring(v_revision.body from v_edit.start + 1), v_edit.quote) > 0 then
      raise exception using errcode = '22023', message = 'AMBIGUOUS_QUOTE';
    end if;
    if v_edit.start + length(v_edit.quote) > v_right then
      raise exception using errcode = '22023', message = 'OVERLAPPING_SPANS';
    end if;
    if v_edit.quote = v_edit.suggestion then raise exception using errcode = '22023', message = 'NO_CHANGE'; end if;
    v_body := overlay(v_body placing v_edit.suggestion from v_edit.start for length(v_edit.quote));
    v_right := v_edit.start;
  end loop;
  if v_count <> cardinality(p_finding_ids) then raise exception using errcode = '22023', message = 'INVALID_SELECTION'; end if;
  if v_body = v_revision.body then raise exception using errcode = '22023', message = 'NO_CHANGE'; end if;
  if length(v_body) > 100000 then raise exception using errcode = '22023', message = 'INPUT_TOO_LARGE'; end if;
  if p_new_body is distinct from v_body then raise exception using errcode = '22023', message = 'BODY_MISMATCH'; end if;

  -- Match the existing revisionHash field order and compact JSON encoding.
  v_digest := encode(sha256(convert_to('{"articleId":' || to_json(v_revision.article_id)::text
    || ',"locale":' || to_json(v_revision.locale)::text || ',"title":' || to_json(v_revision.title)::text
    || ',"slug":' || to_json(v_revision.slug)::text || ',"body":' || to_json(v_body)::text
    || ',"tags":' || array_to_json(v_revision.tags)::text || ',"sourceRevisionId":null}', 'UTF8')), 'hex');
  if p_new_hash is distinct from v_digest then raise exception using errcode = '22023', message = 'HASH_MISMATCH'; end if;
  v_next_id := public.save_article_revision_v2(v_revision.article_id, v_revision.locale, v_revision.title,
    v_revision.slug, v_body, v_revision.tags, v_digest, null, p_revision_id);
  update public.review_findings set decision = 'accepted', accepted_revision_id = v_next_id
    where id = any(p_finding_ids);
  return v_next_id;
end;
$$;
revoke all on function public.apply_editorial_suggestions(uuid,text,uuid[],text,text) from public, anon, authenticated, service_role;
grant execute on function public.apply_editorial_suggestions(uuid,text,uuid[],text,text) to authenticated;

create function public.approve_and_publish_review_v2(
  p_revision_id uuid,
  p_expected_hash text,
  p_acknowledged_finding_ids uuid[],
  p_expected_review_job_id uuid,
  p_expected_review_status text
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_owner uuid := auth.uid();
  v_revision public.article_revisions%rowtype;
  v_publication_id uuid;
  v_source_locale text;
  v_review_job_id uuid;
  v_review_status text;
  v_expected_count integer;
  v_given_count integer;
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
  if exists (
    select 1 from public.publications p where p.article_id = v_revision.article_id and p.withdrawn_at is null
      and ((p.locale <> v_source_locale and p.source_revision_id is null)
        or (p.locale = v_source_locale and p.source_revision_id is not null))
  ) then
    raise exception using errcode = '40001', message = 'PUBLICATION_SOURCE_CONFLICT';
  end if;

  -- Retry an exact active snapshot without touching its publication timestamp.
  select id into v_publication_id from public.publications where article_id = v_revision.article_id
    and locale = v_revision.locale and revision_id = v_revision.id
    and hash = p_expected_hash and withdrawn_at is null;
  if found then return v_publication_id; end if;
  perform 1 from public.article_heads h where h.article_id = v_revision.article_id
    and h.locale = v_revision.locale and h.revision_id = v_revision.id;
  if not found or p_expected_hash is distinct from v_revision.hash then
    raise exception using errcode = '40001', message = 'STALE';
  end if;
  select j.id, j.status into v_review_job_id, v_review_status
    from public.jobs j where j.revision_id = v_revision.id and j.kind = 'review'
    order by j.review_generation desc limit 1;
  if v_review_status in ('queued', 'running') then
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
  select count(*) into v_expected_count from public.review_findings f where f.revision_id = v_revision.id and f.job_id = v_review_job_id;
  select count(distinct acknowledged.id) into v_given_count
    from unnest(coalesce(p_acknowledged_finding_ids, '{}')) as acknowledged(id);
  if v_expected_count <> v_given_count or v_given_count <> coalesce(cardinality(p_acknowledged_finding_ids), 0) or exists (
    select 1 from public.review_findings f where f.revision_id = v_revision.id and f.job_id = v_review_job_id
      and not (f.id = any(coalesce(p_acknowledged_finding_ids, '{}')))
  ) or exists (
    select 1 from unnest(coalesce(p_acknowledged_finding_ids, '{}')) as acknowledged(id)
      where not exists (select 1 from public.review_findings f where f.id = acknowledged.id and f.revision_id = v_revision.id and f.job_id = v_review_job_id)
  ) then
    raise exception using errcode = '22023', message = 'FINDINGS_UNACKNOWLEDGED';
  end if;

  insert into public.publication_approvals(article_id, revision_id, locale, revision_hash, acknowledged_finding_ids, approved_by)
    values (v_revision.article_id, v_revision.id, v_revision.locale, v_revision.hash,
      coalesce(p_acknowledged_finding_ids, '{}'), v_owner)
    -- A release after withdrawal is a new owner approval of this snapshot.
    -- The already-live no-effect retry above never reaches this write.
    on conflict (revision_id, locale) do update set
      acknowledged_finding_ids = excluded.acknowledged_finding_ids,
      approved_by = excluded.approved_by,
      approved_at = excluded.approved_at;

  -- Explicit withdrawal makes the former translated URL unavailable.
  -- Preserve the exact withdrawn snapshot privately before reusing the
  -- locale's publication row for a new original.
  insert into public.article_edition_archive(article_id, snapshot)
    select p.article_id, to_jsonb(p) from public.publications p
    where p.article_id = v_revision.article_id and p.locale = v_source_locale
      and p.withdrawn_at is not null and p.source_revision_id is not null;

  insert into public.publications(article_id, revision_id, locale, title, slug, body, tags, hash, source_revision_id, source_pt_revision_id, published_at, withdrawn_at)
    values (v_revision.article_id, v_revision.id, v_revision.locale, v_revision.title, v_revision.slug,
      v_revision.body, v_revision.tags, v_revision.hash, v_revision.source_revision_id, v_revision.source_pt_revision_id, now(), null)
    on conflict (article_id, locale) do update set
      revision_id = excluded.revision_id, title = excluded.title, slug = excluded.slug,
      body = excluded.body, tags = excluded.tags, hash = excluded.hash,
      source_revision_id = excluded.source_revision_id, source_pt_revision_id = excluded.source_pt_revision_id,
      published_at = case when public.publications.revision_id = excluded.revision_id and public.publications.withdrawn_at is null
        then public.publications.published_at else excluded.published_at end, withdrawn_at = null
    returning id into v_publication_id;
  return v_publication_id;
end;
$$;

revoke all on function public.approve_and_publish_review_v2(uuid,text,uuid[],uuid,text) from public, anon, authenticated, service_role;
grant execute on function public.approve_and_publish_review_v2(uuid,text,uuid[],uuid,text) to authenticated;

commit;
