-- Optional editions are separate from manual approval of an original.
alter table public.publication_approvals
  add column approval_kind text not null default 'owner_reviewed',
  add column source_approval_id uuid references public.publication_approvals(id),
  add check ((approval_kind = 'owner_reviewed' and source_approval_id is null)
    or (approval_kind = 'owner_authorized_translation' and source_approval_id is not null));

alter table public.publications
  add column edition_kind text not null default 'legacy' check (edition_kind in ('legacy', 'ai_translation')),
  add column translation_source_published_at timestamptz,
  add check ((edition_kind = 'legacy' and translation_source_published_at is null)
    or (edition_kind = 'ai_translation' and translation_source_published_at is not null and source_revision_id is not null));

-- Keep the exact previous public snapshot, including a historical slug, even
-- if a legacy snapshot is not byte-for-byte identical to its archived draft.
create table public.article_edition_archive (
  id uuid primary key default gen_random_uuid(),
  article_id uuid not null references public.articles(id) on delete cascade,
  snapshot jsonb not null,
  archived_at timestamptz not null default now()
);
create index article_edition_archive_article_idx on public.article_edition_archive(article_id);
alter table public.article_edition_archive enable row level security;
revoke all on public.article_edition_archive from public, anon, authenticated;
grant select on public.article_edition_archive to authenticated;
create policy "owner reads archived edition snapshots" on public.article_edition_archive for select to authenticated
  using (exists (select 1 from public.articles a where a.id = article_id and a.owner_id = auth.uid()));

-- An old app cannot invoke its completion path against a new optional job.
revoke all on function public.check_article_translation_job(uuid,uuid),
  public.finish_translation_job(uuid,uuid,text,text,text,text[],text)
  from public, anon, authenticated, service_role;

with retired as (
  update public.jobs set status = 'cancelled', lease_token = null, lease_until = null,
    error_code = 'LEGACY_TRANSLATION_RETIRED', updated_at = now()
  where kind = 'translation' and status in ('queued','running') returning id
)
update public.ai_usage_reservations u set state = 'uncertain'
  from retired r where u.job_id = r.id and u.state = 'reserved';

-- All writers take the article lock before locking an optional edition job.
-- The existing job-only generic cancellation/lease/meter paths do not take
-- an article lock. Mark pending reservations uncertain, never discard them.
create function public.cancel_pending_published_translation(p_article_id uuid, p_reason text)
returns void language sql set search_path = '' as $$
  with cancelled as (
    update public.jobs j set status='cancelled', lease_token=null, lease_until=null,
      error_code=p_reason, updated_at=now()
    where j.kind='translation' and j.payload->>'mode'='published_edition'
      and j.payload->>'articleId'=p_article_id::text and j.status in ('queued','running')
    returning j.id
  )
  update public.ai_usage_reservations u set state='uncertain'
    from cancelled c where u.job_id=c.id and u.state='reserved';
$$;

create function public.invalidate_published_translation_on_source_change()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.articles where id = new.article_id and source_locale = new.locale)
    and (new.revision_id, new.hash, new.published_at, new.withdrawn_at)
      is distinct from (old.revision_id, old.hash, old.published_at, old.withdrawn_at) then
    perform public.cancel_pending_published_translation(new.article_id, 'STALE_SOURCE');
  end if;
  return null;
end;
$$;
create trigger invalidate_published_translation_on_source_change
  after update on public.publications for each row
  execute function public.invalidate_published_translation_on_source_change();

