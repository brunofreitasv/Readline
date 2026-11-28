create table public.linkedin_publications (
  job_id uuid primary key references public.jobs(id) on delete cascade,
  version_id uuid not null references public.channel_versions(id) on delete cascade,
  owner_id uuid not null references public.owners(user_id) on delete cascade,
  member_urn text not null,
  version_hash text not null check (version_hash ~ '^[0-9a-f]{64}$'),
  locale text not null check (locale in ('pt', 'en')),
  commentary text not null check (length(commentary) between 1 and 3000),
  blog_url text not null,
  api_version text not null check (api_version ~ '^[0-9]{4}(0[1-9]|1[0-2])$'),
  send_intended_at timestamptz,
  external_id text unique check (external_id ~ '^urn:li:(share|ugcPost):[0-9]+$'),
  manual_post_url text,
  created_at timestamptz not null default now(),
  check (send_intended_at is not null or (external_id is null and manual_post_url is null)),
  check (external_id is null or manual_post_url is null)
);

create index linkedin_publications_version_idx on public.linkedin_publications(version_id, created_at desc);
alter table public.linkedin_publications enable row level security;
revoke all on public.linkedin_publications from public, anon, authenticated;
grant all on public.linkedin_publications to service_role;

create function public.validate_linkedin_version(p_owner_id uuid, p_version_id uuid, p_site_origin text)
returns public.channel_versions language plpgsql set search_path = '' as $$
declare
  v_version public.channel_versions%rowtype;
  v_slug text;
begin
  select v.* into v_version from public.channel_versions v
    join public.article_revisions r on r.id = v.revision_id join public.articles a on a.id = r.article_id
    where v.id = p_version_id and v.channel = 'linkedin' and a.owner_id = p_owner_id and a.deleted_at is null for update of a;
  if not found then raise exception using errcode = 'P0002', message = 'NOT_FOUND'; end if;
  if not exists (select 1 from public.channel_version_heads h
    where h.revision_id = v_version.revision_id and h.channel = 'linkedin' and h.version_id = v_version.id) then
    raise exception using errcode = '40001', message = 'STALE';
  end if;
  select p.slug into v_slug from public.publications p
    where p.revision_id = v_version.revision_id and p.locale = v_version.locale and p.withdrawn_at is null for share;
  if not found then raise exception using errcode = 'P0002', message = 'PUBLIC_SOURCE_REQUIRED'; end if;
  if p_site_origin is null or p_site_origin !~ '^https://[^/@?#]+$' or v_version.blog_url is distinct from
    (p_site_origin || case when v_version.locale = 'pt' then '/pt/artigos/' else '/en/articles/' end || v_slug) then
    raise exception using errcode = '22023', message = 'INVALID_PUBLIC_URL';
  end if;
  return v_version;
end;
$$;

