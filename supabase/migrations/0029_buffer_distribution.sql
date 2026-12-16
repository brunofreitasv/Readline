begin;

-- Old transport status, leases, receipts and snapshots are retained for audit.
-- Only an explicit new v3 publication below ever opts out of the legacy fence.
alter table public.publication_outbox add column distribution_legacy boolean not null default true;
create or replace function public.guard_publication_outbox() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    raise exception using errcode = '23000', message = 'IMMUTABLE_PUBLICATION_EVENT';
  end if;
  if (new.event_id, new.article_id, new.publication_id, new.revision_id,
      new.publication_version, new.published_at, new.slug, new.snapshot)
    is distinct from (old.event_id, old.article_id, old.publication_id, old.revision_id,
      old.publication_version, old.published_at, old.slug, old.snapshot)
    or new.distribution_legacy is distinct from old.distribution_legacy
    or (old.canonical_url is not null and new.canonical_url is distinct from old.canonical_url)
    or (old.invalidated_at is not null and new.invalidated_at is distinct from old.invalidated_at)
  then
    raise exception using errcode = '23000', message = 'IMMUTABLE_PUBLICATION_EVENT';
  end if;
  return new;
end;
$$;
drop index public.publication_outbox_pending_idx;
drop index public.publication_outbox_lease_idx;
revoke all on function public.publication_outbox_due(), public.claim_publication_event(),
  public.prepare_publication_event(uuid,uuid,text), public.finish_publication_event(uuid,uuid,text),
  public.owner_publication_outbox_status(uuid), public.retry_publication_event(uuid)
from public, anon, authenticated, service_role;

create function public.buffer_valid_id(value text) returns boolean
language sql immutable strict set search_path = '' as $$
  select (value collate "C") ~ '^[A-Za-z0-9_.:-]{1,160}$';
$$;

create table public.buffer_settings (
  owner_id uuid primary key references public.owners(user_id),
  generation integer not null default 0 check (generation >= 0),
  enabled boolean not null default false,
  mode text not null default 'draft' check (mode in ('draft','live')),
  account_id text check (public.buffer_valid_id(account_id)),
  organization_id text check (public.buffer_valid_id(organization_id)),
  key_expiry date check (key_expiry between date '2000-01-01' and date '2100-01-01'),
  provider_health text not null default 'unknown'
    check (provider_health in ('unknown','healthy','invalid_key','insufficient_scope','rate_limited','unavailable')),
  checked_at timestamptz,
  rate_limited_until timestamptz,
  check ((account_id is null) = (organization_id is null)),
  check (not enabled or account_id is not null),
  check (provider_health <> 'healthy' or (account_id is not null and checked_at is not null))
);

create table public.buffer_channels (
  owner_id uuid not null references public.buffer_settings(owner_id),
  channel_id text not null check (public.buffer_valid_id(channel_id)),
  service text not null check (service in ('twitter','linkedin','substack')),
  name text not null check (char_length(name) between 1 and 120 and name !~ '[[:cntrl:]]'),
  health text not null check (health in ('unknown','healthy','disconnected','locked','paused','no_permission')),
  can_publish boolean not null,
  can_read boolean not null,
  checked_at timestamptz not null,
  selected boolean not null default false,
  primary key (owner_id, channel_id)
);

create table public.buffer_destinations (
  event_id uuid not null references public.publication_outbox(event_id),
  owner_id uuid not null references public.owners(user_id),
  account_id text not null check (public.buffer_valid_id(account_id)),
  organization_id text not null check (public.buffer_valid_id(organization_id)),
  channel_id text not null check (public.buffer_valid_id(channel_id)),
  service text not null check (service in ('twitter','linkedin','substack')),
  channel_name text not null check (char_length(channel_name) between 1 and 120 and channel_name !~ '[[:cntrl:]]'),
  generation integer not null check (generation > 0),
  mode text not null check (mode in ('draft','live')),
  requires_approval boolean not null,
  status text not null default 'pending' check (status in ('pending','generating','awaiting_approval','ready',
    'armed','draft','scheduled','sending','sent','error','uncertain','skipped')),
  preview_text text check (char_length(preview_text) between 1 and 1500),
  preview_hash text check (preview_hash ~ '^[a-f0-9]{64}$'),
  approved_at timestamptz,
  arm_token uuid,
  armed_at timestamptz,
  attempts integer not null default 0 check (attempts between 0 and 3),
  lease_token uuid,
  lease_started_at timestamptz,
  lease_until timestamptz,
  available_at timestamptz not null default clock_timestamp(),
  provider_post_id text check (public.buffer_valid_id(provider_post_id)),
  provider_status text check (provider_status in ('draft','needs_approval','scheduled','sending','sent','error')),
  external_url text,
  reconcile_at timestamptz,
  reconcile_attempts integer not null default 0 check (reconcile_attempts between 0 and 96),
  checked_at timestamptz,
  error_code text check (error_code in ('AI_UNAVAILABLE','BUDGET_EXCEEDED','INVALID_PREVIEW','PREVIEW_FAILED',
    'ATTEMPTS_EXHAUSTED','PROVIDER_BLOCKED','PROVIDER_REJECTED','PROVIDER_UNCERTAIN','PROVIDER_POST_ERROR','STALE_INTENT')),
  primary key (event_id, channel_id),
  check ((preview_text is null) = (preview_hash is null)),
  check (approved_at is null or (requires_approval and preview_hash is not null)),
  check ((arm_token is null) = (armed_at is null)),
  check (armed_at is null or (preview_hash is not null and (not requires_approval or approved_at is not null))),
  check ((lease_token is null and lease_started_at is null and lease_until is null)
    or (lease_token is not null and lease_started_at is not null and lease_until > lease_started_at
      and status in ('ready','armed','draft','scheduled','sending','uncertain','awaiting_approval'))),
  check (status not in ('ready','awaiting_approval','armed','draft','scheduled','sending','sent','uncertain')
    or preview_hash is not null),
  check (status not in ('armed','draft','scheduled','sending','sent','uncertain') or armed_at is not null),
  check ((provider_status is null) = (provider_post_id is null)),
  check (provider_post_id is null or armed_at is not null),
  check (status <> 'sent' or provider_status is not distinct from 'sent'),
  check (external_url is null or provider_post_id is not null)
);
-- Protect the frozen identity and one-time intent even against future
-- worker paths; the volatile lease and provider observation remain mutable.
create function public.guard_buffer_destination() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    raise exception using errcode = '23000', message = 'IMMUTABLE_BUFFER_DESTINATION';
  end if;
  if (new.event_id,new.owner_id,new.account_id,new.organization_id,new.channel_id,new.service,new.channel_name,
      new.generation,new.mode,new.requires_approval)
    is distinct from (old.event_id,old.owner_id,old.account_id,old.organization_id,old.channel_id,old.service,old.channel_name,
      old.generation,old.mode,old.requires_approval)
    or (old.preview_hash is not null and (new.preview_hash,new.preview_text)
      is distinct from (old.preview_hash,old.preview_text))
    or (old.approved_at is not null and new.approved_at is distinct from old.approved_at)
    or (old.arm_token is not null and (new.arm_token,new.armed_at) is distinct from (old.arm_token,old.armed_at))
    or (old.provider_post_id is not null and new.provider_post_id is distinct from old.provider_post_id)
  then raise exception using errcode = '23000', message = 'IMMUTABLE_BUFFER_DESTINATION'; end if;
  return new;
