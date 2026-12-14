-- Only an explicit owner draft save can introduce a target URL override.
-- Existing revision hashes/snapshots are unchanged and workers never introduce this flag.
alter table public.article_revisions add column explicit_target_slug boolean not null default false;

-- Content-only revisions (for example, accepting a review finding) keep
-- the same intent only for the same original and same slug.
create function public.inherit_explicit_article_target_slug()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.source_revision_id is not null and exists (
    select 1 from public.article_heads h join public.article_revisions r on r.id = h.revision_id
    where h.article_id = new.article_id and h.locale = new.locale
      and r.source_revision_id = new.source_revision_id and r.slug = new.slug and r.explicit_target_slug
  ) then
    new.explicit_target_slug := true;
  end if;
  return new;
end;
$$;
revoke all on function public.inherit_explicit_article_target_slug() from public, anon, authenticated, service_role;
create trigger inherit_explicit_article_target_slug before insert on public.article_revisions
  for each row execute function public.inherit_explicit_article_target_slug();

create function public.save_article_explicit_target_slug(
  p_article_id uuid, p_locale text, p_title text, p_slug text, p_body text, p_tags text[],
  p_hash text, p_source_revision_id uuid, p_expected_head_id uuid
) returns uuid language plpgsql security definer set search_path = '' as $$
declare v_revision_id uuid;
begin
  if p_source_revision_id is null or p_slug is null or p_slug !~ '^[a-z0-9]+(-[a-z0-9]+)*$' then
    raise exception using errcode = '22023', message = 'INVALID_SLUG';
  end if;
  -- This RPC enforces owner, original/target provenance and exact heads under the article lock.
  v_revision_id := public.save_article_revision_v2(p_article_id, p_locale, p_title, p_slug, p_body,
    p_tags, p_hash, p_source_revision_id, p_expected_head_id);
  update public.article_revisions set explicit_target_slug = true where id = v_revision_id;
  return v_revision_id;
