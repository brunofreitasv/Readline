begin;

do $$
declare v_constraint name;
begin
  select c.conname into strict v_constraint from pg_constraint c
  where c.conrelid='public.jobs'::regclass and c.contype='c'
    and pg_get_constraintdef(c.oid) like '%review_scope%';
  execute format('alter table public.jobs drop constraint %I',v_constraint);
end;
$$;
alter table public.jobs
  add column review_finding_id uuid references public.review_findings(id),
  add constraint jobs_review_scope_check check (
    review_scope in ('full','editorial','factual','claim') and (kind = 'review' or review_scope = 'full')
    and ((review_scope = 'claim') = (review_finding_id is not null))
  );

-- The application renderer supplies these values for immutable revisions.
-- Owners can read renderer inputs through their RPC; only the server may fill
-- this cache. A missing value cannot resolve a change in Markdown.
create table public.review_visible_text (
  revision_id uuid primary key references public.article_revisions(id) on delete cascade,
  visible_text text not null
);
alter table public.review_visible_text enable row level security;
revoke all on table public.review_visible_text from public,anon,authenticated,service_role;

create table public.review_visible_replacements (
  finding_id uuid primary key references public.review_findings(id) on delete cascade,
  visible_text text not null
);
alter table public.review_visible_replacements enable row level security;
revoke all on table public.review_visible_replacements from public,anon,authenticated,service_role;

create function public.cache_review_visible_text(p_snapshots jsonb)
returns void language sql security definer set search_path = '' as $$
  insert into public.review_visible_text(revision_id,visible_text)
  select r.id,x.text from jsonb_to_recordset(p_snapshots) as x(id uuid, hash text, text text, replacement jsonb)
  join public.article_revisions r on r.id=x.id and r.hash=x.hash
  where x.replacement is null
  on conflict (revision_id) do nothing;

  insert into public.review_visible_replacements(finding_id,visible_text)
  select f.id,x.text from jsonb_to_recordset(p_snapshots) as x(id uuid, hash text, text text, replacement jsonb)
  join public.article_revisions source on source.id=x.id and source.hash=x.hash
  join public.review_findings f on f.revision_id=source.id and f.id=(x.replacement->>'findingId')::uuid
    and f.accepted_revision_id=(x.replacement->>'revisionId')::uuid and f.decision='accepted'
    and f.quote=x.replacement->>'quote' and f.suggestion=x.replacement->>'suggestion'
  on conflict (finding_id) do nothing;
$$;

create function public.review_same_visible(p_left uuid,p_right uuid)
returns boolean language sql stable set search_path = '' as $$
  select coalesce((
    select (l.title = r.title and l.body = r.body) or coalesce(vl.visible_text = vr.visible_text,false)
    from public.article_revisions l cross join public.article_revisions r
    left join public.review_visible_text vr on vr.revision_id=r.id
    left join public.review_visible_text vl on vl.revision_id=p_left
    where l.id=p_left and r.id=p_right
  ),false);
$$;

-- Raw quote uniqueness and matching context are required to carry evidence.
-- The block index prevents a formatting edit from moving the same raw quote
-- to another occurrence in an otherwise unchanged rendered document.
create function public.review_claim_anchor_matches(p_source uuid,p_target uuid,p_quote text)
returns boolean language sql stable set search_path = '' as $$
  select coalesce((
    select case
      when p_quote='' or strpos(source.body,p_quote)=0 or strpos(target.body,p_quote)=0 then false
      when source.body=target.body and source.title=target.title then
        strpos(substring(source.body from strpos(source.body,p_quote)+1),p_quote)=0
      else public.review_quote_context(source.title,source.body,p_quote)
        = public.review_quote_context(target.title,target.body,p_quote)
        and regexp_count(left(source.body,strpos(source.body,p_quote)-1),E'\\r?\\n[ \\t]*\\r?\\n(?:[ \\t]*\\r?\\n)*')
          = regexp_count(left(target.body,strpos(target.body,p_quote)-1),E'\\r?\\n[ \\t]*\\r?\\n(?:[ \\t]*\\r?\\n)*')
    end
    from public.article_revisions source cross join public.article_revisions target
    where source.id=p_source and target.id=p_target
  ),false);
$$;

