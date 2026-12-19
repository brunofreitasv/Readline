alter table public.buffer_destinations
  add column due_at timestamptz,
  add column sent_at timestamptz,
  add constraint buffer_receipt_times_require_post
    check (provider_post_id is not null or (due_at is null and sent_at is null));

create function public.buffer_receipt_consultable(d public.buffer_destinations) returns boolean
language sql stable set search_path = '' as $$
  select d.provider_post_id is not null and d.status in ('draft','awaiting_approval','scheduled')
    and exists (
      select 1 from public.buffer_settings s join public.buffer_channels c on c.owner_id = s.owner_id
      where s.owner_id = d.owner_id and s.enabled and s.account_id = d.account_id
        and s.organization_id = d.organization_id and s.provider_health in ('healthy','rate_limited')
        and c.channel_id = d.channel_id and c.service = d.service and c.can_read and c.health <> 'disconnected'
    );
$$;

create or replace function public.buffer_destination_json(d public.buffer_destinations) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('eventId',d.event_id,'accountId',d.account_id,'organizationId',d.organization_id,
    'channelId',d.channel_id,'service',d.service,'channelName',d.channel_name,'generation',d.generation,
    'mode',d.mode,'requiresApproval',d.requires_approval,'status',
      case when d.armed_at is null and d.status <> 'error' and not public.buffer_eligible(d) then 'skipped'
        when d.status = 'armed' and d.lease_until <= clock_timestamp() then 'uncertain' else d.status end,
    'previewText',d.preview_text,'previewHash',d.preview_hash,'approvedAt',d.approved_at,'armedAt',d.armed_at,
    'providerStatus',d.provider_status,'externalUrl',d.external_url,'checkedAt',d.checked_at,'dueAt',d.due_at,'sentAt',d.sent_at,
    'canConsult',public.buffer_receipt_consultable(d),'errorCode',d.error_code);
$$;

create function public.finish_buffer_destination(p_event_id uuid,p_channel_id text,p_lease_token uuid,
  p_outcome text,p_provider_post_id text,p_provider_status text,p_external_url text,p_due_at timestamptz,p_sent_at timestamptz) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  if p_outcome is null or p_outcome not in ('accepted','rejected','uncertain')
    or (p_outcome = 'accepted' and (public.buffer_valid_id(p_provider_post_id) is not true
      or p_provider_status is null or p_provider_status not in ('draft','needs_approval','scheduled','sending','sent','error')))
    or (p_outcome <> 'accepted' and (p_provider_post_id is not null or p_provider_status is not null or p_external_url is not null or p_due_at is not null or p_sent_at is not null))
  then raise exception using errcode = '22023', message = 'INVALID_BUFFER_RECEIPT'; end if;
  -- Arm token authorizes only a receipt: it survives invalidation and reaping.
  update public.buffer_destinations d set
    status = case when p_outcome = 'rejected' then 'error' when p_outcome = 'uncertain' then 'uncertain'
      when p_provider_status = 'needs_approval' then 'awaiting_approval' else p_provider_status end,
    provider_post_id = p_provider_post_id, provider_status = p_provider_status,
    external_url = public.buffer_safe_external_url(d.service,p_external_url),
    due_at = p_due_at,sent_at = p_sent_at,
    checked_at = case when p_outcome = 'accepted' then clock_timestamp() end,
    error_code = case when p_outcome = 'rejected' then 'PROVIDER_REJECTED'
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

create function public.reconcile_buffer_destination(p_event_id uuid,p_channel_id text,p_lease_token uuid,
  p_provider_post_id text,p_provider_status text,p_external_url text,p_due_at timestamptz,p_sent_at timestamptz) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  if (p_provider_status is null and (p_provider_post_id is not null or p_external_url is not null or p_due_at is not null or p_sent_at is not null))
    or (p_provider_status is not null and (public.buffer_valid_id(p_provider_post_id) is not true
      or p_provider_status not in ('draft','needs_approval','scheduled','sending','sent','error')))
  then raise exception using errcode = '22023', message = 'INVALID_BUFFER_RECONCILIATION'; end if;
  update public.buffer_destinations d set
    status = case when p_provider_status = 'needs_approval' then 'awaiting_approval' else coalesce(p_provider_status,d.status) end,
    provider_status = coalesce(p_provider_status,d.provider_status),
    external_url = coalesce(public.buffer_safe_external_url(d.service,p_external_url),d.external_url),
    due_at = case when p_provider_status is null then d.due_at else p_due_at end,
    sent_at = case when p_provider_status is null then d.sent_at else p_sent_at end,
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