end;
$$;
create trigger buffer_destination_immutable before update or delete on public.buffer_destinations
  for each row execute function public.guard_buffer_destination();
create index buffer_destinations_dispatch on public.buffer_destinations(available_at, event_id, channel_id)
  where status = 'ready' and armed_at is null;
create index buffer_destinations_reconcile on public.buffer_destinations(reconcile_at, event_id, channel_id)
  where reconcile_at is not null;
create index buffer_destinations_armed on public.buffer_destinations(lease_until)
  where status = 'armed';
create unique index buffer_destination_provider_post_unique
  on public.buffer_destinations(account_id, organization_id, provider_post_id)
  where provider_post_id is not null;

alter table public.buffer_settings enable row level security;
alter table public.buffer_channels enable row level security;
alter table public.buffer_destinations enable row level security;
revoke all on public.buffer_settings, public.buffer_channels, public.buffer_destinations
  from public, anon, authenticated, service_role;
-- Review and preview jobs use definer RPCs; old service-role table grants must
-- not provide a path to manufacture preview jobs or rewrite exact subjects.
revoke insert, update, delete, truncate, references, trigger on public.jobs
  from public, anon, authenticated, service_role;

alter table public.jobs add column publication_event_id uuid references public.publication_outbox(event_id);
alter table public.jobs drop constraint jobs_kind_check;
alter table public.jobs add constraint jobs_kind_check check (kind in ('review','translation','adaptation_linkedin',
  'adaptation_substack','linkedin_publish','content_translation','distribution_preview'));
alter table public.jobs add constraint jobs_buffer_subject_check
  check ((kind = 'distribution_preview') = (publication_event_id is not null));
alter table public.jobs add column buffer_preview_retries smallint not null default 0
  check (buffer_preview_retries between 0 and 1 and (kind = 'distribution_preview' or buffer_preview_retries = 0));
drop index public.jobs_one_active_kind;
create unique index jobs_one_active_kind on public.jobs (revision_id, kind)
  where status in ('queued','running') and kind <> 'distribution_preview';
create unique index jobs_one_buffer_preview on public.jobs(publication_event_id)
  where publication_event_id is not null;
create index jobs_buffer_preview_due on public.jobs(available_at, created_at)
  where kind = 'distribution_preview' and status in ('queued','running');

-- All Buffer intent transitions serialize on article -> settings -> job or
-- destination. Withdrawal takes the same article lock in unpublish_article;
-- editing configuration takes only the settings row. Before arm, action
-- eligibility is a derived property, never a mutable flag on the event.
create function public.buffer_lock_event(p_event_id uuid, p_owner_id uuid default null) returns uuid
language plpgsql set search_path = '' as $$
declare v_owner uuid;
begin
  select a.owner_id into v_owner from public.publication_outbox e
    join public.articles a on a.id = e.article_id
    where e.event_id = p_event_id and not e.distribution_legacy
      and (p_owner_id is null or a.owner_id = p_owner_id)
    for update of a;
  if not found then return null; end if;
  perform 1 from public.buffer_settings where owner_id = v_owner for update;
  if not found then return null; end if;
  return v_owner;
end;
$$;

create function public.buffer_eligible(d public.buffer_destinations) returns boolean
language sql stable set search_path = '' as $$
  select public.publication_event_is_current(d.event_id) and exists (
    select 1 from public.buffer_settings s join public.buffer_channels c on c.owner_id = s.owner_id
    where s.owner_id = d.owner_id and s.enabled and s.generation = d.generation and s.mode = d.mode
      and s.account_id = d.account_id and s.organization_id = d.organization_id
      and c.channel_id = d.channel_id and c.service = d.service and c.selected
  );
$$;

create function public.buffer_destination_json(d public.buffer_destinations) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('eventId',d.event_id,'accountId',d.account_id,'organizationId',d.organization_id,
    'channelId',d.channel_id,'service',d.service,'channelName',d.channel_name,'generation',d.generation,
    'mode',d.mode,'requiresApproval',d.requires_approval,'status',
      case when d.armed_at is null and d.status <> 'error' and not public.buffer_eligible(d) then 'skipped'
        when d.status = 'armed' and d.lease_until <= clock_timestamp() then 'uncertain' else d.status end,
    'previewText',d.preview_text,'previewHash',d.preview_hash,'approvedAt',d.approved_at,'armedAt',d.armed_at,
    'providerStatus',d.provider_status,'externalUrl',d.external_url,'checkedAt',d.checked_at,'errorCode',d.error_code);
$$;

create function public.buffer_settings_json(p_owner_id uuid) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('generation',coalesce(s.generation,0),'enabled',coalesce(s.enabled,false),
    'mode',coalesce(s.mode,'draft'),'accountId',s.account_id,'organizationId',s.organization_id,
    'keyExpiry',s.key_expiry,'rateLimitedUntil',s.rate_limited_until,'providerHealth',coalesce(s.provider_health,'unknown'),'checkedAt',s.checked_at,
    'channels',coalesce((select jsonb_agg(jsonb_build_object(
      'channelId',c.channel_id,'service',c.service,'name',c.name,'health',c.health,'selected',c.selected,
      'canPublish',c.can_publish,'canRead',c.can_read,'checkedAt',c.checked_at) order by c.service,c.channel_id)
      from public.buffer_channels c where c.owner_id = p_owner_id), '[]'::jsonb))
  from (select 1) anchor left join public.buffer_settings s on s.owner_id = p_owner_id;
$$;

create function public.owner_buffer_settings() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.owners where user_id = auth.uid()) then
    raise exception using errcode = '42501', message = 'UNAUTHORIZED';
  end if;
  return public.buffer_settings_json(auth.uid());
end;
$$;

create function public.owner_set_buffer_settings(p_expected_generation integer, p_enabled boolean,
  p_mode text, p_channel_ids text[], p_key_expiry date) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_owner uuid := auth.uid();
  v_current public.buffer_settings;
  v_old_ids text[];
  v_ids text[];
