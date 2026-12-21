begin;

create or replace function public.enqueue_scoped_review(p_revision_id uuid, p_phase text, p_payload jsonb default '{}')
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_owner uuid := auth.uid();
  v_job public.jobs%rowtype;
  v_options jsonb := case when p_phase = 'editorial' then p_payload->'factualAfterEditorial' else p_payload->'reviewOptions' end;
  v_payload jsonb := p_payload;
begin
  if v_owner is null or not exists (select 1 from public.owners where user_id = v_owner) then
    raise exception using errcode = '42501', message = 'UNAUTHORIZED';
  end if;
  if p_phase is null or p_phase not in ('editorial','factual') then
    raise exception using errcode = '22023', message = 'INVALID_REVIEW_PHASE';
  end if;
  if jsonb_typeof(p_payload) is distinct from 'object' or (p_payload - (case when p_phase = 'editorial' then 'factualAfterEditorial' else 'reviewOptions' end)) <> '{}'::jsonb then
    raise exception using errcode = '22023', message = 'INVALID_REVIEW_OPTIONS';
  end if;
  if v_options is not null then
    if jsonb_typeof(v_options) is distinct from 'object'
      or (v_options - 'sources' - 'recheck') <> '{}'::jsonb
      or jsonb_typeof(v_options->'sources') is distinct from 'array'
      or jsonb_typeof(v_options->'recheck') is distinct from 'boolean' then
      raise exception using errcode = '22023', message = 'INVALID_REVIEW_OPTIONS';
    end if;
    -- The action and worker also canonicalize and validate public source hints.
    if jsonb_array_length(v_options->'sources') > 3 or exists (
      select 1 from jsonb_array_elements(v_options->'sources') as t(source)
      where jsonb_typeof(t.source) is distinct from 'string' or length(t.source #>> '{}') not between 1 and 350
    ) then
      raise exception using errcode = '22023', message = 'INVALID_REVIEW_OPTIONS';
    end if;
  end if;
  if p_phase = 'editorial' then v_payload := v_payload || '{"autoEditorialDraft":true}'::jsonb; end if;

  -- Match the lock order of full enqueue, phase retry, finish and publish.
  perform 1 from public.article_revisions r join public.articles a on a.id = r.article_id
    where r.id = p_revision_id and a.owner_id = v_owner and a.deleted_at is null
      and r.locale = a.source_locale and r.source_revision_id is null and length(r.body) <= 100000
    for update of a;
  if not found then raise exception using errcode = 'P0002', message = 'NOT_FOUND'; end if;
  if not exists (
    select 1 from public.article_revisions r join public.article_heads h
      on h.article_id = r.article_id and h.locale = r.locale and h.revision_id = r.id
    where r.id = p_revision_id
  ) then raise exception using errcode = '40001', message = 'STALE'; end if;

  select j.* into v_job from public.jobs j where j.revision_id = p_revision_id
    and j.owner_id = v_owner and j.kind = 'review' and j.status in ('queued','running');
  if found then
    if v_job.review_scope = p_phase and v_job.payload is not distinct from v_payload then return v_job.id; end if;
    raise exception using errcode = '40001', message = 'REVIEW_ACTIVE';
  end if;

  insert into public.jobs(owner_id, revision_id, kind, payload, review_generation, review_scope)
    select v_owner, p_revision_id, 'review', v_payload, coalesce(max(j.review_generation), 0) + 1, p_phase
    from public.jobs j where j.revision_id = p_revision_id and j.kind = 'review'
    returning * into v_job;
  return v_job.id;
end;
$$;

revoke all on function public.enqueue_scoped_review(uuid, text, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.enqueue_scoped_review(uuid, text, jsonb) to authenticated;


-- Apply, save and enqueue against the resulting private head as one mutation.
create function public.finish_editorial_with_facts(
  p_revision_id uuid, p_job_id uuid, p_body text, p_hash text, p_review jsonb
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_owner uuid := auth.uid();
  v_original public.article_revisions%rowtype;
  v_job public.jobs%rowtype;
  v_draft jsonb;
  v_checkpoint uuid;
  v_factual uuid;
  v_result jsonb;
begin
  if v_owner is null or not exists (select 1 from public.owners where user_id = v_owner) then
    raise exception using errcode = '42501', message = 'UNAUTHORIZED';
  end if;
  select r.* into v_original from public.article_revisions r join public.articles a on a.id = r.article_id
    where r.id = p_revision_id and a.owner_id = v_owner and a.deleted_at is null
      and r.locale = a.source_locale and r.source_revision_id is null for update of a;
  if not found then raise exception using errcode = 'P0002', message = 'NOT_FOUND'; end if;

  select * into v_job from public.jobs where id = p_job_id and owner_id = v_owner
    and revision_id = p_revision_id and kind = 'review' and review_scope = 'editorial'
    and status = 'succeeded' and payload ? 'factualAfterEditorial';
  if not found then raise exception using errcode = '40001', message = 'STALE'; end if;
  if v_job.payload ? 'combinedReviewResult' then
    if not exists (select 1 from public.article_heads
      where article_id = v_original.article_id and locale = v_original.locale
        and revision_id = (v_job.payload#>>'{combinedReviewResult,revisionId}')::uuid) then
      raise exception using errcode = '40001', message = 'STALE';
    end if;
    return v_job.payload->'combinedReviewResult';
  end if;

  v_draft := public.save_editorial_working_draft(p_revision_id, p_job_id, null, p_body, p_review);
  v_checkpoint := p_revision_id;
  if (v_draft->>'token') is not null then
    v_checkpoint := (public.save_working_article(v_original.article_id, v_original.locale, v_original.title,
      v_original.slug, p_body, v_original.tags, p_hash, p_revision_id, (v_draft->>'token')::uuid, true)->>'revisionId')::uuid;
  end if;
  v_factual := public.enqueue_scoped_review(v_checkpoint, 'factual', jsonb_build_object('reviewOptions',v_job.payload->'factualAfterEditorial'));
  v_result := jsonb_build_object('revisionId',v_checkpoint,'factualJobId',v_factual);
  update public.jobs set payload = payload || jsonb_build_object('combinedReviewResult',v_result,'checkpointEditorialDiff',p_review)
    where id = p_job_id;
  return v_result;
end;
$$;

create function public.owner_previous_review_results(p_revision_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_owner uuid := auth.uid();
  v_revision public.article_revisions%rowtype;
  v_editorial public.jobs%rowtype;
  v_factual public.jobs%rowtype;
  v_diff jsonb;
begin
  if v_owner is null or not exists (select 1 from public.owners where user_id = v_owner) then
    raise exception using errcode = '42501', message = 'UNAUTHORIZED';
  end if;
  select r.* into v_revision from public.article_revisions r join public.articles a on a.id = r.article_id
    where r.id = p_revision_id and a.owner_id = v_owner and a.deleted_at is null
      and r.locale = a.source_locale and r.source_revision_id is null;
  if not found then raise exception using errcode = 'P0002', message = 'NOT_FOUND'; end if;

  select j.* into v_editorial from public.jobs j join public.article_revisions r on r.id = j.revision_id
    where r.article_id = v_revision.article_id and r.locale = v_revision.locale and r.source_revision_id is null
      and j.owner_id = v_owner and j.kind = 'review' and j.review_scope in ('full','editorial')
      and public.review_phase_status(j,'editorial') = 'completed'
      and r.id <> p_revision_id and r.created_at <= v_revision.created_at
    order by (j.payload#>>'{combinedReviewResult,revisionId}' is not distinct from p_revision_id::text) desc,
      r.created_at desc, j.review_generation desc limit 1;

  select j.* into v_factual from public.jobs j join public.article_revisions r on r.id = j.revision_id
    where r.article_id = v_revision.article_id and r.locale = v_revision.locale and r.source_revision_id is null
      and j.owner_id = v_owner and j.kind = 'review' and j.review_scope in ('full','factual')
      and public.review_phase_status(j,'factual') = 'completed'
      and r.id <> p_revision_id and r.created_at <= v_revision.created_at
    order by r.created_at desc, j.review_generation desc limit 1;

  select j.payload->'checkpointEditorialDiff' into v_diff from public.jobs j
    where j.owner_id = v_owner and j.kind = 'review' and j.review_scope = 'editorial'
      and (j.payload#>>'{combinedReviewResult,revisionId}') = p_revision_id::text
    order by j.review_generation desc limit 1;

  return jsonb_build_object(
    'editorial', case when v_editorial.id is not null then jsonb_build_object('revisionId',v_editorial.revision_id,'jobId',v_editorial.id) end,
    'factual', case when v_factual.id is not null then jsonb_build_object('revisionId',v_factual.revision_id,'jobId',v_factual.id) end,
    'editorialDiff', v_diff
  );
end;
$$;

-- Reversing edits from a checked checkpoint only creates a private working draft.
create function public.save_checkpoint_editorial_undo(
  p_revision_id uuid, p_job_id uuid, p_expected_token uuid, p_body text, p_review jsonb
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_owner uuid := auth.uid();
  v_revision public.article_revisions%rowtype;
  v_job public.jobs%rowtype;
  v_draft public.article_working_drafts%rowtype;
  v_receipt jsonb;
  v_token uuid := gen_random_uuid();
  v_saved_at timestamptz := clock_timestamp();
begin
  if v_owner is null or not exists (select 1 from public.owners where user_id = v_owner) then
    raise exception using errcode = '42501', message = 'UNAUTHORIZED';
  end if;
  select r.* into v_revision from public.article_revisions r join public.articles a on a.id = r.article_id
    where r.id = p_revision_id and a.owner_id = v_owner and a.deleted_at is null
      and r.locale = a.source_locale and r.source_revision_id is null for update of a;
  if not found then raise exception using errcode = 'P0002', message = 'NOT_FOUND'; end if;
  if not exists (select 1 from public.article_heads where article_id = v_revision.article_id
    and locale = v_revision.locale and revision_id = p_revision_id) then
    raise exception using errcode = '40001', message = 'STALE';
  end if;
  select * into v_job from public.jobs where id = p_job_id and kind = 'review' and review_scope = 'editorial'
    and owner_id = v_owner and status = 'succeeded'
    and (payload#>>'{combinedReviewResult,revisionId}') = p_revision_id::text;
  v_receipt := v_job.payload->'checkpointEditorialDiff';
  if v_receipt is null or p_body is null or length(p_body) > 100000
    or (p_review - 'revertedIds') is distinct from (v_receipt - 'revertedIds')
    or jsonb_typeof(p_review->'revertedIds') is distinct from 'array' then
    raise exception using errcode = '22023', message = 'INVALID_EDITORIAL_DRAFT';
  end if;
  if jsonb_array_length(p_review->'revertedIds') > 10
    or jsonb_array_length(p_review->'revertedIds') <>
      (select count(distinct h.item) from jsonb_array_elements(p_review->'revertedIds') h(item))
    or exists (select 1 from jsonb_array_elements(p_review->'revertedIds') r(item)
      where not exists (select 1 from jsonb_array_elements(v_receipt->'hunks') h(item) where h.item->'id' = r.item)) then
    raise exception using errcode = '22023', message = 'INVALID_EDITORIAL_DRAFT';
  end if;
  select * into v_draft from public.article_working_drafts where article_id = v_revision.article_id;
  if v_draft.token is distinct from p_expected_token or (p_expected_token is not null and
    (v_draft.base_revision_id is distinct from p_revision_id
      or (v_draft.editorial_review - 'revertedIds') is distinct from (v_receipt - 'revertedIds')
      or v_draft.editorial_review_body_digest is distinct from sha256(convert_to(v_draft.body,'UTF8')))) then
    raise exception using errcode = '40001', message = 'CONFLICT';
  end if;
  insert into public.article_working_drafts(article_id,token,base_revision_id,title,slug,body,tags,saved_at,
    editorial_review,editorial_review_body_digest)
  values(v_revision.article_id,v_token,p_revision_id,coalesce(v_draft.title,v_revision.title),coalesce(v_draft.slug,v_revision.slug),
    p_body,coalesce(v_draft.tags,v_revision.tags),v_saved_at,p_review,sha256(convert_to(p_body,'UTF8')))
  on conflict(article_id) do update set token=excluded.token,body=excluded.body,saved_at=excluded.saved_at,
    editorial_review=excluded.editorial_review,editorial_review_body_digest=excluded.editorial_review_body_digest;
  update public.articles set updated_at=v_saved_at where id=v_revision.article_id;
  return jsonb_build_object('token',v_token,'savedAt',v_saved_at);
end;
$$;

revoke all on function public.finish_editorial_with_facts(uuid,uuid,text,text,jsonb), public.owner_previous_review_results(uuid),
  public.save_checkpoint_editorial_undo(uuid,uuid,uuid,text,jsonb) from public, anon, authenticated, service_role;
grant execute on function public.finish_editorial_with_facts(uuid,uuid,text,text,jsonb), public.owner_previous_review_results(uuid),
  public.save_checkpoint_editorial_undo(uuid,uuid,uuid,text,jsonb) to authenticated;

commit;