-- A completed scoped result only describes its linked correction. Match
-- immutable provenance and carry it forward only while its context matches.
create function public.review_scoped_results(p_revision_id uuid, p_owner uuid)
returns setof public.review_findings language sql stable set search_path = '' as $$
  select distinct on (j.review_finding_id) f.*
  from public.article_revisions target
  join public.article_revisions checked on checked.article_id = target.article_id and checked.locale = target.locale
  join public.jobs j on j.revision_id = checked.id and j.owner_id = p_owner and j.review_scope = 'claim'
  join public.review_findings f on f.job_id = j.id and f.revision_id = checked.id and f.phase = 'factual'
  where target.id = p_revision_id and j.status = 'succeeded' and public.review_phase_status(j,'factual') = 'completed'
    and checked.source_revision_id is null
    and (public.review_same_visible(checked.id,target.id) or public.review_claim_anchor_matches(checked.id,target.id,f.quote))
    and not exists (
      select 1 from public.review_findings general
      where general.job_id = public.review_phase_origin(p_revision_id,'factual') and general.quote = f.quote
        and general.phase = 'factual' and public.review_claim_anchor_matches(checked.id,target.id,f.quote)
        and ((general.outcome in ('supported','challenged','mixed') and general.evidence <> '[]'::jsonb) or f.outcome='insufficient')
        and (checked.id <> target.id or (select g.review_generation from public.jobs g where g.id=general.job_id) > j.review_generation)
    )
  order by j.review_finding_id, checked.created_at desc, j.review_generation desc;
$$;

-- A later scoped check supersedes only the same claim in the general
-- result for this revision. IDs keep every unrelated finding and decision.
create function public.review_superseded_factual_findings(p_revision_id uuid,p_owner uuid)
returns setof uuid language sql stable set search_path = '' as $$
  select f.id from public.review_findings f
  join public.jobs general on general.id=f.job_id
  where f.revision_id=p_revision_id and f.phase='factual'
    and f.job_id=public.review_phase_origin(p_revision_id,'factual')
    and exists (
      select 1 from public.review_scoped_results(p_revision_id,p_owner) c
      join public.jobs scoped on scoped.id=c.job_id
      where c.revision_id=p_revision_id and c.quote=f.quote and scoped.review_generation>general.review_generation
        and public.review_claim_anchor_matches(c.revision_id,p_revision_id,f.quote)
        and ((c.outcome in ('supported','challenged','mixed') and c.evidence <> '[]'::jsonb) or f.outcome='insufficient')
    );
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
      select 1 from jsonb_array_elements(p_findings) f where f->>'phase' is distinct from case when v_job.review_scope = 'claim' then 'factual' else v_job.review_scope end
    ) then
      raise exception using errcode = '22023', message = 'INVALID_REVIEW_PHASE';
    end if;
  end if;
  if v_job.review_scope = 'claim' and (
    exists (select 1 from jsonb_array_elements(p_findings) f
      where f->>'quote' is distinct from v_job.payload->>'claimQuote')
    or (p_status = 'succeeded' and p_checkpoint->>'factualStatus' = 'completed'
      and jsonb_array_length(p_findings) <> 1)
    or (jsonb_array_length(p_findings) > 0 and (p_status <> 'succeeded'
      or p_checkpoint->>'factualStatus' is distinct from 'completed'))
  ) then
    raise exception using errcode = '22023', message = 'INVALID_SELECTION';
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

create function public.apply_review_edits(
  p_revision_id uuid, p_expected_hash text, p_finding_ids uuid[], p_new_body text, p_new_hash text, p_allow_factual boolean
) returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_owner uuid := auth.uid();
  v_revision public.article_revisions%rowtype;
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
  perform pg_catalog.pg_advisory_xact_lock(public.editorial_finding_lock_key(p_revision_id));

  v_body := v_revision.body;
  v_right := length(v_body) + 1;
  for v_edit in
    select f.quote, f.suggestion, strpos(v_revision.body, f.quote) as start
    from public.review_findings f where f.id = any(p_finding_ids) and f.revision_id = p_revision_id
      and f.decision is null
      and ((f.phase = 'editorial' and f.outcome = 'suggestion'
          and f.job_id = public.review_phase_origin(p_revision_id,'editorial'))
        or (p_allow_factual and f.phase = 'factual' and f.outcome in ('challenged','mixed') and f.suggestion is not null
          and (f.job_id = public.review_phase_origin(p_revision_id,'factual')
            or exists (select 1 from public.review_scoped_results(p_revision_id,v_owner) c where c.id = f.id))))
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

