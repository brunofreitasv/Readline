begin;

create function public.enqueue_scoped_review(p_revision_id uuid, p_phase text, p_payload jsonb default '{}')
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_owner uuid := auth.uid();
  v_job public.jobs%rowtype;
  v_options jsonb := p_payload->'reviewOptions';
  v_payload jsonb := p_payload;
begin
  if v_owner is null or not exists (select 1 from public.owners where user_id = v_owner) then
    raise exception using errcode = '42501', message = 'UNAUTHORIZED';
  end if;
  if p_phase is null or p_phase not in ('editorial','factual') then
    raise exception using errcode = '22023', message = 'INVALID_REVIEW_PHASE';
  end if;
  if jsonb_typeof(p_payload) is distinct from 'object' or (p_payload - 'reviewOptions') <> '{}'::jsonb
    or (p_phase = 'editorial' and p_payload <> '{}'::jsonb) then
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
  if p_phase = 'editorial' then v_payload := '{"autoEditorialDraft":true}'::jsonb; end if;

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

commit;
