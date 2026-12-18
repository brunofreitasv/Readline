begin;

alter table public.jobs add column review_scope text not null default 'full'
  check (review_scope in ('full', 'editorial', 'factual') and (kind = 'review' or review_scope = 'full'));

create function public.review_phase_status(p_job public.jobs, p_phase text)
returns text language sql stable set search_path = '' as $$
  select case
    when p_job.checkpoint->>'version' = '2'
      and p_job.checkpoint->>(p_phase || 'Status') in ('completed','disabled','unavailable','failed','cancelled')
      then p_job.checkpoint->>(p_phase || 'Status')
    when p_job.status = 'running' and p_job.review_scope = 'full' and p_phase = 'factual'
      and coalesce(p_job.checkpoint->>'nextPhase','editorial') = 'editorial' then 'queued'
    when p_job.status in ('queued','running','cancelled','failed') then p_job.status
    when p_job.status = 'uncertain' then 'failed'
    else 'not_started'
  end;
$$;

-- Checkpoints mark completed results in the transaction that writes findings.
create function public.review_phase_origin(p_revision_id uuid, p_phase text)
returns uuid language sql stable set search_path = '' as $$
  select j.id from public.jobs j
    where j.revision_id = p_revision_id and j.kind = 'review'
      and (j.review_scope = 'full'
        or (j.review_scope = p_phase and j.status = 'succeeded'
          and public.review_phase_status(j,p_phase) = 'completed'))
    order by j.review_generation desc limit 1;
$$;