begin
  if not exists (select 1 from public.owners where user_id = v_owner) then
    raise exception using errcode = '42501', message = 'UNAUTHORIZED';
  end if;
  if p_expected_generation is null or p_expected_generation < 0 or p_enabled is null
    or p_mode is null or p_mode not in ('draft','live') or p_channel_ids is null
    or cardinality(p_channel_ids) > 30 or (p_enabled and cardinality(p_channel_ids) = 0)
    or (p_key_expiry is not null and p_key_expiry not between date '2000-01-01' and date '2100-01-01')
    or exists (select 1 from unnest(p_channel_ids) id where public.buffer_valid_id(id) is not true)
    or cardinality(p_channel_ids) <> (select count(distinct id) from unnest(p_channel_ids) id)
  then raise exception using errcode = '22023', message = 'INVALID_BUFFER_SETTINGS'; end if;

  insert into public.buffer_settings(owner_id) values (v_owner) on conflict do nothing;
  select * into v_current from public.buffer_settings where owner_id = v_owner for update;
  if v_current.generation <> p_expected_generation then
    raise exception using errcode = '40001', message = 'BUFFER_SETTINGS_STALE';
  end if;
  if (p_enabled and v_current.account_id is null) or exists (
    select 1 from unnest(p_channel_ids) id
    where not exists (select 1 from public.buffer_channels c where c.owner_id = v_owner and c.channel_id = id
      and (c.selected or (c.health = 'healthy' and c.can_publish and v_current.provider_health = 'healthy')))
  ) then raise exception using errcode = '22023', message = 'UNVERIFIED_BUFFER_CHANNEL'; end if;

  select array(select channel_id from public.buffer_channels where owner_id = v_owner and selected order by channel_id)
    into v_old_ids;
  select array(select id from unnest(p_channel_ids) id order by id) into v_ids;
  if (v_old_ids, v_current.enabled, v_current.mode) is distinct from (v_ids, p_enabled, p_mode) then
    update public.buffer_settings set generation = generation + 1, enabled = p_enabled, mode = p_mode
      where owner_id = v_owner;
    update public.buffer_channels set selected = (channel_id = any(v_ids)) where owner_id = v_owner;
  end if;
  update public.buffer_settings set key_expiry = p_key_expiry where owner_id = v_owner;
  return public.buffer_settings_json(v_owner);
end;
$$;

create function public.store_buffer_health(p_owner_id uuid, p_expected_generation integer,
  p_account_id text, p_organization_id text, p_health text, p_checked_at timestamptz, p_channels jsonb) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  v_current public.buffer_settings;
  v_changed boolean;
begin
  if p_owner_id is null or p_expected_generation is null or p_expected_generation < 0
    or p_health is null or p_health not in ('healthy','invalid_key','insufficient_scope','rate_limited','unavailable','unknown','binding_lost')
    or p_checked_at is null or p_checked_at > clock_timestamp() + interval '5 seconds'
    or p_checked_at < clock_timestamp() - interval '5 minutes'
    or (p_health = 'healthy' and (public.buffer_valid_id(p_account_id) is not true
      or public.buffer_valid_id(p_organization_id) is not true or jsonb_typeof(p_channels) is distinct from 'array'))
    or (p_health = 'binding_lost' and (p_channels is not null
      or (p_account_id collate "C" ~ '^[A-Za-z0-9_.:@-]{1,128}$') is not true
      or public.buffer_valid_id(p_organization_id) is not true))
    or (p_health not in ('healthy','binding_lost') and (p_channels is not null or p_account_id is not null or p_organization_id is not null))
  then raise exception using errcode = '22023', message = 'INVALID_BUFFER_HEALTH'; end if;
  if not exists (select 1 from public.owners where user_id = p_owner_id) then return false; end if;

  if p_health = 'healthy' then
    if jsonb_array_length(p_channels) > 150 or exists (
      select 1 from jsonb_to_recordset(p_channels)
        c("channelId" text, service text, name text, health text, "canPublish" boolean, "canRead" boolean)
      where public.buffer_valid_id(c."channelId") is not true or c.service is null
        or c.service not in ('twitter','linkedin','substack') or c.name is null
        or char_length(c.name) not between 1 and 120 or c.name ~ '[[:cntrl:]]'
        or c.health is null or c.health not in ('unknown','healthy','disconnected','locked','paused','no_permission')
        or c."canPublish" is null or c."canRead" is null
    ) or jsonb_array_length(p_channels) <> (select count(distinct x->>'channelId') from jsonb_array_elements(p_channels) x)
    then raise exception using errcode = '22023', message = 'INVALID_BUFFER_CHANNELS'; end if;
  end if;

  insert into public.buffer_settings(owner_id) values (p_owner_id) on conflict do nothing;
  select * into v_current from public.buffer_settings where owner_id = p_owner_id for update;
  if v_current.generation <> p_expected_generation then return false; end if;
  if v_current.checked_at > p_checked_at and p_health not in ('binding_lost','rate_limited') then return false; end if;
  -- Internal command, not a public health code. The service has verified
  -- the observed account but cannot verify this exact bound organization.
  if p_health = 'binding_lost' then
    if v_current.organization_id is distinct from p_organization_id then return false; end if;
    delete from public.buffer_channels where owner_id = p_owner_id;
    update public.buffer_settings set account_id = null, organization_id = null,
      enabled = false, generation = generation + 1, key_expiry = null,
      rate_limited_until = null, provider_health = 'insufficient_scope', checked_at = greatest(checked_at,p_checked_at)
      where owner_id = p_owner_id;
    return true;
  end if;

  v_changed := p_health = 'healthy' and (
    (v_current.account_id,v_current.organization_id) is distinct from (p_account_id,p_organization_id)
    or exists (select 1 from public.buffer_channels c join jsonb_array_elements(p_channels) x
      on x->>'channelId' = c.channel_id where c.owner_id = p_owner_id and c.service <> x->>'service')
  );
  if v_changed then
    delete from public.buffer_channels where owner_id = p_owner_id;
    update public.buffer_settings set account_id = p_account_id, organization_id = p_organization_id,
      enabled = false, generation = generation + 1, key_expiry = null,
      rate_limited_until = case when (v_current.account_id,v_current.organization_id) = (p_account_id,p_organization_id)
        then rate_limited_until end
      where owner_id = p_owner_id;
  end if;
  update public.buffer_settings set provider_health = case when p_health = 'healthy' and not v_changed
    and rate_limited_until > clock_timestamp() then 'rate_limited' else p_health end,
    checked_at = greatest(checked_at,p_checked_at),
    rate_limited_until = case when p_health = 'rate_limited'
      then greatest(rate_limited_until, clock_timestamp() + interval '15 minutes') else rate_limited_until end
    where owner_id = p_owner_id;
  if p_health <> 'healthy' then return true; end if;

  -- A missing channel keeps its selection as a disconnected intent until
  -- the owner changes selection; it cannot arm on the old observation.
  update public.buffer_channels c set health = 'disconnected', can_publish = false, can_read = false, checked_at = p_checked_at
    where c.owner_id = p_owner_id and c.selected and not exists (select 1 from jsonb_array_elements(p_channels) x
      where x->>'channelId' = c.channel_id);
  delete from public.buffer_channels c where c.owner_id = p_owner_id and not c.selected
    and not exists (select 1 from jsonb_array_elements(p_channels) x where x->>'channelId' = c.channel_id);
  insert into public.buffer_channels(owner_id,channel_id,service,name,health,can_publish,can_read,checked_at)
    select p_owner_id,c."channelId",c.service,c.name,c.health,c."canPublish",c."canRead",p_checked_at
      from jsonb_to_recordset(p_channels)
        c("channelId" text, service text, name text, health text, "canPublish" boolean, "canRead" boolean)
    on conflict (owner_id, channel_id) do update set name = excluded.name, health = excluded.health,
      can_publish = excluded.can_publish, can_read = excluded.can_read, checked_at = excluded.checked_at;
  return true;