create or replace function public.unpublish_article(p_article_id uuid, p_locale text)
returns void language plpgsql security definer set search_path = '' as $$
declare v_source_locale text;
begin
  if auth.uid() is null or not exists (select 1 from public.owners where user_id = auth.uid()) then
    raise exception using errcode = '42501', message = 'UNAUTHORIZED';
  end if;
  if p_locale is null or p_locale not in ('pt','en') then
    raise exception using errcode = '22023', message = 'INVALID_LOCALE';
  end if;
  select source_locale into v_source_locale from public.articles
    where id=p_article_id and owner_id=auth.uid() and deleted_at is null for update;
  if not found then return; end if;
  if p_locale<>v_source_locale then raise exception using errcode='22023', message='ORIGINAL_ONLY'; end if;
  perform public.cancel_pending_published_translation(p_article_id, 'EDITION_WITHDRAWN');
  update public.publications set withdrawn_at=greatest(clock_timestamp(),published_at+interval '1 microsecond')
    where article_id=p_article_id and withdrawn_at is null;
end;
$$;

create function public.published_translation_job_summary(p_job public.jobs)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object('id',p_job.id,'status',p_job.status,'errorCode',p_job.error_code,
    'usageUnresolved',u.unresolved,
    'retryable',p_job.status in ('failed','cancelled','uncertain')
      and (p_job.payload->>'authorizationNo')::int<3 and not u.unresolved)
  from (select exists (select 1 from public.ai_usage_reservations
    where job_id=p_job.id and state in ('reserved','uncertain')) as unresolved) u
$$;

-- 0017 could promote a draft without touching either public snapshot. Treat
-- the saved locale as a publication role only when live provenance agrees.
create function public.published_translation_source_conflict(p_article_id uuid,p_source_locale text)
returns boolean language sql stable set search_path = '' as $$
  select exists (
    select 1 from public.publications p where p.article_id=p_article_id and p.withdrawn_at is null
      and ((p.locale=p_source_locale) is distinct from (p.source_revision_id is null))
  );
$$;

create function public.read_published_translation(p_article_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_article public.articles;
  v_source public.publications;
  v_target public.publications;
  v_job public.jobs;
  v_source_conflict boolean;
begin
  if auth.uid() is null or not exists (select 1 from public.owners where user_id=auth.uid()) then
    raise exception using errcode='42501', message='UNAUTHORIZED';
  end if;
  select * into v_article from public.articles where id=p_article_id and owner_id=auth.uid() and deleted_at is null;
  if not found then raise exception using errcode='P0002', message='NOT_FOUND'; end if;
  select * into v_source from public.publications
    where article_id=v_article.id and locale=v_article.source_locale and withdrawn_at is null and source_revision_id is null;
  v_source_conflict := public.published_translation_source_conflict(v_article.id,v_article.source_locale);
  if not v_source_conflict then
    select * into v_target from public.publications where article_id=v_article.id and locale<>v_article.source_locale;
    select * into v_job from public.jobs j where j.revision_id=v_source.revision_id
      and kind='translation' and payload->>'mode'='published_edition'
      and (payload->>'sourcePublishedAt')::timestamptz=v_source.published_at
      order by (j.payload->>'authorizationNo')::int desc limit 1;
  end if;
  return jsonb_build_object(
    'sourceConflict',v_source_conflict,
    'locale', case when v_article.source_locale='pt' then 'en' else 'pt' end,
    'source', case when v_source.id is not null then jsonb_build_object('id',v_source.id,
      'revisionId',v_source.revision_id,'hash',v_source.hash,'publishedAt',v_source.published_at) end,
    'edition', case when v_target.id is not null then jsonb_build_object('id',v_target.id,'revisionId',v_target.revision_id,'publishedAt',v_target.published_at,
      'kind',v_target.edition_kind,'withdrawnAt',v_target.withdrawn_at,
      'slug',case when v_target.withdrawn_at is null then v_target.slug end,
      'current',coalesce(v_target.withdrawn_at is null and v_target.source_revision_id=v_source.revision_id
        and (v_target.edition_kind<>'ai_translation' or v_target.translation_source_published_at=v_source.published_at), false)) end,
    'job', case when v_job.id is not null then public.published_translation_job_summary(v_job) end);
end;
$$;

-- Fingerprint only the frozen content that determines Gemini's input.
-- JSON array encoding keeps value and field boundaries distinct; mutable
-- route/tag metadata and the editor's first-save article ID are not inputs.
create function public.published_translation_input_digest(p_locale text,p_title text,p_body text)
returns text language sql immutable strict set search_path = '' as $$
  select pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
    pg_catalog.jsonb_build_array(p_locale,p_title,p_body)::text,'UTF8')),'hex');