create or replace function public.apply_editorial_suggestions(
  p_revision_id uuid, p_expected_hash text, p_finding_ids uuid[], p_new_body text, p_new_hash text
) returns uuid language sql security definer set search_path = '' as $$
  select public.apply_review_edits(p_revision_id,p_expected_hash,p_finding_ids,p_new_body,p_new_hash,false);
$$;

create function public.apply_review_suggestions(
  p_revision_id uuid, p_expected_hash text, p_finding_ids uuid[], p_new_body text, p_new_hash text
) returns uuid language sql security definer set search_path = '' as $$
  select public.apply_review_edits(p_revision_id,p_expected_hash,p_finding_ids,p_new_body,p_new_hash,true);
$$;

create function public.recheck_review_claim(p_revision_id uuid, p_finding_id uuid)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_owner uuid := auth.uid();
  v_revision public.article_revisions%rowtype;
  v_finding public.review_findings%rowtype;
  v_job uuid;
  v_options jsonb;
  v_start integer;
begin
  if v_owner is null or not exists (select 1 from public.owners where user_id = v_owner) then
    raise exception using errcode = '42501', message = 'UNAUTHORIZED';
  end if;
  select r.* into v_revision from public.article_revisions r
    join public.articles a on a.id = r.article_id and a.owner_id = v_owner and a.deleted_at is null
    where r.id = p_revision_id and r.source_revision_id is null and r.locale = a.source_locale
    for update of a;
  if not found then raise exception using errcode = 'P0002', message = 'NOT_FOUND'; end if;
  if not exists (select 1 from public.article_heads where article_id = v_revision.article_id
    and locale = v_revision.locale and revision_id = p_revision_id) then
    raise exception using errcode = '40001', message = 'STALE';
  end if;
  if public.editorial_review_active(p_revision_id) then
    raise exception using errcode = '40001', message = 'REVIEW_ACTIVE';
  end if;
  select f.* into v_finding from public.review_findings f
    join public.article_revisions source on source.id = f.revision_id and source.article_id = v_revision.article_id
    where f.id = p_finding_id and f.accepted_revision_id = p_revision_id and f.decision = 'accepted'
      and f.phase = 'factual' and f.outcome in ('challenged','mixed') and f.suggestion is not null;
  if not found then raise exception using errcode = '22023', message = 'INVALID_SELECTION'; end if;
  v_start := strpos(v_revision.body,v_finding.suggestion);
  if v_start = 0 or strpos(substring(v_revision.body from v_start+1),v_finding.suggestion) > 0 then
    raise exception using errcode = '22023', message = 'AMBIGUOUS_QUOTE';
  end if;
  select j.payload->'reviewOptions' into v_options from public.jobs j where j.id=v_finding.job_id;
  insert into public.jobs(owner_id,revision_id,kind,payload,review_generation,review_scope,review_finding_id)
    select v_owner,p_revision_id,'review',jsonb_strip_nulls(jsonb_build_object('claimQuote',v_finding.suggestion,'reviewOptions',v_options)),
      coalesce(max(j.review_generation),0)+1,'claim',v_finding.id
    from public.jobs j where j.revision_id = p_revision_id and j.kind = 'review'
    returning id into v_job;
  return v_job;
end;
$$;