create function public.owner_review_attempts(p_revision_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_owner uuid := auth.uid();
  v_editorial public.jobs;
  v_factual public.jobs;
begin
  if v_owner is null or not exists (select 1 from public.owners where user_id = v_owner) then
    raise exception using errcode = '42501', message = 'UNAUTHORIZED';
  end if;
  if not exists (select 1 from public.article_revisions r join public.articles a on a.id = r.article_id
    join public.article_heads h on h.article_id = a.id and h.locale = a.source_locale and h.revision_id = r.id
    where r.id = p_revision_id and a.owner_id = v_owner and a.deleted_at is null
      and r.locale = a.source_locale and r.source_revision_id is null) then
    raise exception using errcode = '40001', message = 'STALE';
  end if;

  select j.* into v_editorial from public.jobs j where j.revision_id = p_revision_id and j.owner_id = v_owner
    and j.kind = 'review' and j.review_scope in ('full','editorial') order by j.review_generation desc limit 1;
  select j.* into v_factual from public.jobs j where j.revision_id = p_revision_id and j.owner_id = v_owner
    and j.kind = 'review' and j.review_scope in ('full','factual') order by j.review_generation desc limit 1;

  return jsonb_build_object(
    'editorial', case when v_editorial.id is not null then jsonb_build_object(
      'jobId',v_editorial.id,'status',public.review_phase_status(v_editorial,'editorial'),'generation',v_editorial.review_generation) end,
    'factual', case when v_factual.id is not null then jsonb_build_object(
      'jobId',v_factual.id,'status',public.review_phase_status(v_factual,'factual'),'generation',v_factual.review_generation) end,
    'observedSearch', case when jsonb_typeof(v_factual.checkpoint->'calls') = 'array' then exists (
      select 1 from jsonb_array_elements(v_factual.checkpoint->'calls') as c(call)
        where jsonb_typeof(c.call#>'{usage,searchRequests}') = 'number'
          and (c.call#>'{usage,searchRequests}') <> '0'::jsonb
    ) else false end,
    'results', jsonb_build_object(
      'editorial', public.review_phase_origin(p_revision_id,'editorial'),
      'factual', public.review_phase_origin(p_revision_id,'factual'),
      'legacy', public.review_phase_origin(p_revision_id,'legacy')));
end;
$$;

create function public.retry_review_phase(p_revision_id uuid, p_phase text, p_expected_generation bigint)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_owner uuid := auth.uid();
  v_prior public.jobs;
  v_next uuid;
begin
  if v_owner is null or not exists (select 1 from public.owners where user_id = v_owner) then
    raise exception using errcode = '42501', message = 'UNAUTHORIZED';
  end if;
  if p_phase is null or p_phase not in ('editorial','factual') or p_expected_generation is null or p_expected_generation < 1 then
    raise exception using errcode = '22023', message = 'INVALID_REVIEW_PHASE';
  end if;
  perform 1 from public.article_revisions r join public.articles a on a.id = r.article_id
    where r.id = p_revision_id and a.owner_id = v_owner and a.deleted_at is null
      and r.locale = a.source_locale and r.source_revision_id is null and length(r.body) <= 100000
    for update of a;
  if not found then raise exception using errcode = 'P0002', message = 'NOT_FOUND'; end if;
  if not exists (select 1 from public.article_revisions r
    join public.article_heads h on h.article_id = r.article_id and h.locale = r.locale and h.revision_id = r.id
    where r.id = p_revision_id) then
    raise exception using errcode = '40001', message = 'STALE';
  end if;
  if public.editorial_review_active(p_revision_id) then
    raise exception using errcode = '40001', message = 'REVIEW_ACTIVE';
  end if;

  select j.* into v_prior from public.jobs j where j.revision_id = p_revision_id and j.owner_id = v_owner
    and j.kind = 'review' and j.review_scope in ('full',p_phase) order by j.review_generation desc limit 1;
  if v_prior.review_generation is distinct from p_expected_generation then
    raise exception using errcode = '40001', message = 'STALE';
  end if;
  insert into public.jobs(owner_id,revision_id,kind,payload,review_generation,review_scope)
    select v_owner,p_revision_id,'review',case when p_phase = 'factual' then v_prior.payload else '{}'::jsonb end,
      max(j.review_generation) + 1,p_phase
    from public.jobs j where j.revision_id = p_revision_id and j.kind = 'review'
    returning id into v_next;
  return v_next;
end;
$$;

revoke all on function public.review_phase_status(public.jobs,text), public.review_phase_origin(uuid,text),
  public.owner_review_attempts(uuid), public.retry_review_phase(uuid,text,bigint) from public,anon,authenticated,service_role;
grant execute on function public.owner_review_attempts(uuid), public.retry_review_phase(uuid,text,bigint) to authenticated;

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
    and kind <> 'distribution_preview' and lease_token = p_lease_token for update;
  if not found or v_job.lease_until <= clock_timestamp() then
    raise exception using errcode = '40001', message = 'STALE_LEASE';
  end if;
  if p_status is null or p_status not in ('queued', 'succeeded', 'failed', 'uncertain') then
    raise exception using errcode = '22023', message = 'INVALID_JOB_STATUS';
  end if;
  if v_job.kind = 'content_translation' and (p_status <> 'failed' or p_checkpoint is distinct from '{}'::jsonb) then
    raise exception using errcode='22023', message='INVALID_JOB_STATUS';
  end if;
  if v_job.kind = 'review' then
    if exists (select 1 from public.jobs j where j.revision_id = v_job.revision_id and j.kind = 'review'
        and j.review_generation > v_job.review_generation) then
      raise exception using errcode = '40001', message = 'STALE_LEASE';
    end if;
    if (p_status in ('queued','succeeded') or p_retry) and not exists (
      select 1 from public.article_revisions r join public.articles a on a.id = r.article_id
      join public.article_heads h on h.article_id = a.id and h.locale = a.source_locale and h.revision_id = r.id
      where r.id = v_job.revision_id and r.locale = a.source_locale and r.source_revision_id is null
        and a.owner_id = v_job.owner_id and a.deleted_at is null
    ) then
      raise exception using errcode = '40001', message = 'STALE_REVISION';
    end if;
    if v_job.review_scope <> 'full' and exists (
      select 1 from jsonb_array_elements(p_findings) f where f->>'phase' is distinct from v_job.review_scope
    ) then
      raise exception using errcode = '22023', message = 'INVALID_REVIEW_PHASE';
    end if;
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

create or replace function public.apply_editorial_suggestions(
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
  v_job_id := public.review_phase_origin(p_revision_id,'editorial');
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

create or replace function public.review_continuity_rows(p_revision_id uuid, p_owner uuid, p_current_job uuid)
returns table(finding jsonb, reuse_material boolean) language sql stable set search_path = '' as $$
  with target as (
    select r.* from public.article_revisions r
    join public.articles a on a.id = r.article_id and a.owner_id = p_owner and a.deleted_at is null and a.source_locale = r.locale
    join public.article_heads h on h.revision_id = r.id and h.article_id = a.id and h.locale = r.locale
    where r.id = p_revision_id and r.source_revision_id is null
  ), prior as materialized (
    select f.*, old.created_at as revision_created_at, j.review_generation, j.status as job_status, j.review_scope,
      coalesce(public.review_quote_context(old.title,old.body,f.quote) = public.review_quote_context(t.title,t.body,f.quote),false) as same_context,
      f.outcome in ('supported','challenged','mixed') and f.evidence <> '[]'::jsonb as material
    from target t
    join public.article_revisions old on old.article_id = t.article_id and old.locale = t.locale and old.source_revision_id is null
    join public.review_findings f on f.revision_id = old.id and f.phase = 'factual'
    join public.jobs j on j.id = f.job_id and j.revision_id = old.id and j.owner_id = p_owner and j.kind = 'review'
    where (old.id <> t.id or j.id is distinct from p_current_job)
      and f.quote <> '' and strpos(t.body,f.quote) > 0
      and not exists (
        select 1 from public.review_findings now_f
        where now_f.revision_id = t.id and now_f.job_id = p_current_job and now_f.phase = 'factual'
          and now_f.quote = f.quote and (old.id <> t.id or j.review_generation < (
            select current_job.review_generation from public.jobs current_job where current_job.id = p_current_job
          )) and (now_f.outcome in ('supported','challenged','mixed') and now_f.evidence <> '[]'::jsonb
            and public.review_quote_context(t.title,t.body,f.quote) is not null
            or f.outcome = 'insufficient')
      )
  ), relevant as (
    select distinct on (p.quote) p.*
    from prior p
    -- Findings are committed between assessments while the older job is still
    -- queued/running. Never hide those warnings. Active prior support cannot
    -- supersede a warning or be used to skip a new assessment.
    where p.outcome in ('challenged','mixed','insufficient')
      or (p.same_context and p.material and (p.job_status = 'succeeded'
        or (p.review_scope = 'full' and p.job_status not in ('queued','running'))))
    order by p.quote, (p.outcome = 'insufficient'), p.revision_created_at desc, p.revision_id desc,
      p.review_generation desc, p.created_at desc, p.id desc
  )
  select jsonb_build_object('id',r.id,'quote',r.quote,'category',r.category,'status',r.status,'explanation',r.explanation,
    'suggestion',case when r.same_context then r.suggestion else null end,'evidence',r.evidence,'decision',r.decision,
    'phase',r.phase,'editorialCategory',r.editorial_category,'outcome',r.outcome,'jobId',r.job_id,
    'sourceRevisionId',r.revision_id,'contextChanged',not r.same_context), r.same_context and r.material and r.job_status not in ('queued','running')
  from relevant r;
$$;

create or replace function public.owner_review_continuity(p_revision_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_owner uuid := auth.uid(); v_job uuid;
begin
  if v_owner is null or not exists (select 1 from public.owners where user_id=v_owner) then
    raise exception using errcode='42501', message='UNAUTHORIZED';
  end if;
  if not exists (select 1 from public.article_revisions r join public.articles a on a.id=r.article_id
      where r.id=p_revision_id and a.owner_id=v_owner and a.deleted_at is null) then
    raise exception using errcode='P0002', message='NOT_FOUND';
  end if;
  if not exists (select 1 from public.article_revisions r join public.articles a on a.id=r.article_id
    join public.article_heads h on h.article_id=a.id and h.locale=a.source_locale and h.revision_id=r.id
    where r.id=p_revision_id and r.locale=a.source_locale and r.source_revision_id is null) then
    raise exception using errcode='40001', message='STALE';
  end if;
  v_job := public.review_phase_origin(p_revision_id,'factual');
  return coalesce((select jsonb_agg(c.finding order by c.finding->>'quote')
    from public.review_continuity_rows(p_revision_id,v_owner,v_job) c),'[]'::jsonb);
end;
$$;

create or replace function public.approve_and_publish_review_v3(
  p_revision_id uuid,
  p_expected_hash text,
  p_acknowledged_finding_ids uuid[],
  p_expected_review_job_id uuid,
  p_expected_review_status text,
  p_expected_lifecycle_token text
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_owner uuid := auth.uid();
  v_revision public.article_revisions%rowtype;
  v_publication_id uuid;
  v_source_locale text;
  v_review_job_id uuid;
  v_review_status text;
  v_factual_job uuid;
  v_expected_ids uuid[];
  v_given_count integer;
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
  if p_expected_lifecycle_token is distinct from v_lifecycle->>'lifecycleToken' then
    raise exception using errcode = '40001', message = 'PUBLICATION_STALE';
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
  v_factual_job := public.review_phase_origin(v_revision.id,'factual');
  select coalesce(array_agg(expected.id order by expected.id), '{}') into v_expected_ids from (
    select f.id from public.review_findings f where f.revision_id = v_revision.id and f.job_id = case f.phase
      when 'editorial' then public.review_phase_origin(v_revision.id,'editorial')
      when 'factual' then v_factual_job
      else public.review_phase_origin(v_revision.id,'legacy')
    end
    union
    select (c.finding->>'id')::uuid from public.review_continuity_rows(v_revision.id,v_owner,v_factual_job) c
      where c.finding->>'outcome' in ('challenged','mixed','insufficient')
  ) expected;
  select count(distinct acknowledged.id) into v_given_count
    from unnest(coalesce(p_acknowledged_finding_ids, '{}')) as acknowledged(id);
  if cardinality(v_expected_ids) <> v_given_count
    or v_given_count <> coalesce(cardinality(p_acknowledged_finding_ids), 0)
    or not (v_expected_ids <@ coalesce(p_acknowledged_finding_ids, '{}')) then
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

commit;
