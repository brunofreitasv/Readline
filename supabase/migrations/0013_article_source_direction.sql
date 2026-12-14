-- Historical hashes, revision content, publications and distribution IDs remain authoritative.
alter table public.articles
  add column source_locale text not null default 'pt' check (source_locale in ('pt', 'en'));
alter table public.article_revisions
  add column source_revision_id uuid references public.article_revisions(id);
alter table public.publications
  add column source_revision_id uuid references public.article_revisions(id);
update public.article_revisions set source_revision_id = source_pt_revision_id where source_pt_revision_id is not null;
update public.publications set source_revision_id = source_pt_revision_id where source_pt_revision_id is not null;

-- A leased legacy call might already have reached the provider. Keep its reservation
-- counted until metered usage, if any, is available; never replay the obsolete job.
with cancelled as (
  update public.jobs set status = 'cancelled', lease_token = null, lease_until = null,
    error_code = 'TRANSLATION_DIRECTION_UPGRADE', updated_at = now()
  where kind = 'translation' and status in ('queued', 'running')
  returning id
)
update public.ai_usage_reservations set state = 'uncertain'
where state = 'reserved' and job_id in (select id from cancelled);

revoke insert, update, delete on public.articles, public.article_heads, public.article_revisions
  from public, anon, authenticated;
drop policy "owner manages articles" on public.articles;
create policy "owner reads articles" on public.articles for select to authenticated
  using (owner_id = auth.uid());
drop policy "owner inserts revisions" on public.article_revisions;
drop policy "owner inserts heads" on public.article_heads;
drop policy "owner updates heads" on public.article_heads;
revoke all on function public.save_article_revision(uuid,text,text,text,text,text[],text,uuid,uuid)
  from public, anon, authenticated, service_role;

-- Internal write primitive. Callers must own the article lock and validate the
-- exact source, target and direction before writing a new immutable revision.
create function public.append_article_revision(
  p_article_id uuid, p_locale text, p_title text, p_slug text, p_body text,
  p_tags text[], p_hash text, p_source_revision_id uuid
) returns uuid language plpgsql set search_path = '' as $$
declare v_id uuid;
begin
  if p_title is null or length(trim(p_title)) = 0 or length(p_title) > 1000
    or p_slug is null or length(p_slug) > 200 or p_body is null or length(p_body) > 100000
    or p_tags is null or cardinality(p_tags) > 100 then
    raise exception using errcode = '22023', message = 'INPUT_TOO_LARGE';
  end if;
  if p_hash is null or p_hash !~ '^[0-9a-f]{64}$' then
    raise exception using errcode = '22023', message = 'INVALID_HASH';
  end if;

  insert into public.article_revisions(article_id, locale, title, slug, body, tags, hash,
    source_revision_id, source_pt_revision_id)
  values (p_article_id, p_locale, p_title, p_slug, p_body, p_tags, p_hash,
    p_source_revision_id, case when p_locale = 'en' then p_source_revision_id end)
  returning id into v_id;
  insert into public.article_heads(article_id, locale, revision_id) values (p_article_id, p_locale, v_id)
    on conflict (article_id, locale) do update set revision_id = excluded.revision_id;
  update public.articles set updated_at = now() where id = p_article_id;
  return v_id;
end;
$$;
revoke all on function public.append_article_revision(uuid,text,text,text,text,text[],text,uuid)
  from public, anon, authenticated, service_role;

create function public.save_article_revision_v2(
  p_article_id uuid, p_locale text, p_title text, p_slug text, p_body text, p_tags text[],
  p_hash text, p_source_revision_id uuid, p_expected_head_id uuid
) returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_owner uuid := auth.uid();
  v_article public.articles%rowtype;
begin
  if v_owner is null or not exists (select 1 from public.owners where user_id = v_owner) then
    raise exception using errcode = '42501', message = 'UNAUTHORIZED';
  end if;
  if p_locale is null or p_locale not in ('pt','en') then
    raise exception using errcode = '22023', message = 'INVALID_LOCALE';
  end if;
  if p_article_id is null then
    insert into public.articles(owner_id,source_locale) values (v_owner,p_locale) returning * into v_article;
  else
    select * into v_article from public.articles
      where id = p_article_id and owner_id = v_owner and deleted_at is null for update;
    if not found then raise exception using errcode = 'P0002', message = 'NOT_FOUND'; end if;
  end if;
  if (select revision_id from public.article_heads where article_id = v_article.id and locale = p_locale)
    is distinct from p_expected_head_id then
    raise exception using errcode = '40001', message = 'CONFLICT';
  end if;
  if (p_locale = v_article.source_locale and p_source_revision_id is not null)
    or (p_locale <> v_article.source_locale and not exists (
      select 1 from public.article_heads h join public.article_revisions r on r.id = h.revision_id
      where h.article_id = v_article.id and h.locale = v_article.source_locale
        and r.id = p_source_revision_id and r.source_revision_id is null
    )) then
    raise exception using errcode = '22023', message = 'INVALID_TRANSLATION_SOURCE';
  end if;
  return public.append_article_revision(v_article.id, p_locale, p_title, p_slug, p_body, p_tags, p_hash, p_source_revision_id);