create function public.owner_applied_review_edits(p_revision_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_owner uuid := auth.uid(); v_result jsonb;
begin
  if v_owner is null or not exists (select 1 from public.owners where user_id=v_owner) then
    raise exception using errcode='42501', message='UNAUTHORIZED';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', f.id, 'quote', f.quote, 'suggestion', f.suggestion, 'evidence', f.evidence, 'phase', f.phase,
    'sourceRevisionId',f.revision_id,'recheckStatus',public.review_phase_status(j,'factual'),
    'canRecheck',f.phase = 'factual' and f.suggestion <> '' and strpos(r.body,f.suggestion)>0
      and strpos(substring(r.body from strpos(r.body,f.suggestion)+1),f.suggestion)=0)
      order by strpos(source.body,f.quote), f.id),'[]'::jsonb)
  into v_result from public.article_revisions r
    join public.articles a on a.id=r.article_id and a.owner_id=v_owner and a.deleted_at is null
    join public.review_findings f on f.accepted_revision_id=r.id and f.decision='accepted'
    join public.article_revisions source on source.id=f.revision_id and source.article_id=a.id
    left join lateral (select job.* from public.jobs job where job.revision_id=r.id and job.review_finding_id=f.id
      order by job.review_generation desc limit 1) j on true
    where r.id=p_revision_id;
  return v_result;
end;
$$;

create or replace function public.review_continuity_rows(p_revision_id uuid, p_owner uuid, p_current_job uuid)
returns table(finding jsonb, reuse_material boolean) language sql stable set search_path = '' as $$
  with target as (
    select r.* from public.article_revisions r
    join public.articles a on a.id = r.article_id and a.owner_id = p_owner and a.deleted_at is null and a.source_locale = r.locale
    join public.article_heads h on h.revision_id = r.id and h.article_id = a.id and h.locale = r.locale
    where r.id = p_revision_id and r.source_revision_id is null
  ), scoped as materialized (
    select f.* from target t cross join lateral public.review_scoped_results(t.id,p_owner) f
  ), prior as materialized (
    select f.*, old.created_at as revision_created_at, j.review_generation,
      case when j.review_scope = 'full' then j.status not in ('queued','running')
        else j.status = 'succeeded' and public.review_phase_status(j,'factual') = 'completed'
      end as material_eligible,
      public.review_same_visible(old.id,t.id) or public.review_claim_anchor_matches(old.id,t.id,f.quote) as same_context,
      public.review_claim_anchor_matches(old.id,t.id,f.quote) as same_anchor,
      f.outcome in ('supported','challenged','mixed') and f.evidence <> '[]'::jsonb as material
    from target t
    join public.article_revisions old on old.article_id = t.article_id and old.locale = t.locale and old.source_revision_id is null
    join public.review_findings f on f.revision_id = old.id and f.phase = 'factual'
    join public.jobs j on j.id = f.job_id and j.revision_id = old.id and j.owner_id = p_owner and j.kind = 'review'
    left join public.review_visible_text target_text on target_text.revision_id=t.id
    where (old.id <> t.id or j.id is distinct from p_current_job)
      and (j.review_scope <> 'claim' or (j.status='succeeded' and public.review_phase_status(j,'factual')='completed'))
      and not exists (
        select 1 from scoped c join public.jobs cj on cj.id=c.job_id
        where c.id=f.id or (
          -- The persisted correction link preserves identity when formatting changes the raw quote.
          (public.review_claim_anchor_matches(c.revision_id,t.id,c.quote)
            or (cj.review_finding_id=f.id and public.review_same_visible(c.revision_id,t.id)))
          and ((c.outcome in ('supported','challenged','mixed') and c.evidence <> '[]'::jsonb) or f.outcome='insufficient')
          and (cj.review_finding_id=f.id or (
            c.quote=f.quote and public.review_claim_anchor_matches(old.id,t.id,f.quote)
            and (old.id <> t.id or cj.review_generation > j.review_generation)
          ))
        )
      )
      and f.quote <> '' and (strpos(t.body,f.quote)>0
        or strpos(target_text.visible_text,f.quote)>0 or public.review_same_visible(old.id,t.id)
        or (f.accepted_revision_id is not null and f.suggestion is not null
          and (strpos(t.body,f.suggestion)>0 or public.review_same_visible(f.accepted_revision_id,t.id))))
      and not exists (
        select 1 from public.review_findings now_f
        where now_f.revision_id = t.id and now_f.job_id = p_current_job and now_f.phase = 'factual'
          and ((now_f.quote=f.quote and public.review_claim_anchor_matches(old.id,t.id,f.quote))
            or (now_f.quote=f.suggestion and public.review_claim_anchor_matches(f.accepted_revision_id,t.id,f.suggestion)))
          and (old.id <> t.id or j.review_generation < (
            select current_job.review_generation from public.jobs current_job where current_job.id = p_current_job
          )) and ((now_f.outcome in ('supported','challenged','mixed') and now_f.evidence <> '[]'::jsonb)
            or f.outcome='insufficient')
      )
  ), relevant as (
    select distinct on (p.quote) p.*
    from prior p
    -- Keep warnings from intermediate assessments. Material from a partial
    -- attempt becomes eligible for reuse once its factual phase completes.
    where p.outcome in ('challenged','mixed','insufficient')
      or (p.same_context and p.material and p.material_eligible)
    order by p.quote, (p.outcome = 'insufficient'), p.revision_created_at desc, p.revision_id desc,
      p.review_generation desc, p.created_at desc, p.id desc
  )
  select jsonb_build_object('id',r.id,'quote',r.quote,'category',r.category,'status',r.status,'explanation',r.explanation,
    'suggestion',case when r.same_context then r.suggestion else null end,'evidence',r.evidence,'decision',r.decision,
    'phase',r.phase,'editorialCategory',r.editorial_category,'outcome',r.outcome,'jobId',r.job_id,
    'sourceRevisionId',r.revision_id,'contextChanged',not r.same_context), r.same_anchor and r.material and r.material_eligible
  from relevant r
  union all
  select jsonb_build_object('id',r.id,'quote',r.quote,'category',r.category,'status',r.status,'explanation',r.explanation,
    'suggestion',r.suggestion,'evidence',r.evidence,'decision',r.decision,
    'phase',r.phase,'editorialCategory',r.editorial_category,'outcome',r.outcome,'jobId',r.job_id,
    'sourceRevisionId',r.revision_id,'contextChanged',false,'claimScoped',true,
    'supersedesFindingId',(
      select f.id from public.review_superseded_factual_findings(p_revision_id,p_owner) s(id)
      join public.review_findings f on f.id=s.id
      where r.revision_id=p_revision_id and f.quote=r.quote order by f.id limit 1
    )),
    public.review_claim_anchor_matches(r.revision_id,p_revision_id,r.quote)
      and r.outcome in ('supported','challenged','mixed') and r.evidence <> '[]'::jsonb
  from scoped r;