end;
$$;

create function public.buffer_preview_retryable(j public.jobs,p_owner_id uuid) returns boolean
language sql stable set search_path = '' as $$
  select j.owner_id = p_owner_id and j.kind = 'distribution_preview' and j.status = 'failed'
    and j.buffer_preview_retries = 0 and j.error_code in ('AI_UNAVAILABLE','BUDGET_EXCEEDED','INVALID_PREVIEW','PREVIEW_FAILED')
    and not exists (select 1 from public.ai_usage_reservations u where u.job_id = j.id and u.state <> 'settled')
    and exists (select 1 from public.buffer_destinations d where d.event_id = j.publication_event_id)
    and not exists (
      select 1 from public.buffer_destinations d where d.event_id = j.publication_event_id and (
        d.owner_id <> p_owner_id or not public.buffer_eligible(d) or d.status <> 'error'
        or d.error_code is distinct from j.error_code or d.preview_hash is not null
        or d.approved_at is not null or d.arm_token is not null or d.provider_post_id is not null
      )
    );
$$;

create function public.owner_article_distribution(p_article_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.articles a join public.owners o on o.user_id = a.owner_id
    where a.id = p_article_id and a.owner_id = auth.uid() and a.deleted_at is null) then
    raise exception using errcode = '42501', message = 'UNAUTHORIZED';
  end if;
  return jsonb_build_object('articleId',p_article_id,'events',coalesce((
    select jsonb_agg(jsonb_build_object('eventId',e.event_id,'revisionId',e.revision_id,
      'publicationVersion',e.publication_version,'publishedAt',e.published_at,'legacy',e.distribution_legacy,
      'current',public.publication_event_is_current(e.event_id),
      'canRetryPreview',exists (select 1 from public.jobs j where j.publication_event_id = e.event_id
        and public.buffer_preview_retryable(j,auth.uid())), 'destinations',coalesce((
        select jsonb_agg(public.buffer_destination_json(d) order by d.service,d.channel_id)
          from public.buffer_destinations d where d.event_id = e.event_id and d.owner_id = auth.uid()), '[]'::jsonb))
      order by e.publication_version desc)
    from public.publication_outbox e where e.article_id = p_article_id), '[]'::jsonb));
end;
$$;

create function public.owner_approve_buffer_preview(p_event_id uuid,p_channel_id text,p_preview_hash text) returns boolean
language plpgsql security definer set search_path = '' as $$
declare v_owner uuid := auth.uid();
begin
  if not exists (select 1 from public.owners where user_id = v_owner) then
    raise exception using errcode = '42501', message = 'UNAUTHORIZED';
  end if;
  if public.buffer_lock_event(p_event_id, v_owner) is distinct from v_owner then return false; end if;
  update public.buffer_destinations d set status = 'ready', approved_at = coalesce(d.approved_at,clock_timestamp())
    where d.event_id = p_event_id and d.channel_id = p_channel_id and d.owner_id = v_owner and d.armed_at is null
      and d.requires_approval and d.status in ('awaiting_approval','ready') and d.preview_hash = p_preview_hash
      and public.buffer_eligible(d);
  return found;
end;
$$;

create function public.snapshot_buffer_distribution(p_event_id uuid, p_owner_id uuid, p_revision_id uuid,
  p_requires_approval boolean) returns void
language plpgsql set search_path = '' as $$
declare v_settings public.buffer_settings;
begin
  select * into v_settings from public.buffer_settings where owner_id = p_owner_id for update;
  if not found or not v_settings.enabled then return; end if;

  insert into public.buffer_destinations(event_id,owner_id,account_id,organization_id,channel_id,service,
    channel_name,generation,mode,requires_approval)
    select p_event_id,p_owner_id,v_settings.account_id,v_settings.organization_id,c.channel_id,c.service,
      c.name,v_settings.generation,v_settings.mode,p_requires_approval
    from public.buffer_channels c where c.owner_id = p_owner_id and c.selected;
  if found then
    insert into public.jobs (owner_id,revision_id,kind,publication_event_id)
      values (p_owner_id,p_revision_id,'distribution_preview',p_event_id);
  end if;
end;
$$;

-- Exact 0027 publication body; only explicit event eligibility and snapshot insertion change.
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
  v_expected_count integer;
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
  select count(*) into v_expected_count from public.review_findings f where f.revision_id = v_revision.id and f.job_id = v_review_job_id;
  select count(distinct acknowledged.id) into v_given_count
    from unnest(coalesce(p_acknowledged_finding_ids, '{}')) as acknowledged(id);
  if v_expected_count <> v_given_count or v_given_count <> coalesce(cardinality(p_acknowledged_finding_ids), 0) or exists (
    select 1 from public.review_findings f where f.revision_id = v_revision.id and f.job_id = v_review_job_id
      and not (f.id = any(coalesce(p_acknowledged_finding_ids, '{}')))
  ) or exists (
    select 1 from unnest(coalesce(p_acknowledged_finding_ids, '{}')) as acknowledged(id)
      where not exists (select 1 from public.review_findings f where f.id = acknowledged.id and f.revision_id = v_revision.id and f.job_id = v_review_job_id)
  ) then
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