end;
$$;

create function public.promote_article_source(
  p_article_id uuid, p_locale text, p_expected_source_id uuid, p_expected_target_id uuid, p_hash text
) returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_owner uuid := auth.uid();
  v_source_locale text;
  v_chosen public.article_revisions%rowtype;
begin
  if v_owner is null or not exists (select 1 from public.owners where user_id = v_owner) then
    raise exception using errcode = '42501', message = 'UNAUTHORIZED';
  end if;
  if p_locale is null or p_locale not in ('pt','en') then
    raise exception using errcode = '22023', message = 'INVALID_LOCALE';
  end if;
  select source_locale into v_source_locale from public.articles
    where id = p_article_id and owner_id = v_owner and deleted_at is null for update;
  if not found then raise exception using errcode = 'P0002', message = 'NOT_FOUND'; end if;
  if p_locale = v_source_locale or p_expected_source_id is null or p_expected_target_id is null
    or not exists (select 1 from public.article_heads
      where article_id = p_article_id and locale = v_source_locale and revision_id = p_expected_source_id) then
    raise exception using errcode = '40001', message = 'CONFLICT';
  end if;
  select r.* into v_chosen from public.article_heads h join public.article_revisions r on r.id = h.revision_id
    where h.article_id = p_article_id and h.locale = p_locale and r.id = p_expected_target_id;
  if not found then raise exception using errcode = '40001', message = 'CONFLICT'; end if;

  update public.articles set source_locale = p_locale where id = p_article_id;
  return public.append_article_revision(p_article_id, p_locale, v_chosen.title, v_chosen.slug,
    v_chosen.body, v_chosen.tags, p_hash, null);
end;
$$;