$$;

create function public.published_translation_usage_unknown(p_article_id uuid,p_input_digest text)
returns boolean language sql stable set search_path = '' as $$
  select exists (
    select 1 from public.article_revisions r join public.jobs j on j.revision_id=r.id
    join public.ai_usage_reservations u on u.job_id=j.id
    where r.article_id=p_article_id and j.kind='translation' and u.state in ('reserved','uncertain')
      and case when j.payload->>'mode'='published_edition' then j.payload->>'sourceInputDigest'
        -- Retired legacy workers read this immutable revision directly.
        else public.published_translation_input_digest(r.locale,r.title,r.body) end = p_input_digest
  );
$$;

create function public.request_published_translation(p_article_id uuid, p_source_publication_id uuid,
  p_expected_source_revision_id uuid, p_expected_source_hash text, p_expected_source_published_at timestamptz,
  p_expected_target_revision_id uuid default null, p_replace_manual boolean default false, p_retry_job_id uuid default null,
  p_expected_target_withdrawn_at timestamptz default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_article public.articles;
  v_source public.publications;
  v_target public.publications;
  v_job public.jobs;
  v_target_locale text;
  v_slug text;
  v_target_head uuid;
  v_payload jsonb;
  v_input_digest text;
  v_authorization_no int := 1;
begin
  if auth.uid() is null or not exists (select 1 from public.owners where user_id=auth.uid()) then
    raise exception using errcode='42501', message='UNAUTHORIZED';
  end if;
  select * into v_article from public.articles where id=p_article_id and owner_id=auth.uid() and deleted_at is null for update;
  if not found then raise exception using errcode='P0002', message='NOT_FOUND'; end if;
  if public.published_translation_source_conflict(v_article.id,v_article.source_locale) then
    raise exception using errcode='40001', message='PUBLICATION_SOURCE_CONFLICT';
  end if;
  select p.* into v_source from public.publications p join public.publication_approvals a
    on a.article_id=p.article_id and a.locale=p.locale and a.revision_id=p.revision_id and a.revision_hash=p.hash
    and a.approved_by=v_article.owner_id and a.approval_kind='owner_reviewed'
    where p.article_id=v_article.id and p.locale=v_article.source_locale and p.source_revision_id is null
      and p.withdrawn_at is null and p.id=p_source_publication_id and p.revision_id=p_expected_source_revision_id
      and p.hash=p_expected_source_hash and p.published_at=p_expected_source_published_at;
  if not found then raise exception using errcode='40001', message='STALE_SOURCE'; end if;
  v_target_locale := case when v_source.locale='pt' then 'en' else 'pt' end;
  select * into v_target from public.publications where article_id=v_article.id and locale=v_target_locale;
  if v_target.id is not null and v_target.withdrawn_at is null and v_target.source_revision_id=v_source.revision_id
    and (v_target.edition_kind<>'ai_translation' or v_target.translation_source_published_at=v_source.published_at) then
    return jsonb_build_object('id',null,'status','current');
  end if;
  if (v_target.revision_id,v_target.withdrawn_at)
    is distinct from (p_expected_target_revision_id,p_expected_target_withdrawn_at) then
    raise exception using errcode='40001', message='STALE_TARGET';
  end if;
  if v_target.edition_kind='legacy' and p_replace_manual is not true then
    raise exception using errcode='22023', message='REPLACE_MANUAL_REQUIRED';
  end if;

  v_slug := coalesce(v_target.slug,v_source.slug);
  if exists (select 1 from public.publications where locale=v_target_locale and slug=v_slug
    and withdrawn_at is null and article_id<>v_article.id) then
    raise exception using errcode='23505', message='SLUG_CONFLICT';
  end if;
  -- Explicitly restore a prior validated AI edition of the exact same source
  -- revision without sending any content to the provider or charging again.
  if v_target.edition_kind='ai_translation' and v_target.withdrawn_at is not null
    and v_target.source_revision_id=v_source.revision_id then
    insert into public.article_edition_archive(article_id,snapshot) values(v_article.id,to_jsonb(v_target));
    update public.publications set withdrawn_at=null, published_at=greatest(clock_timestamp(),withdrawn_at+interval '1 microsecond'), translation_source_published_at=v_source.published_at
      where id=v_target.id;
    return jsonb_build_object('id',null,'status','current');
  end if;

  v_input_digest := public.published_translation_input_digest(v_source.locale,v_source.title,v_source.body);
  -- A retry is a distinct authorization, uniquely tied to its predecessor.
  -- Repeating the old request never creates another authorization, even if the
  -- authorized retry has since failed or been cancelled.
  if p_retry_job_id is not null then
    select * into v_job from public.jobs j where j.revision_id=v_source.revision_id
      and kind='translation' and payload->>'mode'='published_edition'
      and (payload->>'sourcePublishedAt')::timestamptz=v_source.published_at
      and payload->>'retryOf'=p_retry_job_id::text;
    if found then return public.published_translation_job_summary(v_job); end if;
  end if;
  select * into v_job from public.jobs j where j.revision_id=v_source.revision_id
    and kind='translation' and payload->>'mode'='published_edition'
    and (payload->>'sourcePublishedAt')::timestamptz=v_source.published_at
    order by (j.payload->>'authorizationNo')::int desc limit 1 for update;
  if found then
    if p_retry_job_id is null then return public.published_translation_job_summary(v_job); end if;
    if v_job.id<>p_retry_job_id or v_job.status not in ('failed','cancelled','uncertain')
      or (v_job.payload->>'authorizationNo')::int>=3 then
      raise exception using errcode='40001', message='RETRY_NOT_AVAILABLE';
    end if;
    v_authorization_no := (v_job.payload->>'authorizationNo')::int+1;
  elsif p_retry_job_id is not null then
    raise exception using errcode='40001', message='RETRY_NOT_AVAILABLE';
  end if;
  if public.published_translation_usage_unknown(v_article.id,v_input_digest) then
    raise exception using errcode='40001', message='PREVIOUS_USAGE_UNKNOWN';
  end if;

  select revision_id into v_target_head from public.article_heads where article_id=v_article.id and locale=v_target_locale;
  v_payload := jsonb_build_object('mode','published_edition','articleId',v_article.id,
    'sourcePublicationId',v_source.id,'sourcePublishedAt',v_source.published_at,'sourceHash',v_source.hash,
    'sourceInputDigest',v_input_digest,'authorizationNo',v_authorization_no,'retryOf',p_retry_job_id,
    'targetPublicationId',v_target.id,'targetPublicationRevision',v_target.revision_id,'targetHash',v_target.hash,
    'targetPublishedAt',v_target.published_at,'targetWithdrawnAt',v_target.withdrawn_at,'targetHead',v_target_head,
    'slug',v_slug);
  insert into public.jobs(owner_id,revision_id,kind,payload)
    values (v_article.owner_id,v_source.revision_id,'translation',v_payload) returning * into v_job;
  return public.published_translation_job_summary(v_job);
end;
$$;

-- Returns only the frozen public snapshot, never article_revisions.body and
-- never a current original HEAD. Run the same fence before dispatch and commit.
create function public.check_published_translation_job(p_job_id uuid, p_lease_token uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_job public.jobs;
  v_article public.articles;
  v_source public.publications;
  v_target public.publications;
  v_target_locale text;
  v_slug text;
  v_target_head uuid;
begin
  select a.* into v_article from public.articles a join public.jobs j on j.payload->>'articleId'=a.id::text
    where j.id=p_job_id and a.owner_id=j.owner_id and a.deleted_at is null for update of a;
  select * into v_job from public.jobs where id=p_job_id and kind='translation' and payload->>'mode'='published_edition'
    and status='running' and lease_token=p_lease_token for update;
  if not found or v_job.lease_until<=clock_timestamp() then
    raise exception using errcode='40001', message='STALE_LEASE';
  end if;
  if public.published_translation_source_conflict(v_article.id,v_article.source_locale) then
    raise exception using errcode='40001', message='PUBLICATION_SOURCE_CONFLICT';
  end if;
  select * into v_source from public.publications where article_id=v_article.id and locale=v_article.source_locale
    and id::text=v_job.payload->>'sourcePublicationId' and revision_id=v_job.revision_id
    and hash=v_job.payload->>'sourceHash' and published_at=(v_job.payload->>'sourcePublishedAt')::timestamptz
    and withdrawn_at is null and source_revision_id is null;
  if not found or public.published_translation_input_digest(v_source.locale,v_source.title,v_source.body)
      is distinct from v_job.payload->>'sourceInputDigest' or not exists (
    select 1 from public.publication_approvals a where a.article_id=v_source.article_id and a.locale=v_source.locale
      and a.revision_id=v_source.revision_id and a.revision_hash=v_source.hash
      and a.approved_by=v_article.owner_id and a.approval_kind='owner_reviewed'
  ) then raise exception using errcode='40001', message='STALE_SOURCE'; end if;
  v_target_locale := case when v_source.locale='pt' then 'en' else 'pt' end;
  select * into v_target from public.publications where article_id=v_article.id and locale=v_target_locale;
  select revision_id into v_target_head from public.article_heads where article_id=v_article.id and locale=v_target_locale;
  if (v_target.id::text,v_target.revision_id::text,v_target.hash,v_target.published_at,v_target.withdrawn_at,v_target_head::text)
    is distinct from (v_job.payload->>'targetPublicationId',v_job.payload->>'targetPublicationRevision',
      v_job.payload->>'targetHash',(v_job.payload->>'targetPublishedAt')::timestamptz,
      (v_job.payload->>'targetWithdrawnAt')::timestamptz,v_job.payload->>'targetHead') then
    raise exception using errcode='40001', message='STALE_TARGET';
  end if;
  v_slug := v_job.payload->>'slug';
  if exists (select 1 from public.publications where locale=v_target_locale and slug=v_slug
    and withdrawn_at is null and article_id<>v_article.id) then
    raise exception using errcode='23505', message='SLUG_CONFLICT';
  end if;
  return jsonb_build_object('slug',v_slug,'source',jsonb_build_object('id',v_source.revision_id,
    'articleId',v_source.article_id,'locale',v_source.locale,'title',v_source.title,'body',v_source.body,
    'slug',v_source.slug,'tags',v_source.tags,'hash',v_source.hash,'sourceRevisionId',null,'createdAt',v_source.published_at));
end;
$$;

create function public.start_published_translation_job(p_job_id uuid,p_lease_token uuid,
  p_estimated_microusd bigint,p_month_limit_microusd bigint)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_job public.jobs;
begin
  perform public.check_published_translation_job(p_job_id,p_lease_token);
  select * into v_job from public.jobs where id=p_job_id;
  -- Reservation is also the durable single-attempt dispatch fence. A
  -- duplicate worker/reclaimed lease must not call Gemini even if that
  -- reservation is already settled or now uncertain.
  if exists (select 1 from public.ai_usage_reservations where job_id=p_job_id
    and attempt_key=p_lease_token::text||':published-edition') then
    raise exception using errcode='40001', message='PROVIDER_IN_FLIGHT';
  end if;
  if exists (select 1 from public.ai_usage_reservations where job_id=p_job_id) then
    raise exception using errcode='40001', message='PROVIDER_ALREADY_STARTED';
  end if;
  if public.published_translation_usage_unknown((v_job.payload->>'articleId')::uuid,v_job.payload->>'sourceInputDigest') then
    raise exception using errcode='40001', message='PREVIOUS_USAGE_UNKNOWN';
  end if;
  return public.reserve_ai_usage(p_job_id,p_lease_token::text||':published-edition',p_estimated_microusd,p_month_limit_microusd);
end;
$$;

create function public.finish_published_translation_job(p_job_id uuid,p_lease_token uuid,p_title text,
  p_slug text,p_body text,p_tags text[],p_hash text)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_checked jsonb;
  v_job public.jobs;
  v_source public.publications;
  v_target public.publications;
  v_approval uuid;
  v_target_locale text;
  v_revision uuid;
  v_publication uuid;
begin
  v_checked := public.check_published_translation_job(p_job_id,p_lease_token);
  if not exists (select 1 from public.ai_usage_reservations where job_id=p_job_id
    and attempt_key=p_lease_token::text||':published-edition' and state='settled') then
    raise exception using errcode='40001', message='USAGE_NOT_SETTLED';
  end if;
  select * into v_job from public.jobs where id=p_job_id;
  select * into v_source from public.publications where id=(v_job.payload->>'sourcePublicationId')::uuid;
  select id into v_approval from public.publication_approvals where revision_id=v_source.revision_id
    and article_id=v_source.article_id and locale=v_source.locale and revision_hash=v_source.hash
    and approval_kind='owner_reviewed' and approved_by=v_job.owner_id;
  if not found then raise exception using errcode='40001', message='STALE_SOURCE'; end if;
  v_target_locale := case when v_source.locale='pt' then 'en' else 'pt' end;
  if p_slug is distinct from v_checked->>'slug' or p_tags is distinct from v_source.tags
    or p_title is null or length(trim(p_title))=0 or length(p_title)>1000
    or p_body is null or length(p_body)>100000 or p_hash is null or p_hash !~ '^[0-9a-f]{64}$' then
    raise exception using errcode='22023', message='TRANSLATION_INTEGRITY';
  end if;
  -- Do not move a legacy counterpart draft head. Generated historical
  -- revisions remain visible in the same owner archive via article history.
  insert into public.article_revisions(article_id,locale,title,slug,body,tags,hash,source_revision_id,source_pt_revision_id)
    values(v_source.article_id,v_target_locale,p_title,p_slug,p_body,p_tags,p_hash,v_source.revision_id,
      case when v_target_locale='en' then v_source.revision_id end)
    returning id into v_revision;
  insert into public.publication_approvals(article_id,revision_id,locale,revision_hash,approved_by,approval_kind,source_approval_id)
    values(v_source.article_id,v_revision,v_target_locale,p_hash,v_job.owner_id,'owner_authorized_translation',v_approval);
  select * into v_target from public.publications where article_id=v_source.article_id and locale=v_target_locale;
  if found then
    insert into public.article_edition_archive(article_id,snapshot) values (v_source.article_id,to_jsonb(v_target));
  end if;
  insert into public.publications(article_id,revision_id,locale,title,slug,body,tags,hash,source_revision_id,
    source_pt_revision_id,edition_kind,translation_source_published_at)
    values(v_source.article_id,v_revision,v_target_locale,p_title,p_slug,p_body,p_tags,p_hash,v_source.revision_id,
      case when v_target_locale='en' then v_source.revision_id end,'ai_translation',v_source.published_at)
    on conflict (article_id,locale) do update set revision_id=excluded.revision_id,title=excluded.title,slug=excluded.slug,
      body=excluded.body,tags=excluded.tags,hash=excluded.hash,source_revision_id=excluded.source_revision_id,
      source_pt_revision_id=excluded.source_pt_revision_id,edition_kind=excluded.edition_kind,
      translation_source_published_at=excluded.translation_source_published_at,published_at=now(),withdrawn_at=null
    returning id into v_publication;
  update public.jobs set status='succeeded',lease_token=null,lease_until=null,error_code=null,updated_at=now(),
    checkpoint=jsonb_build_object('publicationId',v_publication,'translationRevisionId',v_revision) where id=p_job_id and lease_until>clock_timestamp();
  if not found then raise exception using errcode='40001', message='STALE_LEASE'; end if;
  return v_publication;
end;
$$;

revoke all on function public.cancel_pending_published_translation(uuid,text),
  public.invalidate_published_translation_on_source_change(),public.published_translation_job_summary(public.jobs),
  public.published_translation_input_digest(text,text,text),public.published_translation_usage_unknown(uuid,text),
  public.published_translation_source_conflict(uuid,text),public.read_published_translation(uuid),
  public.request_published_translation(uuid,uuid,uuid,text,timestamptz,uuid,boolean,uuid,timestamptz),
  public.check_published_translation_job(uuid,uuid),public.start_published_translation_job(uuid,uuid,bigint,bigint),
  public.finish_published_translation_job(uuid,uuid,text,text,text,text[],text)
  from public, anon, authenticated, service_role;
grant execute on function public.read_published_translation(uuid),
  public.request_published_translation(uuid,uuid,uuid,text,timestamptz,uuid,boolean,uuid,timestamptz) to authenticated;
grant execute on function public.check_published_translation_job(uuid,uuid),
  public.start_published_translation_job(uuid,uuid,bigint,bigint),
  public.finish_published_translation_job(uuid,uuid,text,text,text,text[],text) to service_role;

create function public.change_published_translation(p_article_id uuid,p_operation text,p_expected_id uuid,
  p_expected_publication_id uuid default null,p_expected_published_at timestamptz default null)
returns void language plpgsql security definer set search_path = '' as $$
declare v_article public.articles;
begin
  if auth.uid() is null or not exists (select 1 from public.owners where user_id=auth.uid()) then
    raise exception using errcode='42501', message='UNAUTHORIZED';
  end if;
  select * into v_article from public.articles where id=p_article_id and owner_id=auth.uid() and deleted_at is null for update;
  if not found then raise exception using errcode='P0002', message='NOT_FOUND'; end if;
  if p_operation='withdraw' then
    if public.published_translation_source_conflict(v_article.id,v_article.source_locale) then
      raise exception using errcode='40001', message='PUBLICATION_SOURCE_CONFLICT';
    end if;
    update public.publications set withdrawn_at=greatest(clock_timestamp(),published_at+interval '1 microsecond')
      where article_id=v_article.id and locale<>v_article.source_locale and withdrawn_at is null
      and source_revision_id is not null and revision_id=p_expected_id and id=p_expected_publication_id and published_at=p_expected_published_at;
    if not found then raise exception using errcode='40001', message='STALE_TARGET'; end if;
    perform public.cancel_pending_published_translation(v_article.id,'EDITION_WITHDRAWN');
  elsif p_operation='cancel' then
    perform 1 from public.jobs where id=p_expected_id and owner_id=v_article.owner_id
      and kind='translation' and payload->>'mode'='published_edition' and payload->>'articleId'=v_article.id::text
      and status in ('queued','running') for update;
    if not found then raise exception using errcode='40001', message='STALE_JOB'; end if;
    perform public.cancel_job(p_expected_id);
  else
    raise exception using errcode='22023', message='INVALID_OPERATION';
  end if;
end;
$$;
revoke all on function public.change_published_translation(uuid,text,uuid,uuid,timestamptz) from public, anon, authenticated, service_role;
grant execute on function public.change_published_translation(uuid,text,uuid,uuid,timestamptz) to authenticated;