$$;



create function public.review_coverage_jobs(p_revision_id uuid)
returns table(general_id uuid, scoped_id uuid) language sql stable set search_path = '' as $$
  select general.id, scoped.id
  from public.article_revisions target
    join public.articles a on a.id=target.article_id and target.locale=a.source_locale and a.deleted_at is null
    left join lateral (
      select j.id from public.article_revisions r join public.jobs j on j.revision_id=r.id and j.owner_id=a.owner_id
      where r.article_id=a.id and r.locale=target.locale and r.source_revision_id is null
        and j.kind='review' and j.review_scope in ('full','factual')
      order by r.created_at desc,j.review_generation desc,r.id desc limit 1
    ) general on true
    left join lateral (
      select j.id from public.article_revisions r join public.jobs j on j.revision_id=r.id and j.owner_id=a.owner_id
      where r.article_id=a.id and r.locale=target.locale and r.source_revision_id is null
        and r.created_at <= target.created_at and j.review_scope='claim' and j.status='succeeded'
        and public.review_phase_status(j,'factual')='completed'
      order by r.created_at desc,j.review_generation desc,r.id desc limit 1
    ) scoped on true
  where target.id=p_revision_id and target.source_revision_id is null;
$$;

create function public.owner_review_coverage_input(p_revision_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_owner uuid := auth.uid();
begin
  if v_owner is null or not exists (select 1 from public.owners where user_id=v_owner) then
    raise exception using errcode='42501', message='UNAUTHORIZED';
  end if;
  if not exists (select 1 from public.article_revisions r join public.articles a on a.id=r.article_id
    join public.article_heads h on h.article_id=a.id and h.locale=a.source_locale and h.revision_id=r.id
    where r.id=p_revision_id and a.owner_id=v_owner and a.deleted_at is null and r.source_revision_id is null) then
    raise exception using errcode='40001', message='STALE';
  end if;
  return (
    with coverage as (
      select general.revision_id as general_revision_id, scoped.revision_id as scoped_revision_id,
        origin.id as finding_id, origin.revision_id as origin_revision_id
      from public.review_coverage_jobs(p_revision_id) c
      join public.jobs general on general.id=c.general_id
      left join public.jobs scoped on scoped.id=c.scoped_id
      left join public.review_findings origin on origin.id=scoped.review_finding_id
    ), inputs as (
      select jsonb_build_object('id',r.id,'hash',r.hash,'title',r.title,'body',r.body) as input
      from coverage c
      join public.article_revisions r on r.id in (p_revision_id,c.general_revision_id,c.scoped_revision_id,c.origin_revision_id)
      where not exists (select 1 from public.review_visible_text v where v.revision_id=r.id)
      union all
      select jsonb_build_object('id',r.id,'hash',r.hash,'title',r.title,'body',r.body,
        'replacement',jsonb_build_object('revisionId',c.scoped_revision_id,
          'findingId',f.id,'quote',f.quote,'suggestion',f.suggestion))
      from coverage c
      join public.article_revisions r on r.id=c.origin_revision_id
      join public.review_findings f on f.id=c.finding_id
      where not exists (select 1 from public.review_visible_replacements v where v.finding_id=f.id)
    )
    select coalesce(jsonb_agg(input),'[]'::jsonb) from inputs
  );
end;
$$;

create function public.review_coverage_state(p_revision_id uuid)
returns jsonb language sql stable set search_path = '' as $$
  select coalesce((
    select jsonb_build_object(
      'gap', case
        when general.id is null then scoped.id is not null
        when public.review_phase_status(general,'factual') <> 'completed' then true
        when public.review_same_visible(p_revision_id,general.revision_id) then false
        else not coalesce(
          public.review_same_visible(p_revision_id,scoped.revision_id)
          and public.review_same_visible(general.revision_id,origin.revision_id)
          and replacement.visible_text=new_text.visible_text
          and exists (
            select 1 from jsonb_array_elements(coalesce(scoped.checkpoint->'calls','[]')) c
            where jsonb_typeof(c#>'{usage,searchRequests}')='number' and (c#>>'{usage,searchRequests}')::numeric>0
          )
          and not exists (select 1 from public.jobs later
            where later.revision_id=scoped.revision_id and later.review_finding_id=scoped.review_finding_id
              and later.review_generation>scoped.review_generation),
          false)
      end,
      'checkedRevisionId', case when public.review_phase_status(general,'factual')='completed' then general.revision_id end,
      'claimOnly', scoped.id is not null and (general.id is null or not public.review_same_visible(p_revision_id,general.revision_id)))
    from public.review_coverage_jobs(p_revision_id) c
      left join public.jobs general on general.id=c.general_id
      left join public.jobs scoped on scoped.id=c.scoped_id
      left join public.review_findings origin on origin.id=scoped.review_finding_id
      left join public.review_visible_replacements replacement on replacement.finding_id=origin.id
      left join public.review_visible_text new_text on new_text.revision_id=scoped.revision_id
  ),'{"gap":false,"checkedRevisionId":null,"claimOnly":false}'::jsonb);
$$;

create function public.owner_review_coverage(p_revision_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.owner_review_coverage_input(p_revision_id);
  return public.review_coverage_state(p_revision_id);
end;
$$;

revoke all on function public.review_scoped_results(uuid,uuid), public.review_superseded_factual_findings(uuid,uuid),
  public.review_claim_anchor_matches(uuid,uuid,text), public.apply_review_edits(uuid,text,uuid[],text,text,boolean), public.apply_review_suggestions(uuid,text,uuid[],text,text),
  public.recheck_review_claim(uuid,uuid), public.owner_applied_review_edits(uuid), public.review_same_visible(uuid,uuid),
  public.cache_review_visible_text(jsonb), public.review_coverage_jobs(uuid), public.owner_review_coverage_input(uuid),
  public.review_coverage_state(uuid), public.owner_review_coverage(uuid) from public,anon,authenticated,service_role;
grant execute on function public.cache_review_visible_text(jsonb) to service_role;
grant execute on function public.apply_review_suggestions(uuid,text,uuid[],text,text), public.recheck_review_claim(uuid,uuid),
  public.owner_applied_review_edits(uuid), public.owner_review_coverage_input(uuid), public.owner_review_coverage(uuid) to authenticated;

commit;
