create table public.channel_versions (
  id uuid primary key default gen_random_uuid(),
  revision_id uuid not null references public.article_revisions(id) on delete cascade,
  locale text not null check (locale in ('pt','en')),
  channel text not null check (channel in ('linkedin','substack')),
  body text not null check (length(body) <= 100000),
  hash text not null check (hash ~ '^[0-9a-f]{64}$'),
  blog_url text not null check (blog_url ~ '^https?://'),
  previous_version_id uuid references public.channel_versions(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (id, channel)
);
create index channel_versions_revision_idx on public.channel_versions(revision_id, channel, created_at desc);
create table public.channel_version_heads (
  revision_id uuid not null references public.article_revisions(id) on delete cascade,
  channel text not null check (channel in ('linkedin','substack')),
  version_id uuid not null references public.channel_versions(id) on delete cascade,
  primary key (revision_id, channel),
  unique (version_id)
);
alter table public.channel_version_heads enable row level security;

create table public.manual_channel_publications (
  version_id uuid primary key references public.channel_versions(id) on delete cascade,
  url text not null check (url ~ '^https?://'),
  recorded_by uuid not null references public.owners(user_id),
  recorded_at timestamptz not null default now()
);

alter table public.channel_versions enable row level security;
alter table public.manual_channel_publications enable row level security;
create policy "owner reads channel versions" on public.channel_versions for select to authenticated
  using (exists (select 1 from public.article_revisions r join public.articles a on a.id = r.article_id
    where r.id = revision_id and a.owner_id = auth.uid()));
create policy "owner reads channel version heads" on public.channel_version_heads for select to authenticated
  using (exists (select 1 from public.article_revisions r join public.articles a on a.id = r.article_id
    where r.id = revision_id and a.owner_id = auth.uid()));
create policy "owner reads manual channel publication records" on public.manual_channel_publications for select to authenticated
  using (exists (select 1 from public.channel_versions v join public.article_revisions r on r.id = v.revision_id
    join public.articles a on a.id = r.article_id where v.id = version_id and a.owner_id = auth.uid()));
revoke all on public.channel_versions, public.channel_version_heads, public.manual_channel_publications from public, anon, authenticated;
grant select on public.channel_versions, public.channel_version_heads, public.manual_channel_publications to authenticated;
grant all on public.channel_versions, public.manual_channel_publications to service_role;

create function public.create_channel_version(
  p_revision_id uuid, p_channel text, p_body text, p_hash text, p_blog_url text, p_previous_version_id uuid default null
) returns uuid language plpgsql security definer set search_path = '' as $$
declare v_revision public.article_revisions%rowtype; v_id uuid;
begin
  if auth.uid() is null or not exists (select 1 from public.owners where user_id = auth.uid()) then
    raise exception using errcode = '42501', message = 'UNAUTHORIZED';
  end if;
  if p_channel not in ('linkedin','substack') or p_body is null or length(p_body) > 100000
    or p_hash !~ '^[0-9a-f]{64}$' or p_blog_url !~ '^https?://' then
    raise exception using errcode = '22023', message = 'INVALID_CHANNEL_VERSION';
  end if;
  select r.* into v_revision from public.article_revisions r join public.articles a on a.id = r.article_id
    where r.id = p_revision_id and a.owner_id = auth.uid() and a.deleted_at is null for update of a;
  if not found or not exists (select 1 from public.publications p where p.revision_id = p_revision_id
      and p.locale = v_revision.locale and p.withdrawn_at is null) then
    raise exception using errcode = 'P0002', message = 'REQUIRES_PUBLIC_SOURCE';
  end if;
  if p_previous_version_id is not null and not exists (select 1 from public.channel_version_heads h
    where h.revision_id = p_revision_id and h.channel = p_channel and h.version_id = p_previous_version_id) then
    raise exception using errcode = '22023', message = 'INVALID_PREVIOUS_VERSION';
  end if;
  if p_previous_version_id is null and exists (select 1 from public.channel_version_heads h
    where h.revision_id = p_revision_id and h.channel = p_channel) then
    raise exception using errcode = '40001', message = 'STALE_CHANNEL_VERSION';
  end if;
  insert into public.channel_versions(revision_id,locale,channel,body,hash,blog_url,previous_version_id)
    values (p_revision_id,v_revision.locale,p_channel,p_body,p_hash,p_blog_url,p_previous_version_id) returning id into v_id;
  insert into public.channel_version_heads(revision_id,channel,version_id) values (p_revision_id,p_channel,v_id)
    on conflict (revision_id,channel) do update set version_id = excluded.version_id;
  return v_id;
end;
$$;

create function public.worker_create_channel_version(
  p_job_id uuid, p_lease_token uuid, p_body text, p_hash text, p_blog_url text
) returns uuid language plpgsql security definer set search_path = '' as $$
declare v_job public.jobs%rowtype; v_revision public.article_revisions%rowtype; v_previous uuid; v_id uuid;
begin
  select * into v_job from public.jobs where id = p_job_id and status = 'running'
    and lease_token = p_lease_token and lease_until > clock_timestamp() for update;
  if not found then raise exception using errcode = '40001', message = 'STALE_LEASE'; end if;
  if v_job.kind not in ('adaptation_linkedin','adaptation_substack') then
    raise exception using errcode = '22023', message = 'INVALID_JOB_KIND';
  end if;
  select r.* into v_revision from public.article_revisions r join public.articles a on a.id = r.article_id
    where r.id = v_job.revision_id and a.owner_id = v_job.owner_id and a.deleted_at is null for update of a;
  if not found or not exists (select 1 from public.publications p where p.revision_id = v_revision.id
    and p.locale = v_revision.locale and p.withdrawn_at is null) then
    raise exception using errcode = 'P0002', message = 'REQUIRES_PUBLIC_SOURCE';
  end if;
  if p_body is null or length(p_body) > 100000 or p_hash !~ '^[0-9a-f]{64}$' or p_blog_url !~ '^https?://' then
    raise exception using errcode = '22023', message = 'INVALID_CHANNEL_VERSION';
  end if;
  select h.version_id into v_previous from public.channel_version_heads h where h.revision_id = v_revision.id
    and h.channel = case when v_job.kind = 'adaptation_linkedin' then 'linkedin' else 'substack' end for update;
  if v_previous is distinct from (v_job.payload->>'expectedVersionId')::uuid then
    raise exception using errcode = '40001', message = 'STALE_CHANNEL_VERSION';
  end if;
  insert into public.channel_versions(revision_id,locale,channel,body,hash,blog_url,previous_version_id)
    values (v_revision.id,v_revision.locale,case when v_job.kind = 'adaptation_linkedin' then 'linkedin' else 'substack' end,
      p_body,p_hash,p_blog_url,v_previous) returning id into v_id;
  insert into public.channel_version_heads(revision_id,channel,version_id)
    values (v_revision.id,case when v_job.kind = 'adaptation_linkedin' then 'linkedin' else 'substack' end,v_id)
    on conflict (revision_id,channel) do update set version_id = excluded.version_id;
  perform public.finish_job_step(p_job_id, p_lease_token, 'succeeded', jsonb_build_object('channelVersionId', v_id));
  return v_id;
end;
$$;

create function public.record_manual_channel_publication(p_version_id uuid, p_url text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null or not exists (select 1 from public.owners where user_id = auth.uid()) then
    raise exception using errcode = '42501', message = 'UNAUTHORIZED';
  end if;
  if p_url !~ '^https?://' then raise exception using errcode = '22023', message = 'INVALID_URL'; end if;
  if not exists (select 1 from public.channel_versions v join public.article_revisions r on r.id = v.revision_id
    join public.articles a on a.id = r.article_id where v.id = p_version_id and v.channel = 'substack' and a.owner_id = auth.uid()) then
    raise exception using errcode = 'P0002', message = 'NOT_FOUND';
  end if;
  insert into public.manual_channel_publications(version_id,url,recorded_by) values (p_version_id,p_url,auth.uid())
    on conflict (version_id) do update set url = excluded.url, recorded_by = excluded.recorded_by, recorded_at = now();
end;
$$;

revoke all on function public.create_channel_version(uuid,text,text,text,text,uuid),
  public.record_manual_channel_publication(uuid,text),
  public.worker_create_channel_version(uuid,uuid,text,text,text) from public, anon, authenticated;
grant execute on function public.create_channel_version(uuid,text,text,text,text,uuid),
  public.record_manual_channel_publication(uuid,text) to authenticated;
grant execute on function public.worker_create_channel_version(uuid,uuid,text,text,text) to service_role;
