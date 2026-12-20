begin;

alter table public.article_working_drafts
  add column editorial_review jsonb,
  add column editorial_review_body_digest bytea;

create function public.save_editorial_working_draft(
  p_revision_id uuid, p_job_id uuid, p_expected_token uuid, p_body text, p_review jsonb
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_owner uuid := auth.uid();
  v_revision public.article_revisions%rowtype;
  v_job public.jobs%rowtype;
  v_draft public.article_working_drafts%rowtype;
  v_token uuid;
  v_saved_at timestamptz;
begin
  if v_owner is null or not exists (select 1 from public.owners where user_id = v_owner) then
    raise exception using errcode = '42501', message = 'UNAUTHORIZED';
  end if;
  if p_revision_id is null or p_job_id is null or p_body is null or length(p_body) > 100000
    or jsonb_typeof(p_review) is distinct from 'object'
    or octet_length(p_review::text) > 250000
    or p_review->'jobId' is distinct from to_jsonb(p_job_id)
    or p_review->'revisionId' is distinct from to_jsonb(p_revision_id)
    or jsonb_typeof(p_review->'hunks') is distinct from 'array'
    or jsonb_typeof(p_review->'revertedIds') is distinct from 'array'
    or jsonb_typeof(p_review->'deferredCount') is distinct from 'number'
    or p_review->>'deferredCount' !~ '^(0|[1-9]|10)$' then
    raise exception using errcode = '22023', message = 'INVALID_EDITORIAL_DRAFT';
  end if;
  if jsonb_array_length(p_review->'hunks') > 10 or jsonb_array_length(p_review->'revertedIds') > 10
    or exists (select 1 from jsonb_array_elements(p_review->'hunks') as h(item)
      where jsonb_typeof(h.item) is distinct from 'object'
        or jsonb_typeof(h.item->'id') is distinct from 'string'
        or length(h.item->>'id') not between 1 and 400
        or jsonb_typeof(h.item->'start') is distinct from 'number'
        or h.item->>'start' !~ '^(0|[1-9][0-9]{0,4}|100000)$'
        or jsonb_typeof(h.item->'before') is distinct from 'string'
        or jsonb_typeof(h.item->'after') is distinct from 'string'
        or h.item->'before' = h.item->'after')
    or jsonb_array_length(p_review->'hunks') <>
      (select count(distinct h.item->>'id') from jsonb_array_elements(p_review->'hunks') as h(item))
    or jsonb_array_length(p_review->'revertedIds') <>
      (select count(distinct r.item) from jsonb_array_elements(p_review->'revertedIds') as r(item))
    or exists (select 1 from jsonb_array_elements(p_review->'revertedIds') as r(item)
      where not exists (select 1 from jsonb_array_elements(p_review->'hunks') as h(item)
        where h.item->'id' = r.item)) then
    raise exception using errcode = '22023', message = 'INVALID_EDITORIAL_DRAFT';
  end if;

  -- Serialize against user autosaves, new review attempts, and publication.
  select r.* into v_revision from public.article_revisions r
    join public.articles a on a.id = r.article_id
    where r.id = p_revision_id and a.owner_id = v_owner and a.deleted_at is null
      and r.locale = a.source_locale and r.source_revision_id is null for update of a;
  if not found then raise exception using errcode = 'P0002', message = 'NOT_FOUND'; end if;
  if not exists (select 1 from public.article_heads h where h.article_id = v_revision.article_id
    and h.locale = v_revision.locale and h.revision_id = p_revision_id) then
    raise exception using errcode = '40001', message = 'STALE';
  end if;

  select * into v_draft from public.article_working_drafts where article_id = v_revision.article_id;
  if v_draft.token is distinct from p_expected_token then
    raise exception using errcode = '40001', message = 'CONFLICT';
  end if;

  select * into v_job from public.jobs where id = p_job_id and kind = 'review' and review_scope = 'editorial'
    and revision_id = p_revision_id and owner_id = v_owner and status = 'succeeded'
    and payload @> '{"autoEditorialDraft":true}'::jsonb;
  if not found or public.review_phase_status(v_job, 'editorial') is distinct from 'completed' then
    raise exception using errcode = '40001', message = 'STALE';
  end if;

  if p_expected_token is null then
    if v_job.payload @> '{"editorialDraftApplied":true}'::jsonb or exists (
      select 1 from public.jobs newer where newer.kind = 'review' and newer.review_scope in ('full','editorial')
        and newer.revision_id = p_revision_id and newer.owner_id = v_owner
        and newer.review_generation > v_job.review_generation
    ) then
      raise exception using errcode = '40001', message = 'STALE';
    end if;
    if jsonb_array_length(p_review->'revertedIds') <> 0
      or ((p_body = v_revision.body) <> (jsonb_array_length(p_review->'hunks') = 0)) then
      raise exception using errcode = '22023', message = 'INVALID_EDITORIAL_DRAFT';
    end if;

    -- Keep a durable receipt even if the draft is subsequently undone and
    -- explicitly saved back to the unchanged head (which removes the draft).
    update public.jobs set payload = payload || '{"editorialDraftApplied":true}'::jsonb where id = p_job_id;
    if jsonb_array_length(p_review->'hunks') = 0 then
      return jsonb_build_object('token',null,'savedAt',null);
    end if;

    v_token := gen_random_uuid();
    v_saved_at := clock_timestamp();
    insert into public.article_working_drafts(
      article_id, token, base_revision_id, title, slug, body, tags, saved_at, editorial_review, editorial_review_body_digest
    ) values (
      v_revision.article_id, v_token, p_revision_id, v_revision.title, v_revision.slug, p_body,
      v_revision.tags, v_saved_at, p_review, sha256(convert_to(p_body,'UTF8'))
    );
  else
    if v_draft.base_revision_id is distinct from p_revision_id
      or (v_draft.editorial_review - 'revertedIds') is distinct from (p_review - 'revertedIds')
      or v_draft.editorial_review_body_digest is distinct from sha256(convert_to(v_draft.body,'UTF8')) then
      raise exception using errcode = '40001', message = 'CONFLICT';
    end if;
    if (v_draft.body,v_draft.editorial_review) is not distinct from (p_body,p_review) then
      return jsonb_build_object('token',v_draft.token,'savedAt',v_draft.saved_at);
    end if;
    v_token := gen_random_uuid();
    v_saved_at := clock_timestamp();
    update public.article_working_drafts set token = v_token, body = p_body, saved_at = v_saved_at,
      editorial_review = p_review, editorial_review_body_digest = sha256(convert_to(p_body,'UTF8'))
      where article_id = v_revision.article_id;
  end if;

  update public.articles set updated_at = v_saved_at where id = v_revision.article_id;
  return jsonb_build_object('token',v_token,'savedAt',v_saved_at);
end;
$$;

revoke all on function public.save_editorial_working_draft(uuid,uuid,uuid,text,jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.save_editorial_working_draft(uuid,uuid,uuid,text,jsonb) to authenticated;

commit;