create function public.approve_linkedin(
  p_owner_id uuid, p_version_id uuid, p_expected_hash text, p_expected_member text, p_site_origin text, p_api_version text
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_version public.channel_versions%rowtype;
  v_connection public.linkedin_connections%rowtype;
  v_job public.jobs%rowtype;
  v_article_id uuid;
  v_commentary text;
begin
  v_version := public.validate_linkedin_version(p_owner_id, p_version_id, p_site_origin);
  if p_expected_hash is distinct from v_version.hash then raise exception using errcode = '40001', message = 'STALE'; end if;
  if p_api_version is null or p_api_version !~ '^[0-9]{4}(0[1-9]|1[0-2])$' then
    raise exception using errcode = '22023', message = 'NOT_CONFIGURED';
  end if;

  select * into v_connection from public.linkedin_connections where owner_id = p_owner_id for share;
  if not found or v_connection.expires_at <= clock_timestamp() then
    raise exception using errcode = '22023', message = 'LINKEDIN_RECONNECT_REQUIRED';
  end if;
  if p_expected_member is not null and p_expected_member <> v_connection.member_urn then
    raise exception using errcode = '40001', message = 'LINKEDIN_DESTINATION_CHANGED';
  end if;
  select j.* into v_job from public.jobs j join public.linkedin_publications lp on lp.job_id = j.id
    where lp.version_id = v_version.id and lp.member_urn = v_connection.member_urn
      and j.status in ('queued', 'running', 'succeeded', 'uncertain')
    order by lp.created_at desc limit 1;
  if found then return to_jsonb(v_job); end if;

  v_commentary := rtrim(v_version.body, E' \t\n\r\f' || chr(11));
  if v_commentary <> v_version.blog_url and right(v_commentary, length(v_version.blog_url) + 1) <> (E'\n' || v_version.blog_url) then
    v_commentary := v_commentary || E'\n\n' || v_version.blog_url;
  end if;
  if length(v_commentary) > 3000 then raise exception using errcode = '22023', message = 'LINKEDIN_TEXT_TOO_LONG'; end if;

  select article_id into strict v_article_id from public.article_revisions where id = v_version.revision_id;
  if exists (select 1 from public.jobs j join public.linkedin_publications lp on lp.job_id = j.id
    join public.article_revisions r on r.id = j.revision_id
    where r.article_id = v_article_id and lp.locale = v_version.locale and lp.member_urn = v_connection.member_urn
      and j.status = 'uncertain' and lp.manual_post_url is null) then
    raise exception using errcode = '22023', message = 'LINKEDIN_CONFIRMATION_REQUIRED';
  end if;
  if exists (select 1 from public.jobs j join public.linkedin_publications lp on lp.job_id = j.id
    join public.article_revisions r on r.id = j.revision_id
    where j.status in ('queued', 'running') and (j.revision_id = v_version.revision_id
      or (r.article_id = v_article_id and lp.locale = v_version.locale and lp.member_urn = v_connection.member_urn))) then
    raise exception using errcode = '22023', message = 'LINKEDIN_ALREADY_QUEUED';
  end if;
  if exists (select 1 from public.jobs j join public.linkedin_publications lp on lp.job_id = j.id
    join public.article_revisions r on r.id = j.revision_id
    where r.article_id = v_article_id and lp.locale = v_version.locale and lp.member_urn = v_connection.member_urn and lp.commentary = v_commentary
      and (j.status = 'succeeded' or lp.manual_post_url is not null)) then
    raise exception using errcode = '22023', message = 'LINKEDIN_ALREADY_PUBLISHED';
  end if;

  insert into public.jobs (owner_id, revision_id, kind)
    values (p_owner_id, v_version.revision_id, 'linkedin_publish') returning * into v_job;
  insert into public.linkedin_publications (job_id, version_id, owner_id, member_urn, version_hash, locale, commentary, blog_url, api_version)
    values (v_job.id, v_version.id, p_owner_id, v_connection.member_urn, v_version.hash, v_version.locale, v_commentary, v_version.blog_url, p_api_version);
  return to_jsonb(v_job);
end;
$$;

create function public.begin_linkedin_send(p_job_id uuid, p_lease_token uuid, p_site_origin text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_job public.jobs%rowtype;
  v_approved public.linkedin_publications%rowtype;
  v_version public.channel_versions%rowtype;
  v_connection public.linkedin_connections%rowtype;
  v_error text;
begin
  select * into v_job from public.jobs where id = p_job_id and kind = 'linkedin_publish' and status = 'running'
    and lease_token = p_lease_token for update;
  if not found or v_job.lease_until <= clock_timestamp() then
    raise exception using errcode = '40001', message = 'STALE_LEASE';
  end if;
  select * into strict v_approved from public.linkedin_publications where job_id = v_job.id;
  if v_approved.send_intended_at is not null then raise exception using errcode = '40001', message = 'STALE_LEASE'; end if;

  if p_site_origin is null then
    v_error := 'NOT_CONFIGURED';
  else
    begin
      v_version := public.validate_linkedin_version(v_job.owner_id, v_approved.version_id, p_site_origin);
      if v_version.hash is distinct from v_approved.version_hash or v_version.locale is distinct from v_approved.locale
        or v_version.blog_url is distinct from v_approved.blog_url then v_error := 'STALE'; end if;
    exception when no_data_found or serialization_failure or invalid_parameter_value then
      v_error := sqlerrm;
    end;
  end if;

  if v_error is null then
    select * into v_connection from public.linkedin_connections where owner_id = v_job.owner_id for share;
    if not found or v_connection.expires_at <= clock_timestamp() then v_error := 'LINKEDIN_RECONNECT_REQUIRED';
    elsif v_connection.member_urn <> v_approved.member_urn then v_error := 'LINKEDIN_DESTINATION_CHANGED'; end if;
  end if;
  if v_job.lease_until <= clock_timestamp() then raise exception using errcode = '40001', message = 'STALE_LEASE'; end if;
  if v_error is not null then
    update public.jobs set status = 'failed', lease_token = null, lease_until = null, error_code = v_error,
      updated_at = now() where id = v_job.id;
    return jsonb_build_object('error', v_error);
  end if;

  update public.linkedin_publications set send_intended_at = clock_timestamp() where job_id = v_job.id;
  return jsonb_build_object('owner_id', v_job.owner_id, 'member_urn', v_approved.member_urn,
    'commentary', v_approved.commentary, 'api_version', v_approved.api_version, 'encrypted_token', v_connection.encrypted_token);
end;
$$;

create function public.finish_linkedin_send(
  p_job_id uuid, p_lease_token uuid, p_status text, p_external_id text, p_error_code text
) returns void language plpgsql security definer set search_path = '' as $$
declare v_job public.jobs%rowtype;
begin
  select * into v_job from public.jobs where id = p_job_id and kind = 'linkedin_publish' and status = 'running'
    and lease_token = p_lease_token for update;
  if not found or v_job.lease_until <= clock_timestamp() then
    raise exception using errcode = '40001', message = 'STALE_LEASE';
  end if;
  if p_status is null or p_status not in ('succeeded', 'failed', 'uncertain')
    or (p_status = 'succeeded') <> (p_external_id is not null) then
    raise exception using errcode = '22023', message = 'INVALID_LINKEDIN_RESULT';
  end if;
  update public.linkedin_publications set external_id = p_external_id
    where job_id = p_job_id and send_intended_at is not null;
  if not found then raise exception using errcode = '40001', message = 'STALE_LEASE'; end if;
  update public.jobs set status = p_status, error_code = p_error_code, lease_token = null, lease_until = null,
    updated_at = now() where id = p_job_id;
end;
$$;

create function public.confirm_linkedin_manually(p_owner_id uuid, p_job_id uuid, p_post_url text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if p_post_url is null or length(p_post_url) > 2000 or p_post_url !~ '^https://(www[.])?linkedin[.]com/(feed/update|posts)/[^[:space:]]+$' then
    raise exception using errcode = '22023', message = 'INVALID_LINKEDIN_URL';
  end if;
  update public.linkedin_publications lp set manual_post_url = p_post_url
    from public.jobs j where lp.job_id = p_job_id and lp.owner_id = p_owner_id and j.id = lp.job_id
      and j.status = 'uncertain' and lp.manual_post_url is null;
  if not found then raise exception using errcode = '40001', message = 'STALE'; end if;
end;
$$;

create function public.check_linkedin_job_transition() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.kind = 'linkedin_publish' and new.status = 'succeeded' and not exists (
    select 1 from public.linkedin_publications where job_id = new.id and external_id is not null
  ) then raise exception using errcode = '22023', message = 'LINKEDIN_ID_REQUIRED'; end if;
  if new.kind = 'linkedin_publish' and new.status = 'queued' and exists (
    select 1 from public.linkedin_publications where job_id = new.id and send_intended_at is not null
  ) then raise exception using errcode = '22023', message = 'LINKEDIN_SEND_ALREADY_STARTED'; end if;
  return new;
end;
$$;

create trigger check_linkedin_job_transition before insert or update of status on public.jobs
  for each row execute function public.check_linkedin_job_transition();

create or replace function public.claim_job()
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_job public.jobs%rowtype;
begin
  perform pg_advisory_xact_lock(48105, 1);
  update public.jobs j set status = 'uncertain', lease_token = null, lease_until = null,
    error_code = 'LINKEDIN_RESULT_UNKNOWN', updated_at = now()
    from public.linkedin_publications lp where lp.job_id = j.id and lp.send_intended_at is not null
      and j.status = 'running' and j.lease_until <= now();
  with expired as (
    update public.jobs j set status = 'failed', lease_token = null, lease_until = null,
      error_code = 'ATTEMPTS_EXHAUSTED', updated_at = now()
      where status = 'running' and lease_until <= now() and attempts >= 3
        and not exists (select 1 from public.linkedin_publications lp where lp.job_id = j.id and lp.send_intended_at is not null)
      returning id
  )
  update public.ai_usage_reservations u set state = 'uncertain'
    from expired where u.job_id = expired.id and u.state = 'reserved';
  if exists (select 1 from public.jobs where status = 'running' and lease_until > now()) then return null; end if;
  select j.* into v_job from public.jobs j
    where ((status = 'queued' and available_at <= now()) or (status = 'running' and lease_until <= now()))
      and not exists (select 1 from public.linkedin_publications lp where lp.job_id = j.id and lp.send_intended_at is not null)
    order by available_at, created_at limit 1 for update skip locked;
  if not found then return null; end if;
  if v_job.status = 'running' then
    update public.ai_usage_reservations set state = 'uncertain' where job_id = v_job.id and state = 'reserved';
  end if;
  update public.jobs set status = 'running', attempts = attempts + 1, lease_token = gen_random_uuid(),
    lease_until = now() + interval '120 seconds', updated_at = now()
    where id = v_job.id returning * into v_job;
  return to_jsonb(v_job);
end;
$$;

revoke all on function public.validate_linkedin_version(uuid, uuid, text),
  public.approve_linkedin(uuid, uuid, text, text, text, text), public.begin_linkedin_send(uuid, uuid, text),
  public.finish_linkedin_send(uuid, uuid, text, text, text), public.confirm_linkedin_manually(uuid, uuid, text),
  public.check_linkedin_job_transition() from public, anon, authenticated;
grant execute on function public.approve_linkedin(uuid, uuid, text, text, text, text),
  public.begin_linkedin_send(uuid, uuid, text), public.finish_linkedin_send(uuid, uuid, text, text, text),
  public.confirm_linkedin_manually(uuid, uuid, text) to service_role;