-- Preserve the worker contract for callers deployed before the timestamp migration.
create or replace function public.finish_buffer_destination(p_event_id uuid,p_channel_id text,p_lease_token uuid,
  p_outcome text,p_provider_post_id text,p_provider_status text,p_external_url text) returns boolean
language sql security definer set search_path = '' as $$
  select public.finish_buffer_destination(p_event_id,p_channel_id,p_lease_token,p_outcome,
    p_provider_post_id,p_provider_status,p_external_url,null,null);
$$;

create or replace function public.reconcile_buffer_destination(p_event_id uuid,p_channel_id text,p_lease_token uuid,
  p_provider_post_id text,p_provider_status text,p_external_url text) returns boolean
language sql security definer set search_path = '' as $$
  select coalesce((
    select public.reconcile_buffer_destination(p_event_id,p_channel_id,p_lease_token,
      p_provider_post_id,p_provider_status,p_external_url,
      case when p_provider_status is not null then d.due_at end,
      case when p_provider_status is not null then d.sent_at end)
    from public.buffer_destinations d where d.event_id = p_event_id and d.channel_id = p_channel_id
  ),false);
$$;

-- Both callers hold the destination row lock and share its reconciliation lease and backoff.
create function public.buffer_reserve_reconciliation(p_event_id uuid,p_channel_id text) returns jsonb
language sql set search_path = '' as $$
  update public.buffer_destinations d set
    lease_token = gen_random_uuid(),lease_started_at = clock_timestamp(),
    lease_until = clock_timestamp() + interval '60 seconds',
    reconcile_attempts = least(96,reconcile_attempts + 1),
    reconcile_at = clock_timestamp() + public.buffer_reconciliation_delay(d.provider_status,least(96,reconcile_attempts + 1))
  where d.event_id = p_event_id and d.channel_id = p_channel_id
  returning public.buffer_worker_destination_json(d);
$$;

create or replace function public.claim_buffer_reconciliation() returns jsonb
language sql security definer set search_path = '' as $$
  select public.buffer_reserve_reconciliation(picked.event_id,picked.channel_id)
  from (
    select d.event_id,d.channel_id from public.buffer_destinations d
    where d.reconcile_at is not null and public.buffer_can_reconcile(d)
    order by d.reconcile_at,d.event_id,d.channel_id limit 1 for update skip locked
  ) picked;
$$;

create function public.claim_buffer_consultation(p_owner_id uuid,p_event_id uuid,p_channel_id text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  d public.buffer_destinations;
  settings public.buffer_settings;
  v_now timestamptz;
begin
  -- Serialize with connection changes before reserving the exact owner destination.
  select * into settings from public.buffer_settings s where s.owner_id = p_owner_id for share;
  if not found or not settings.enabled then return jsonb_build_object('result','unavailable'); end if;

  select b.* into d from public.buffer_destinations b
  where b.event_id = p_event_id and b.channel_id = p_channel_id and b.owner_id = p_owner_id
    and exists (
      select 1 from public.publication_outbox e join public.articles a on a.id = e.article_id
      where e.event_id = b.event_id and a.owner_id = p_owner_id and a.deleted_at is null
    )
  for update;
  if not found or not public.buffer_receipt_consultable(d) then
    return jsonb_build_object('result','unavailable');
  end if;

  v_now := clock_timestamp();
  -- A successful scheduled background check has its own cadence. Operators
  -- may request an earlier read, subject to the success cooldown and failure backoff.
  if settings.rate_limited_until > v_now or d.lease_until > v_now
    or d.checked_at > v_now - interval '1 minute'
    or (d.reconcile_attempts > 0 and d.reconcile_at > v_now)
  then return jsonb_build_object('result','limited'); end if;

  return jsonb_build_object('result','claimed','destination',public.buffer_reserve_reconciliation(d.event_id,d.channel_id));
end;
$$;

revoke all on function public.buffer_receipt_consultable(public.buffer_destinations),
  public.buffer_reserve_reconciliation(uuid,text) from public, anon, authenticated, service_role;
revoke all on function public.finish_buffer_destination(uuid,text,uuid,text,text,text,text,timestamptz,timestamptz),
  public.reconcile_buffer_destination(uuid,text,uuid,text,text,text,timestamptz,timestamptz),
  public.claim_buffer_consultation(uuid,uuid,text) from public, anon, authenticated;
grant execute on function public.finish_buffer_destination(uuid,text,uuid,text,text,text,text,timestamptz,timestamptz),
  public.reconcile_buffer_destination(uuid,text,uuid,text,text,text,timestamptz,timestamptz),
  public.claim_buffer_consultation(uuid,uuid,text) to service_role;