-- Preserve review and retired-kind dispatch/settlement semantics.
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
  if p_kind is distinct from 'review' then
    raise exception using errcode = '22023', message = 'INVALID_JOB_KIND';
  end if;
  select r.* into v_revision from public.article_revisions r join public.articles a on a.id = r.article_id
    where r.id = p_revision_id and a.owner_id = v_owner and a.deleted_at is null
      and length(r.body) <= 100000 for update of a;
  if not found then raise exception using errcode = 'P0002', message = 'NOT_FOUND'; end if;

  if p_kind = 'review' and not exists (
    select 1 from public.articles a join public.article_heads h on h.article_id = a.id and h.locale = a.source_locale
    where a.id = v_revision.article_id and h.revision_id = v_revision.id and v_revision.source_revision_id is null
  ) then
    raise exception using errcode = '40001', message = 'STALE';
  end if;

  insert into public.jobs (owner_id, revision_id, kind, payload, review_generation)
    values (v_owner, p_revision_id, p_kind, p_payload, case when p_kind = 'review' then
      coalesce((select max(j.review_generation) from public.jobs j where j.revision_id = p_revision_id and j.kind = 'review'), 0) + 1
    end)
    on conflict (revision_id, kind) where status in ('queued', 'running') and kind <> 'distribution_preview'
    do update set revision_id = excluded.revision_id
    returning * into v_job;
  return to_jsonb(v_job);
end;
$$;

create or replace function public.claim_job()
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_job public.jobs%rowtype;
begin
  perform pg_advisory_xact_lock(48105, 1);
  with expired as (
    update public.jobs j set status = 'failed', lease_token = null, lease_until = null,
      error_code = 'ATTEMPTS_EXHAUSTED', updated_at = now()
      where status = 'running' and lease_until <= now() and attempts >= 3
        and j.kind not in ('adaptation_linkedin', 'adaptation_substack', 'linkedin_publish', 'distribution_preview')
      returning id
  )
  update public.ai_usage_reservations u set state = 'uncertain'
    from expired where u.job_id = expired.id and u.state = 'reserved';
  if exists (select 1 from public.jobs where kind <> 'distribution_preview' and status = 'running' and lease_until > now()) then return null; end if;
  select j.* into v_job from public.jobs j
    where ((status = 'queued' and available_at <= now()) or (status = 'running' and lease_until <= now()))
      and j.kind not in ('adaptation_linkedin', 'adaptation_substack', 'linkedin_publish', 'distribution_preview')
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