create function public.soft_delete_article(p_article_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v_owner uuid := auth.uid();
begin
  if v_owner is null or not exists (select 1 from public.owners where user_id = v_owner) then
    raise exception using errcode = '42501', message = 'UNAUTHORIZED';
  end if;
  -- The existing trigger also checks both public editions under the article row lock.
  update public.articles set deleted_at = now(), updated_at = now()
    where id = p_article_id and owner_id = v_owner and deleted_at is null;
end;
$$;

revoke all on function public.save_article_revision_v2(uuid,text,text,text,text,text[],text,uuid,uuid),
  public.promote_article_source(uuid,text,uuid,uuid,text), public.soft_delete_article(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.save_article_revision_v2(uuid,text,text,text,text,text[],text,uuid,uuid),
  public.promote_article_source(uuid,text,uuid,uuid,text), public.soft_delete_article(uuid) to authenticated;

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

create or replace function public.decide_review_finding(
  p_finding_id uuid, p_decision text, p_new_body text default null, p_new_hash text default null
) returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_finding public.review_findings%rowtype;
  v_revision public.article_revisions%rowtype;
  v_new_revision uuid;
  v_start integer;
begin
  select f.* into v_finding from public.review_findings f
    join public.article_revisions r on r.id = f.revision_id
    join public.articles a on a.id = r.article_id
    where f.id = p_finding_id and a.owner_id = auth.uid() and a.deleted_at is null for update of f;
  if not found then raise exception using errcode = 'P0002', message = 'NOT_FOUND'; end if;
  if v_finding.decision is not null then
    if v_finding.decision = p_decision then return v_finding.accepted_revision_id; end if;
    raise exception using errcode = '22023', message = 'ALREADY_DECIDED';
  end if;
  if p_decision = 'accepted' and v_finding.quote <> '' and v_finding.suggestion is not null then
    select * into v_revision from public.article_revisions where id = v_finding.revision_id;
    v_start := strpos(v_revision.body, v_finding.quote);
    if v_start = 0 or strpos(substring(v_revision.body from v_start + 1), v_finding.quote) > 0
      or p_new_body is distinct from overlay(v_revision.body placing v_finding.suggestion from v_start for length(v_finding.quote)) then
      raise exception using errcode = '22023', message = 'AMBIGUOUS_QUOTE';
    end if;
    v_new_revision := public.save_article_revision_v2(v_revision.article_id, v_revision.locale, v_revision.title,
      v_revision.slug, p_new_body, v_revision.tags, p_new_hash, v_revision.source_revision_id, v_revision.id);
  elsif p_decision is distinct from 'rejected' then
    raise exception using errcode = '22023', message = 'INVALID_DECISION';
  end if;
  update public.review_findings set decision = p_decision, accepted_revision_id = v_new_revision where id = p_finding_id;
  return v_new_revision;
end;
$$;

-- Keep the existing queue API for other job kinds. Translation requests now
-- capture both expected heads and derive direction and slug under the article lock.
create or replace function public.enqueue_job(p_kind text, p_revision_id uuid, p_payload jsonb default '{}')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_owner uuid := auth.uid();
  v_job public.jobs%rowtype;
  v_revision public.article_revisions%rowtype;
  v_source_locale text;
  v_target_locale text;
  v_target_id uuid;
  v_target_slug text;
begin
  if v_owner is null or not exists (select 1 from public.owners where user_id = v_owner) then
    raise exception using errcode = '42501', message = 'UNAUTHORIZED';
  end if;
  if p_kind is null or p_kind not in ('review', 'translation', 'adaptation_linkedin', 'adaptation_substack') then
    raise exception using errcode = '22023', message = 'INVALID_JOB_KIND';
  end if;
  select r.* into v_revision from public.article_revisions r join public.articles a on a.id = r.article_id
    where r.id = p_revision_id and a.owner_id = v_owner and a.deleted_at is null
      and length(r.body) <= 100000 for update of a;
  if not found then raise exception using errcode = 'P0002', message = 'NOT_FOUND'; end if;

  if p_kind = 'translation' then
    select source_locale into v_source_locale from public.articles where id = v_revision.article_id;
    if v_revision.locale <> v_source_locale or v_revision.source_revision_id is not null
      or not exists (select 1 from public.article_heads h
        where h.article_id = v_revision.article_id and h.locale = v_source_locale and h.revision_id = v_revision.id) then
      raise exception using errcode = '40001', message = 'STALE_TRANSLATION';
    end if;
    v_target_locale := case v_source_locale when 'pt' then 'en' else 'pt' end;
    select revision_id into v_target_id from public.article_heads
      where article_id = v_revision.article_id and locale = v_target_locale;
    if not coalesce(p_payload ? 'expectedTargetRevisionId', false)
      or (p_payload->>'expectedTargetRevisionId') is distinct from v_target_id::text then
      raise exception using errcode = '40001', message = 'CONFLICT';
    end if;
    select coalesce(
      (select slug from public.publications where article_id = v_revision.article_id and locale = v_target_locale),
      (select slug from public.article_revisions where id = v_target_id),
      v_revision.slug
    ) into v_target_slug;
    p_payload := jsonb_build_object('sourceLocale', v_source_locale, 'targetLocale', v_target_locale,
      'expectedTargetRevisionId', v_target_id, 'targetSlug', v_target_slug);
  end if;

  insert into public.jobs (owner_id, revision_id, kind, payload)
    values (v_owner, p_revision_id, p_kind, p_payload)
    on conflict (revision_id, kind) where status in ('queued', 'running')
    do update set revision_id = excluded.revision_id
    returning * into v_job;
  return to_jsonb(v_job);
end;
$$;

create or replace function public.finish_translation_job(
  p_job_id uuid, p_lease_token uuid, p_title text, p_slug text, p_body text, p_tags text[], p_hash text
) returns void language plpgsql security definer set search_path = '' as $$
declare
  v_job public.jobs%rowtype;
  v_source public.article_revisions%rowtype;
  v_article public.articles%rowtype;
  v_revision_id uuid;
  v_target_locale text;
begin
  select * into v_job from public.jobs where id = p_job_id and kind = 'translation'
    and status = 'running' and lease_token = p_lease_token;
  if not found or v_job.lease_until <= clock_timestamp() then
    raise exception using errcode = '40001', message = 'STALE_LEASE';
  end if;

  -- Match enqueue's lock order (article, then job). Recheck lease after locking.
  select * into v_source from public.article_revisions where id = v_job.revision_id;
  select * into v_article from public.articles where id = v_source.article_id and owner_id = v_job.owner_id
    and deleted_at is null for update;
  if not found then raise exception using errcode = 'P0002', message = 'NOT_FOUND'; end if;
  select * into v_job from public.jobs where id = p_job_id and kind = 'translation'
    and status = 'running' and lease_token = p_lease_token for update;
  if not found or v_job.lease_until <= clock_timestamp() then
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
  if p_slug is null or p_slug is distinct from v_job.payload->>'targetSlug' or p_tags is distinct from v_source.tags
    or p_title is null or length(trim(p_title)) = 0 or length(p_title) > 1000
    or p_body is null or length(p_body) > 100000 or p_hash is null or p_hash !~ '^[0-9a-f]{64}$' then
    raise exception using errcode = '22023', message = 'INVALID_TRANSLATION';
  end if;
  v_revision_id := public.append_article_revision(v_article.id, v_target_locale, p_title, p_slug,
    p_body, p_tags, p_hash, v_source.id);
  update public.jobs set status = 'succeeded', error_code = null, lease_token = null, lease_until = null,
    checkpoint = jsonb_build_object('translationRevisionId', v_revision_id), updated_at = now()
    where id = v_job.id;
end;
$$;