end;
$$;
revoke all on function public.save_article_explicit_target_slug(uuid,text,text,text,text,text[],text,uuid,uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.save_article_explicit_target_slug(uuid,text,text,text,text,text[],text,uuid,uuid) to authenticated;

-- Public RLS hides withdrawals even from the owner. Only expose this one
-- historical URL to the owner editing an alternate-language draft.
create function public.read_article_target_publication_slug(p_article_id uuid, p_locale text)
returns text language sql stable security definer set search_path = '' as $$
  select p.slug from public.publications p join public.articles a on a.id = p.article_id
  where a.id = p_article_id and a.owner_id = auth.uid() and a.deleted_at is null
    and p.locale = p_locale and p.locale <> a.source_locale;
$$;
revoke all on function public.read_article_target_publication_slug(uuid,text)
  from public, anon, authenticated, service_role;
grant execute on function public.read_article_target_publication_slug(uuid,text) to authenticated;

-- Candidate preparation is private. Public snapshot IDs and hashes are unchanged.
create table public.article_pair_reviews (
  article_id uuid not null references public.articles(id) on delete cascade,
  source_revision_id uuid not null references public.article_revisions(id),
  target_revision_id uuid not null references public.article_revisions(id),
  source_hash text not null,
  target_hash text not null,
  reviewed_by uuid not null references public.owners(user_id),
  reviewed_at timestamptz not null default now(),
  primary key (source_revision_id, target_revision_id)
);
alter table public.article_pair_reviews enable row level security;
revoke all on public.article_pair_reviews from public, anon, authenticated, service_role;
create policy "owner reads reviewed article pairs" on public.article_pair_reviews
  for select to authenticated using (reviewed_by = auth.uid());

-- Internal reader: callers already checked ownership and supplied the observed original.
create function public.article_preparation_state(p_article public.articles, p_source public.article_revisions)
returns jsonb language plpgsql stable set search_path = '' as $$
declare
  v_target public.article_revisions%rowtype;
  v_job public.jobs%rowtype;
  v_old_source public.article_revisions%rowtype;
  v_status text;
  v_copy boolean := false;
  v_reviewed boolean := false;
begin
  if p_source.article_id is distinct from p_article.id or p_source.locale is distinct from p_article.source_locale
    or p_source.source_revision_id is not null or not exists (
      select 1 from public.article_heads where article_id = p_article.id
        and locale = p_article.source_locale and revision_id = p_source.id
    ) then raise exception using errcode = '40001', message = 'STALE_TRANSLATION'; end if;
  select r.* into v_target from public.article_heads h join public.article_revisions r on r.id = h.revision_id
    where h.article_id = p_article.id and h.locale <> p_article.source_locale;
  if v_target.source_revision_id = p_source.id then
    v_status := 'ready';
    select exists (select 1 from public.article_pair_reviews r where r.article_id = p_article.id
      and r.source_revision_id = p_source.id and r.target_revision_id = v_target.id
      and r.source_hash = p_source.hash and r.target_hash = v_target.hash and r.reviewed_by = p_article.owner_id)
      into v_reviewed;
  else
    select * into v_job from public.jobs where kind = 'translation' and revision_id = p_source.id
      and payload ? 'expectedTargetRevisionId'
      and payload->>'expectedTargetRevisionId' is not distinct from v_target.id::text
      order by created_at desc, id desc limit 1;
    if v_target.source_revision_id is not null then
      select * into v_old_source from public.article_revisions where id = v_target.source_revision_id
        and article_id = p_article.id and locale = p_source.locale and source_revision_id is null;
      v_copy := found and v_old_source.title = p_source.title and v_old_source.body = p_source.body;
    end if;
    if v_job.status in ('queued','running') then v_status := v_job.status;
    elsif v_job.status in ('failed','uncertain','cancelled') then v_status := 'failed';
    elsif v_target.id is null then v_status := 'missing';
    elsif not v_copy and not exists (select 1 from public.jobs j where j.kind = 'translation'
      and j.revision_id = v_target.source_revision_id and j.status = 'succeeded'
      and j.checkpoint->>'translationRevisionId' = v_target.id::text
      and coalesce((j.payload->>'copiedManual')::boolean, false) = false) then v_status := 'needs_confirmation';
    else v_status := 'stale'; end if;
  end if;
  return jsonb_build_object('status', v_status,
    'target', case when v_target.id is not null then to_jsonb(v_target) end,
    'job', case when v_job.id is not null then to_jsonb(v_job) - 'lease_token' end,
    'published', jsonb_build_object(
      'pt', (select revision_id from public.publications where article_id = p_article.id and locale = 'pt' and withdrawn_at is null),
      'en', (select revision_id from public.publications where article_id = p_article.id and locale = 'en' and withdrawn_at is null)),
    'reviewed', v_reviewed, 'copy', v_copy);
end;
$$;
revoke all on function public.article_preparation_state(public.articles,public.article_revisions)
  from public, anon, authenticated, service_role;

create function public.read_article_preparation(p_article_id uuid, p_source_revision_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_article public.articles%rowtype; v_source public.article_revisions%rowtype;
begin
  if not exists (select 1 from public.owners where user_id = auth.uid()) then
    raise exception using errcode = '42501', message = 'UNAUTHORIZED';
  end if;
  select * into v_article from public.articles where id = p_article_id and owner_id = auth.uid() and deleted_at is null;
  if not found then raise exception using errcode = 'P0002', message = 'NOT_FOUND'; end if;
  select * into v_source from public.article_revisions where id = p_source_revision_id and article_id = v_article.id;
  return public.article_preparation_state(v_article, v_source) - 'copy';
end;
$$;

create function public.prepare_article_translation(
  p_source_revision_id uuid, p_expected_target_id uuid, p_replace_manual_target boolean default false
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_article public.articles%rowtype;
  v_source public.article_revisions%rowtype;
  v_job public.jobs%rowtype;
  v_state jsonb;
  v_target_locale text;
  v_target_slug text;
  v_managed boolean;
begin
  if not exists (select 1 from public.owners where user_id = auth.uid()) then
    raise exception using errcode = '42501', message = 'UNAUTHORIZED';
  end if;
  select a.* into v_article from public.articles a join public.article_revisions r on r.article_id = a.id
    where r.id = p_source_revision_id and a.owner_id = auth.uid() and a.deleted_at is null for update of a;
  if not found then raise exception using errcode = 'P0002', message = 'NOT_FOUND'; end if;
  select * into v_source from public.article_revisions where id = p_source_revision_id;
  v_state := public.article_preparation_state(v_article, v_source);
  if (v_state#>>'{target,id}') is distinct from p_expected_target_id::text then
    raise exception using errcode = '40001', message = 'CONFLICT';
  end if;
  if v_state->>'status' in ('ready','queued','running') then return v_state - 'copy'; end if;
  v_target_locale := case v_article.source_locale when 'pt' then 'en' else 'pt' end;
  select exists (select 1 from public.jobs j where j.kind = 'translation' and j.status = 'succeeded'
    and j.revision_id::text = v_state#>>'{target,source_revision_id}'
    and j.checkpoint->>'translationRevisionId' = p_expected_target_id::text
    and coalesce((j.payload->>'copiedManual')::boolean, false) = false) into v_managed;
  if p_expected_target_id is not null and not v_managed and not (v_state->>'copy')::boolean
    and not coalesce(p_replace_manual_target,false) then
    return jsonb_set(v_state - 'copy', '{status}', '"needs_confirmation"');
  end if;

  -- Retire obsolete same-source jobs before unique-index insertion; in-flight
  -- reservations remain counted and can still settle against their attempt.
  with retired as (
    update public.jobs set status = 'cancelled', lease_token = null, lease_until = null,
      error_code = 'CONFLICT', updated_at = now()
    where revision_id = v_source.id and kind = 'translation' and status in ('queued','running')
      and payload->>'expectedTargetRevisionId' is distinct from p_expected_target_id::text returning id
  )
  update public.ai_usage_reservations set state = 'uncertain'
    where state = 'reserved' and job_id in (select id from retired);
  select coalesce(
    case when (v_state#>>'{target,explicit_target_slug}')::boolean then v_state#>>'{target,slug}' end,
    (select slug from public.publications where article_id = v_article.id and locale = v_target_locale),
    v_state#>>'{target,slug}', v_source.slug
  ) into v_target_slug;
  insert into public.jobs (owner_id, revision_id, kind, payload)
  values (auth.uid(), v_source.id, 'translation', jsonb_build_object('sourceLocale', v_source.locale,
    'targetLocale', v_target_locale, 'targetSlug', v_target_slug, 'expectedTargetRevisionId', p_expected_target_id,
    'copy', (v_state->>'copy')::boolean, 'copiedManual', (v_state->>'copy')::boolean and not v_managed))
  returning * into v_job;
  return (v_state - 'copy') || jsonb_build_object('status','queued','job',to_jsonb(v_job) - 'lease_token');
end;
$$;

-- Only the trusted server can attest that the exact immutable pair passed
-- application-level Markdown and metadata validation.
create function public.confirm_article_pair(p_owner_id uuid, p_source_id uuid, p_target_id uuid, p_source_hash text, p_target_hash text)
returns void language plpgsql security definer set search_path = '' as $$
declare v_article public.articles%rowtype; v_source public.article_revisions%rowtype; v_state jsonb;
begin
  if not exists (select 1 from public.owners where user_id = p_owner_id) then
    raise exception using errcode = '42501', message = 'UNAUTHORIZED';
  end if;
  select a.* into v_article from public.articles a join public.article_revisions r on r.article_id = a.id
    where r.id = p_source_id and a.owner_id = p_owner_id and a.deleted_at is null for update of a;
  if not found then raise exception using errcode = 'P0002', message = 'NOT_FOUND'; end if;
  select * into v_source from public.article_revisions where id = p_source_id;
  v_state := public.article_preparation_state(v_article, v_source);
  if v_state->>'status' <> 'ready' or p_target_id::text is distinct from v_state#>>'{target,id}'
    or p_source_hash is distinct from v_source.hash or p_target_hash is distinct from v_state#>>'{target,hash}' then
    raise exception using errcode = '40001', message = 'STALE';
  end if;
  insert into public.article_pair_reviews (article_id, source_revision_id, target_revision_id, source_hash, target_hash, reviewed_by)
    values (v_article.id, p_source_id, p_target_id, p_source_hash, p_target_hash, p_owner_id)
    on conflict (source_revision_id,target_revision_id) do nothing;
end;
$$;
revoke all on function public.read_article_preparation(uuid,uuid), public.prepare_article_translation(uuid,uuid,boolean),
  public.confirm_article_pair(uuid,uuid,uuid,text,text) from public, anon, authenticated, service_role;
grant execute on function public.read_article_preparation(uuid,uuid), public.prepare_article_translation(uuid,uuid,boolean) to authenticated;
grant execute on function public.confirm_article_pair(uuid,uuid,uuid,text,text) to service_role;

create or replace function public.approve_and_publish(
  p_revision_id uuid,
  p_expected_hash text,
  p_acknowledged_finding_ids uuid[] default '{}'
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_owner uuid := auth.uid();
  v_revision public.article_revisions%rowtype;
  v_publication_id uuid;
  v_source_locale text;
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
  select source_locale into v_source_locale from public.articles where id = v_revision.article_id;
  if (v_revision.locale = v_source_locale and v_revision.source_revision_id is not null)
    or (v_revision.locale <> v_source_locale and not exists (
      select 1 from public.article_heads h join public.article_revisions r on r.id = h.revision_id
      where h.article_id = v_revision.article_id and h.locale = v_source_locale
        and r.id = v_revision.source_revision_id and r.source_revision_id is null
    )) then
    raise exception using errcode = '40001', message = 'STALE';
  end if;

  if not exists (
    select 1 from public.article_pair_reviews pr
    join public.article_heads sh on sh.article_id = pr.article_id and sh.locale = v_source_locale
      and sh.revision_id = pr.source_revision_id
    join public.article_heads th on th.article_id = pr.article_id and th.locale <> v_source_locale
      and th.revision_id = pr.target_revision_id
    join public.article_revisions s on s.id = sh.revision_id and s.hash = pr.source_hash and s.source_revision_id is null
    join public.article_revisions t on t.id = th.revision_id and t.hash = pr.target_hash and t.source_revision_id = s.id
    where pr.article_id = v_revision.article_id and pr.reviewed_by = v_owner
      and v_revision.id in (s.id,t.id)
  ) then raise exception using errcode = '22023', message = 'REVIEW_REQUIRED'; end if;

  select count(*) into v_expected_count from public.review_findings f where f.revision_id = v_revision.id;
  select count(distinct acknowledged.id) into v_given_count
    from unnest(coalesce(p_acknowledged_finding_ids, '{}')) as acknowledged(id);
  if v_expected_count <> v_given_count or exists (
    select 1 from public.review_findings f where f.revision_id = v_revision.id
      and not (f.id = any(coalesce(p_acknowledged_finding_ids, '{}')))
  ) or exists (
    select 1 from unnest(coalesce(p_acknowledged_finding_ids, '{}')) as acknowledged(id)
      where not exists (select 1 from public.review_findings f where f.id = acknowledged.id and f.revision_id = v_revision.id)
  ) then
    raise exception using errcode = '22023', message = 'FINDINGS_UNACKNOWLEDGED';
  end if;

  insert into public.publication_approvals(article_id, revision_id, locale, revision_hash, acknowledged_finding_ids, approved_by)
    values (v_revision.article_id, v_revision.id, v_revision.locale, v_revision.hash,
      coalesce(p_acknowledged_finding_ids, '{}'), v_owner)
    on conflict (revision_id, locale) do nothing;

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

  insert into public.jobs (owner_id, revision_id, kind, payload)
    values (v_owner, p_revision_id, p_kind, p_payload)
    on conflict (revision_id, kind) where status in ('queued', 'running')
    do update set revision_id = excluded.revision_id
    returning * into v_job;
  return to_jsonb(v_job);
end;
$$;

create function public.check_article_translation_job(p_job_id uuid, p_lease_token uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_job public.jobs%rowtype;
  v_source public.article_revisions%rowtype;
  v_article public.articles%rowtype;
  v_target_locale text;
  v_target public.article_revisions%rowtype;
begin
  select * into v_job from public.jobs where id = p_job_id and kind = 'translation'
    and status = 'running' and lease_token = p_lease_token;
  if not found or v_job.lease_until is null or v_job.lease_until <= clock_timestamp() then
    raise exception using errcode = '40001', message = 'STALE_LEASE';
  end if;

  -- Match enqueue's lock order (article, then job). Recheck lease after locking.
  select * into v_source from public.article_revisions where id = v_job.revision_id;
  select * into v_article from public.articles where id = v_source.article_id and owner_id = v_job.owner_id
    and deleted_at is null for update;
  if not found then raise exception using errcode = 'P0002', message = 'NOT_FOUND'; end if;
  select * into v_job from public.jobs where id = p_job_id and kind = 'translation'
    and status = 'running' and lease_token = p_lease_token for update;
  if not found or v_job.lease_until is null or v_job.lease_until <= clock_timestamp() then
    raise exception using errcode = '40001', message = 'STALE_LEASE';
  end if;

  v_target_locale := case v_article.source_locale when 'pt' then 'en' else 'pt' end;
  if v_source.locale <> v_article.source_locale or v_source.source_revision_id is not null
    or (v_job.payload->>'sourceLocale') is distinct from v_article.source_locale
    or (v_job.payload->>'targetLocale') is distinct from v_target_locale
    or not exists (select 1 from public.article_heads h where h.article_id = v_article.id
      and h.locale = v_article.source_locale and h.revision_id = v_source.id) then
    raise exception using errcode = '40001', message = 'STALE_TRANSLATION';
  end if;
  if not (v_job.payload ? 'expectedTargetRevisionId') or (
    select revision_id::text from public.article_heads where article_id = v_article.id and locale = v_target_locale
  ) is distinct from v_job.payload->>'expectedTargetRevisionId' then
    raise exception using errcode = '40001', message = 'CONFLICT';
  end if;
  if coalesce((v_job.payload->>'copy')::boolean, false) then
    select * into strict v_target from public.article_revisions where id = (v_job.payload->>'expectedTargetRevisionId')::uuid;
    return jsonb_build_object('title',v_target.title,'body',v_target.body);
  end if;
  return null;
end;
$$;
revoke all on function public.check_article_translation_job(uuid,uuid) from public, anon, authenticated, service_role;
grant execute on function public.check_article_translation_job(uuid,uuid) to service_role;

create or replace function public.finish_translation_job(
  p_job_id uuid, p_lease_token uuid, p_title text, p_slug text, p_body text, p_tags text[], p_hash text
) returns void language plpgsql security definer set search_path = '' as $$
declare
  v_job public.jobs%rowtype;
  v_source public.article_revisions%rowtype;
  v_copy jsonb;
  v_revision_id uuid;
  v_target_locale text;
  v_keep_explicit_slug boolean;
begin
  v_copy := public.check_article_translation_job(p_job_id,p_lease_token);
  select * into strict v_job from public.jobs where id = p_job_id;
  select * into strict v_source from public.article_revisions where id = v_job.revision_id;
  v_target_locale := v_job.payload->>'targetLocale';
  if v_copy is not null and (p_title is distinct from v_copy->>'title' or p_body is distinct from v_copy->>'body') then
    raise exception using errcode = '22023', message = 'INVALID_TRANSLATION';
  end if;
  if p_slug is null or p_slug is distinct from v_job.payload->>'targetSlug' or p_tags is distinct from v_source.tags
    or p_title is null or length(trim(p_title)) = 0 or length(p_title) > 1000
    or p_body is null or length(p_body) > 100000 or p_hash is null or p_hash !~ '^[0-9a-f]{64}$' then
    raise exception using errcode = '22023', message = 'INVALID_TRANSLATION';
  end if;
  -- The job guard locked the article and validated the expected target. Only
  -- the already-authorized slug from that exact head can survive a source edit.
  select exists (
    select 1 from public.article_heads h join public.article_revisions r on r.id = h.revision_id
    where h.article_id = v_source.article_id and h.locale = v_target_locale
      and h.revision_id::text = v_job.payload->>'expectedTargetRevisionId'
      and r.explicit_target_slug and r.slug = p_slug
  ) into v_keep_explicit_slug;
  v_revision_id := public.append_article_revision(v_source.article_id, v_target_locale, p_title, p_slug,
    p_body, p_tags, p_hash, v_source.id);
  if v_keep_explicit_slug then
    update public.article_revisions set explicit_target_slug = true where id = v_revision_id;
  end if;
  update public.jobs set status = 'succeeded', error_code = null, lease_token = null, lease_until = null,
    checkpoint = jsonb_build_object('translationRevisionId', v_revision_id), updated_at = now()
    where id = v_job.id;
end;
$$;