create or replace function public.cancel_job(p_job_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v_cancelled uuid;
begin
  update public.jobs set status = 'cancelled', lease_token = null, lease_until = null, updated_at = now()
    where id = p_job_id and owner_id = auth.uid() and status in ('queued', 'running')
      and kind <> 'distribution_preview' and (kind <> 'linkedin_publish' or status = 'queued') returning id into v_cancelled;
  update public.ai_usage_reservations set state = 'uncertain' where job_id = v_cancelled and state = 'reserved';
end;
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
create function public.buffer_preview_hash(d public.buffer_destinations,p_text text) returns text
language sql immutable set search_path = '' as $$
  select encode(sha256(convert_to(array_to_json(array['readline-buffer-v1',d.event_id::text,d.account_id,
    d.organization_id,d.channel_id,d.service,d.generation::text,d.mode,p_text])::text,'UTF8')),'hex');
$$;

create function public.buffer_preview_is_current(p_job_id uuid,p_lease_token uuid) returns boolean
language sql volatile security definer set search_path = '' as $$
  select exists (select 1 from public.jobs j
    where j.id = p_job_id and j.kind = 'distribution_preview' and j.status = 'running'
      and j.lease_token = p_lease_token and j.lease_until > clock_timestamp()
      and exists (select 1 from public.buffer_destinations d where d.event_id = j.publication_event_id
        and d.status = 'generating' and public.buffer_eligible(d)));
$$;

create function public.claim_buffer_preview() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_job public.jobs;
begin
  -- Preserve review precedence. Preview leases are not part of claim_job().
  perform pg_advisory_xact_lock(48105,1);
  if exists (select 1 from public.jobs j where
    (j.kind = 'review' and ((j.status = 'queued' and j.available_at <= now()) or j.status = 'running'))
    or (j.kind = 'distribution_preview' and j.status = 'running' and j.lease_until > now()))
  then return null; end if;
  select j.* into v_job from public.jobs j where j.kind = 'distribution_preview' and j.attempts < 3
    and ((j.status = 'queued' and j.available_at <= now()) or (j.status = 'running' and j.lease_until <= now()))
    and exists (select 1 from public.buffer_destinations d where d.event_id = j.publication_event_id and public.buffer_eligible(d))
    order by j.available_at,j.created_at,j.id limit 1 for update skip locked;
  if not found then return null; end if;
  if v_job.status = 'running' then
    update public.ai_usage_reservations set state = 'uncertain' where job_id = v_job.id and state = 'reserved';
  end if;
  update public.jobs set status = 'running', attempts = attempts + 1, lease_token = gen_random_uuid(),
    lease_until = clock_timestamp() + interval '120 seconds', updated_at = clock_timestamp()
    where id = v_job.id returning * into v_job;
  update public.buffer_destinations set status = 'generating', error_code = null
    where event_id = v_job.publication_event_id and status in ('pending','generating');
  return (select jsonb_build_object('job',to_jsonb(v_job),'event',e.snapshot,'slug',e.slug,'channels',
      (select jsonb_agg(public.buffer_destination_json(d) order by d.service,d.channel_id)
        from public.buffer_destinations d where d.event_id = e.event_id and d.status = 'generating'))
    from public.publication_outbox e where e.event_id = v_job.publication_event_id);
end;
$$;

create function public.finish_buffer_preview(p_job_id uuid,p_lease_token uuid,p_copies jsonb,
  p_error_code text,p_retry boolean) returns boolean
language plpgsql security definer set search_path = '' as $$
declare v_event_id uuid; v_job public.jobs; v_retry boolean;
begin
  if p_retry is null or (p_error_code is not null and p_error_code not in
      ('AI_UNAVAILABLE','BUDGET_EXCEEDED','INVALID_PREVIEW','PREVIEW_FAILED'))
    or (p_error_code is null and (p_retry or jsonb_typeof(p_copies) is distinct from 'array'))
    or (p_error_code is not null and p_copies is not null)
  then raise exception using errcode = '22023', message = 'INVALID_BUFFER_PREVIEW_RESULT'; end if;
  select publication_event_id into v_event_id from public.jobs where id = p_job_id and kind = 'distribution_preview';
  if public.buffer_lock_event(v_event_id) is null then return false; end if;
  select * into v_job from public.jobs where id = p_job_id and kind = 'distribution_preview'
    and status = 'running' and lease_token = p_lease_token for update;
  if not found or v_job.lease_until <= clock_timestamp() or not public.buffer_preview_is_current(p_job_id,p_lease_token)
  then return false; end if;
  v_retry := p_retry and v_job.attempts < 3;
  if p_error_code is null then
    if jsonb_array_length(p_copies) <> (select count(*) from public.buffer_destinations d where d.event_id = v_event_id)
      or jsonb_array_length(p_copies) <> (select count(distinct x->>'channelId') from jsonb_array_elements(p_copies) x)
      or exists (select 1 from jsonb_to_recordset(p_copies) x("channelId" text, text text, "previewHash" text)
        left join public.buffer_destinations d on d.event_id = v_event_id and d.channel_id = x."channelId"
        where d.event_id is null or not public.buffer_eligible(d) or d.status <> 'generating'
          or x.text is null or char_length(x.text) not between 1 and 1500
          or x."previewHash" is distinct from public.buffer_preview_hash(d,x.text))
    then raise exception using errcode = '22023', message = 'INVALID_BUFFER_PREVIEW_COPY'; end if;
    update public.buffer_destinations d set preview_text = x.text, preview_hash = x."previewHash",
      status = case when d.requires_approval then 'awaiting_approval' else 'ready' end,
      available_at = clock_timestamp(), error_code = null
      from jsonb_to_recordset(p_copies) x("channelId" text, text text, "previewHash" text)
      where d.event_id = v_event_id and d.channel_id = x."channelId";
  else
    update public.buffer_destinations set status = case when v_retry then 'pending' else 'error' end,
      error_code = p_error_code where event_id = v_event_id and status = 'generating';
  end if;
  update public.jobs set status = case when p_error_code is null then 'succeeded' when v_retry then 'queued' else 'failed' end,
    updated_at = clock_timestamp(), available_at = clock_timestamp() + (60 * attempts) * interval '1 second',
    lease_token = null,lease_until = null,error_code = p_error_code where id = p_job_id;
  update public.ai_usage_reservations set state = 'uncertain' where job_id = p_job_id and state = 'reserved';
  return true;
end;
$$;

create function public.owner_retry_buffer_preview(p_event_id uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  v_owner uuid := auth.uid();
  v_job public.jobs;
begin
  if not exists (select 1 from public.owners where user_id = v_owner) then
    raise exception using errcode = '42501', message = 'UNAUTHORIZED';
  end if;
  if public.buffer_lock_event(p_event_id,v_owner) is distinct from v_owner then return false; end if;

  select * into v_job from public.jobs where publication_event_id = p_event_id and owner_id = v_owner
    and kind = 'distribution_preview' for update;
  if not found or public.buffer_preview_retryable(v_job,v_owner) is not true then return false; end if;

  -- Same job and event. Prior usage/reservations are never altered. A new
  -- lease gets a new attempt key and the normal shared monthly budget check.
  update public.jobs set status = 'queued', buffer_preview_retries = buffer_preview_retries + 1,
    attempts = 0, available_at = clock_timestamp(), updated_at = clock_timestamp(), error_code = null
    where id = v_job.id;
  update public.buffer_destinations set status = 'pending', error_code = null where event_id = p_event_id;
  return true;
end;
$$;

create function public.buffer_worker_destination_json(d public.buffer_destinations) returns jsonb
language sql stable set search_path = '' as $$
  select public.buffer_destination_json(d) || jsonb_build_object('ownerId',d.owner_id,
    'leaseToken',d.lease_token,'leaseStartedAt',d.lease_started_at,'leaseUntil',d.lease_until,
    'providerPostId',d.provider_post_id,'attempts',d.attempts,'reconcileAttempts',d.reconcile_attempts,
    'settingsGeneration',(select generation from public.buffer_settings s where s.owner_id = d.owner_id));
$$;

create function public.claim_buffer_destination() returns jsonb
language sql security definer set search_path = '' as $$
  with picked as (
    select event_id,channel_id from public.buffer_destinations d where d.status = 'ready' and d.armed_at is null
      and d.available_at <= now() and (d.lease_until is null or d.lease_until <= now()) and d.attempts < 3
      and public.buffer_eligible(d) and not exists (
        select 1 from public.buffer_settings s where s.owner_id = d.owner_id and s.rate_limited_until > now()
      )
    order by available_at,event_id,channel_id limit 1 for update skip locked
  )
  update public.buffer_destinations d set lease_token = gen_random_uuid(), lease_started_at = clock_timestamp(),
    lease_until = clock_timestamp() + interval '60 seconds', attempts = attempts + 1
    from picked p where d.event_id = p.event_id and d.channel_id = p.channel_id
    returning public.buffer_worker_destination_json(d);
$$;

create function public.defer_buffer_destination(p_event_id uuid,p_channel_id text,p_lease_token uuid,
  p_error_code text,p_delay_seconds integer) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  if p_error_code not in ('PROVIDER_BLOCKED','STALE_INTENT') or p_error_code is null
    or p_delay_seconds is null or p_delay_seconds not between 60 and 3600
  then raise exception using errcode = '22023', message = 'INVALID_BUFFER_DEFERRAL'; end if;
  update public.buffer_destinations d set error_code = p_error_code,
    status = case when not public.buffer_eligible(d) or p_error_code = 'STALE_INTENT' then 'skipped'
      when d.attempts >= 3 then 'error' else 'ready' end,
    available_at = clock_timestamp() + p_delay_seconds * interval '1 second',
    lease_token = null,lease_started_at = null,lease_until = null
    where d.event_id = p_event_id and d.channel_id = p_channel_id and d.status = 'ready' and d.armed_at is null
      and d.lease_token = p_lease_token and d.lease_until > clock_timestamp();
  return found;
end;
$$;

create function public.arm_buffer_destination(p_event_id uuid,p_channel_id text,p_lease_token uuid,
  p_preview_hash text,p_generation integer,p_mode text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_destination public.buffer_destinations;
begin
  if public.buffer_lock_event(p_event_id) is null then return null; end if;
  update public.buffer_destinations d
    set status = 'armed',armed_at = clock_timestamp(),arm_token = d.lease_token,
      error_code = null,lease_until = clock_timestamp() + interval '90 seconds'
    where d.event_id = p_event_id and d.channel_id = p_channel_id and d.status = 'ready'
      and d.armed_at is null and d.lease_token = p_lease_token and d.lease_until > clock_timestamp()
      and d.preview_hash = p_preview_hash and d.generation = p_generation and d.mode = p_mode
      and (not d.requires_approval or d.approved_at is not null) and public.buffer_eligible(d)
      and exists (
        select 1 from public.buffer_settings s join public.buffer_channels c on c.owner_id = s.owner_id
        where s.owner_id = d.owner_id and c.channel_id = d.channel_id and s.provider_health = 'healthy'
          and (s.rate_limited_until is null or s.rate_limited_until <= clock_timestamp())
          and c.health = 'healthy' and c.can_publish and s.checked_at >= d.lease_started_at
          and c.checked_at >= d.lease_started_at and s.checked_at >= clock_timestamp() - interval '60 seconds'
      )
    returning * into v_destination;
  if not found then return null; end if;
  return public.buffer_worker_destination_json(v_destination);
end;
$$;

create function public.buffer_safe_external_url(p_service text,p_url text) returns text
language sql immutable set search_path = '' as $$
  select case when char_length(p_url) <= 500 and (
    (p_service = 'twitter' and p_url collate "C" ~ '^https://(www[.])?(x[.]com|twitter[.]com)/[A-Za-z0-9_]{1,30}/status/[0-9]+/?$')
    or (p_service = 'linkedin' and p_url collate "C" ~ '^https://www[.]linkedin[.]com/(feed/update/urn:li:(activity|share|ugcPost):[0-9]+|posts/[A-Za-z0-9_-]+)/?$')
    or (p_service = 'substack' and p_url collate "C" ~ '^https://(www[.])?substack[.]com/(note/c-[0-9]+|@[A-Za-z0-9_-]+/note/c-[0-9]+)/?$')
  ) then p_url end;
$$;

create function public.buffer_reconciliation_delay(p_status text,p_misses integer) returns interval
language sql immutable strict set search_path = '' as $$
  select make_interval(mins => greatest(
    case when p_status in ('draft','needs_approval') then 1440 when p_status = 'scheduled' then 60 else 15 end,
    case when p_misses < 1 then 0 else least(1440, 15 * (1 << least(p_misses - 1,7))) end
  ));
$$;

create function public.finish_buffer_destination(p_event_id uuid,p_channel_id text,p_lease_token uuid,
  p_outcome text,p_provider_post_id text,p_provider_status text,p_external_url text) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  if p_outcome is null or p_outcome not in ('accepted','rejected','uncertain')
    or (p_outcome = 'accepted' and (public.buffer_valid_id(p_provider_post_id) is not true
      or p_provider_status is null or p_provider_status not in ('draft','needs_approval','scheduled','sending','sent','error')))
    or (p_outcome <> 'accepted' and (p_provider_post_id is not null or p_provider_status is not null or p_external_url is not null))
  then raise exception using errcode = '22023', message = 'INVALID_BUFFER_RECEIPT'; end if;
  -- Arm token authorizes only a receipt: it survives invalidation and reaping.
  update public.buffer_destinations d set
    status = case when p_outcome = 'rejected' then 'error' when p_outcome = 'uncertain' then 'uncertain'
      when p_provider_status = 'needs_approval' then 'awaiting_approval' else p_provider_status end,
    provider_post_id = p_provider_post_id, provider_status = p_provider_status,
    external_url = public.buffer_safe_external_url(d.service,p_external_url),
    checked_at = clock_timestamp(),error_code = case when p_outcome = 'rejected' then 'PROVIDER_REJECTED'
      when p_outcome = 'uncertain' then 'PROVIDER_UNCERTAIN' when p_provider_status = 'error' then 'PROVIDER_POST_ERROR' end,
    lease_token = null,lease_started_at = null,lease_until = null,
    reconcile_at = case when p_provider_status in ('draft','needs_approval','scheduled','sending')
      then clock_timestamp() + public.buffer_reconciliation_delay(p_provider_status,0) end
    where d.event_id = p_event_id and d.channel_id = p_channel_id and d.arm_token = p_lease_token
      and d.provider_post_id is null
      and (d.status = 'armed' or (d.status = 'uncertain' and p_outcome in ('accepted','rejected')));
  return found;
end;
$$;

create function public.buffer_can_reconcile(d public.buffer_destinations) returns boolean
language sql stable set search_path = '' as $$
  -- Copy/time matches cannot prove identity: an identical manual post could
  -- exist. Only the arm receipt may bind a provider ID.
  select d.provider_post_id is not null
    and exists (select 1 from public.buffer_settings s join public.buffer_channels c on c.owner_id = s.owner_id
    where s.owner_id = d.owner_id and s.enabled and s.account_id = d.account_id
      and s.organization_id = d.organization_id and c.channel_id = d.channel_id and c.service = d.service
      and (s.rate_limited_until is null or s.rate_limited_until <= now()))
    and d.reconcile_at <= now() and (d.lease_until is null or d.lease_until <= now())
    and d.status in ('draft','awaiting_approval','scheduled','sending');
$$;

create function public.claim_buffer_reconciliation() returns jsonb
language sql security definer set search_path = '' as $$
  with picked as (
    select event_id,channel_id from public.buffer_destinations d
    where d.reconcile_at is not null and public.buffer_can_reconcile(d)
    order by reconcile_at,event_id,channel_id limit 1 for update skip locked
  )
  update public.buffer_destinations d set lease_token = gen_random_uuid(),lease_started_at = clock_timestamp(),
    lease_until = clock_timestamp() + interval '60 seconds',reconcile_attempts = least(96,reconcile_attempts + 1),
    reconcile_at = clock_timestamp() + public.buffer_reconciliation_delay(d.provider_status,least(96,reconcile_attempts + 1))
    from picked p where d.event_id = p.event_id and d.channel_id = p.channel_id
    returning public.buffer_worker_destination_json(d);
$$;

create function public.reconcile_buffer_destination(p_event_id uuid,p_channel_id text,p_lease_token uuid,
  p_provider_post_id text,p_provider_status text,p_external_url text) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  if (p_provider_status is null and (p_provider_post_id is not null or p_external_url is not null))
    or (p_provider_status is not null and (public.buffer_valid_id(p_provider_post_id) is not true
      or p_provider_status not in ('draft','needs_approval','scheduled','sending','sent','error')))
  then raise exception using errcode = '22023', message = 'INVALID_BUFFER_RECONCILIATION'; end if;
  update public.buffer_destinations d set
    status = case when p_provider_status = 'needs_approval' then 'awaiting_approval' else coalesce(p_provider_status,d.status) end,
    provider_status = coalesce(p_provider_status,d.provider_status),
    external_url = coalesce(public.buffer_safe_external_url(d.service,p_external_url),d.external_url),
    checked_at = case when p_provider_status is null then d.checked_at else clock_timestamp() end,
    error_code = case when p_provider_status is null then d.error_code
      when p_provider_status = 'error' then 'PROVIDER_POST_ERROR' end,
    lease_token = null,lease_started_at = null,lease_until = null,
    reconcile_attempts = case when p_provider_status is null then d.reconcile_attempts else 0 end,
    reconcile_at = case when p_provider_status is null then d.reconcile_at
      when p_provider_status in ('sent','error') then null
      else clock_timestamp() + public.buffer_reconciliation_delay(p_provider_status,0) end
    where d.event_id = p_event_id and d.channel_id = p_channel_id and d.lease_token = p_lease_token
      and d.lease_until > clock_timestamp() and d.armed_at is not null
      and d.provider_post_id is not null and d.status in ('draft','awaiting_approval','scheduled','sending')
      and (p_provider_status is null or d.provider_post_id = p_provider_post_id)
      and not (d.status = 'sending' and coalesce(p_provider_status,'sending') in ('draft','needs_approval','scheduled'));
  return found;
end;
$$;

create function public.recover_buffer_work() returns integer
language plpgsql security definer set search_path = '' as $$
declare v_jobs integer; v_destinations integer;
begin
  with picked as (
    select j.id from public.jobs j where j.kind = 'distribution_preview' and j.status in ('queued','running')
      and ((j.status = 'running' and j.lease_until <= now() and j.attempts >= 3)
        or not exists (select 1 from public.buffer_destinations d where d.event_id = j.publication_event_id and public.buffer_eligible(d)))
    order by j.created_at,j.id limit 50 for update skip locked
  ), reaped as (
    update public.jobs j set status = case when exists (
      select 1 from public.buffer_destinations d where d.event_id = j.publication_event_id and public.buffer_eligible(d))
      then 'failed' else 'cancelled' end,
      error_code = case when j.attempts >= 3 then 'ATTEMPTS_EXHAUSTED' else 'STALE_INTENT' end,
      lease_token = null,lease_until = null,updated_at = clock_timestamp()
    from picked p where j.id = p.id returning j.id
  ), metered as (
    update public.ai_usage_reservations u set state = 'uncertain'
      from reaped r where u.job_id = r.id and u.state = 'reserved' returning u.id
  ) select count(*)::int into v_jobs from reaped;
  with picked as (
    select d.event_id,d.channel_id from public.buffer_destinations d
    where (d.status = 'armed' and d.lease_until <= now())
      or (d.armed_at is null and d.status in ('pending','generating','awaiting_approval','ready')
        and (not public.buffer_eligible(d) or (d.status = 'ready' and d.attempts >= 3 and d.lease_until <= now())
          or (d.status = 'generating' and exists (select 1 from public.jobs j
            where j.publication_event_id = d.event_id and j.status = 'failed'))))
    order by d.available_at,d.event_id,d.channel_id limit 50 for update skip locked
  )
  update public.buffer_destinations d set
    status = case when d.status = 'armed' then 'uncertain' when not public.buffer_eligible(d) then 'skipped' else 'error' end,
    error_code = case when d.status = 'armed' then 'PROVIDER_UNCERTAIN'
      when not public.buffer_eligible(d) then 'STALE_INTENT' else 'ATTEMPTS_EXHAUSTED' end,
    reconcile_at = null,
    lease_token = null,lease_started_at = null,lease_until = null
    from picked p where d.event_id = p.event_id and d.channel_id = p.channel_id;
  get diagnostics v_destinations = row_count;
  return v_jobs + v_destinations;
end;
$$;

create function public.next_buffer_health_check() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('ownerId',s.owner_id,'generation',s.generation,'accountId',s.account_id,
    'organizationId',s.organization_id,'mode',s.mode,'enabled',s.enabled)
  from public.buffer_settings s where s.enabled and (s.rate_limited_until is null or s.rate_limited_until <= now())
    and (s.checked_at is null or s.checked_at <= now() -
    case when s.provider_health in ('unknown','rate_limited','unavailable') then interval '1 hour' else interval '24 hours' end)
  order by s.checked_at nulls first,s.owner_id limit 1;
$$;

create function public.buffer_work_due() returns boolean
language sql stable security definer set search_path = '' as $$
  select public.next_buffer_health_check() is not null
    or exists (select 1 from public.jobs j where j.kind = 'distribution_preview'
      and ((j.status = 'queued' and j.available_at <= now()) or (j.status = 'running' and j.lease_until <= now())))
    or exists (select 1 from public.buffer_destinations d where
      (d.status = 'armed' and d.lease_until <= now())
      or (d.status = 'ready' and d.available_at <= now() and (d.lease_until is null or d.lease_until <= now())
        and not exists (select 1 from public.buffer_settings s where s.owner_id = d.owner_id and s.rate_limited_until > now()))
      or (d.armed_at is null and d.status in ('pending','generating','awaiting_approval','ready') and not public.buffer_eligible(d))
      or (d.reconcile_at is not null and public.buffer_can_reconcile(d)));
$$;

revoke all on function public.guard_buffer_destination(),public.buffer_valid_id(text),public.buffer_lock_event(uuid,uuid),
  public.buffer_eligible(public.buffer_destinations),public.buffer_destination_json(public.buffer_destinations),
  public.buffer_settings_json(uuid),public.snapshot_buffer_distribution(uuid,uuid,uuid,boolean),
  public.buffer_preview_hash(public.buffer_destinations,text),public.buffer_worker_destination_json(public.buffer_destinations),
  public.buffer_safe_external_url(text,text),public.buffer_can_reconcile(public.buffer_destinations),
  public.buffer_preview_retryable(public.jobs,uuid),public.buffer_reconciliation_delay(text,integer)
from public,anon,authenticated,service_role;
revoke all on function public.owner_buffer_settings(),public.owner_set_buffer_settings(integer,boolean,text,text[],date),
  public.owner_article_distribution(uuid),public.owner_approve_buffer_preview(uuid,text,text),public.owner_retry_buffer_preview(uuid)
from public,anon,authenticated,service_role;
grant execute on function public.owner_buffer_settings(),public.owner_set_buffer_settings(integer,boolean,text,text[],date),
  public.owner_article_distribution(uuid),public.owner_approve_buffer_preview(uuid,text,text),public.owner_retry_buffer_preview(uuid) to authenticated;
revoke all on function public.store_buffer_health(uuid,integer,text,text,text,timestamptz,jsonb),
  public.buffer_preview_is_current(uuid,uuid),public.claim_buffer_preview(),
  public.finish_buffer_preview(uuid,uuid,jsonb,text,boolean),public.claim_buffer_destination(),
  public.defer_buffer_destination(uuid,text,uuid,text,integer),public.arm_buffer_destination(uuid,text,uuid,text,integer,text),
  public.finish_buffer_destination(uuid,text,uuid,text,text,text,text),public.claim_buffer_reconciliation(),
  public.reconcile_buffer_destination(uuid,text,uuid,text,text,text),public.recover_buffer_work(),
  public.next_buffer_health_check(),public.buffer_work_due()
from public,anon,authenticated,service_role;
grant execute on function public.store_buffer_health(uuid,integer,text,text,text,timestamptz,jsonb),
  public.buffer_preview_is_current(uuid,uuid),public.claim_buffer_preview(),
  public.finish_buffer_preview(uuid,uuid,jsonb,text,boolean),public.claim_buffer_destination(),
  public.defer_buffer_destination(uuid,text,uuid,text,integer),public.arm_buffer_destination(uuid,text,uuid,text,integer,text),
  public.finish_buffer_destination(uuid,text,uuid,text,text,text,text),public.claim_buffer_reconciliation(),
  public.reconcile_buffer_destination(uuid,text,uuid,text,text,text),public.recover_buffer_work(),
  public.next_buffer_health_check(),public.buffer_work_due() to service_role;
commit;
