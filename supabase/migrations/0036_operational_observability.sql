alter table public.buffer_destinations
  add column destination_id uuid not null unique default gen_random_uuid();

create or replace function public.buffer_worker_destination_json(d public.buffer_destinations) returns jsonb
language sql stable set search_path = '' as $$
  select public.buffer_destination_json(d) || jsonb_build_object('ownerId',d.owner_id,
    'destinationId',d.destination_id,'leaseToken',d.lease_token,'leaseStartedAt',d.lease_started_at,'leaseUntil',d.lease_until,
    'providerPostId',d.provider_post_id,'attempts',d.attempts,'reconcileAttempts',d.reconcile_attempts,
    'settingsGeneration',(select generation from public.buffer_settings s where s.owner_id = d.owner_id));
$$;

create function public.arm_buffer_destination_v2(p_event_id uuid,p_channel_id text,p_lease_token uuid,
  p_preview_hash text,p_generation integer,p_mode text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  d public.buffer_destinations;
  v_now timestamptz;
  v_code text;
begin
  if public.buffer_lock_event(p_event_id) is null then
    return jsonb_build_object('allowed',false,'code','STALE_INTENT');
  end if;
  select * into d from public.buffer_destinations b
    where b.event_id=p_event_id and b.channel_id=p_channel_id for update;
  v_now := clock_timestamp();
  if not found then v_code := 'CHANNEL_INVALID';
  elsif d.armed_at is not null or d.lease_token is null or d.lease_token is distinct from p_lease_token
    or d.lease_until <= v_now then v_code := 'LEASE_LOST';
  elsif d.preview_hash is null or d.preview_hash is distinct from p_preview_hash then v_code := 'PREVIEW_CHANGED';
  elsif d.generation is distinct from p_generation or d.mode is distinct from p_mode
    or not public.buffer_eligible(d) then v_code := 'STALE_INTENT';
  elsif d.requires_approval and d.approved_at is null then v_code := 'APPROVAL_REQUIRED';
  elsif d.status <> 'ready' then v_code := 'LEASE_LOST';
  elsif not exists (
    select 1 from public.buffer_settings s join public.buffer_channels c on c.owner_id=s.owner_id
    where s.owner_id=d.owner_id and c.channel_id=d.channel_id and s.provider_health='healthy'
      and (s.rate_limited_until is null or s.rate_limited_until <= v_now)
      and c.health='healthy' and c.can_publish
  ) then v_code := 'PROVIDER_BLOCKED';
  elsif not exists (
    select 1 from public.buffer_settings s join public.buffer_channels c on c.owner_id=s.owner_id
    where s.owner_id=d.owner_id and c.channel_id=d.channel_id
      and s.checked_at >= d.lease_started_at and c.checked_at >= d.lease_started_at
      and s.checked_at >= v_now - interval '60 seconds'
  ) then v_code := 'HEALTH_STALE';
  end if;
  if v_code is not null then
    return jsonb_build_object('allowed',false,'code',v_code);
  end if;
  update public.buffer_destinations b set status='armed',armed_at=v_now,arm_token=b.lease_token,
    error_code=null,lease_until=v_now + interval '90 seconds'
    where b.event_id=p_event_id and b.channel_id=p_channel_id and b.status='ready' and b.armed_at is null
      and b.lease_token=p_lease_token and b.lease_until > clock_timestamp()
      and b.preview_hash=p_preview_hash and b.generation=p_generation and b.mode=p_mode
      and (not b.requires_approval or b.approved_at is not null) and public.buffer_eligible(b)
      and exists (
        select 1 from public.buffer_settings s join public.buffer_channels c on c.owner_id=s.owner_id
        where s.owner_id=b.owner_id and c.channel_id=b.channel_id and s.provider_health='healthy'
          and (s.rate_limited_until is null or s.rate_limited_until <= clock_timestamp())
          and c.health='healthy' and c.can_publish and s.checked_at >= b.lease_started_at
          and c.checked_at >= b.lease_started_at and s.checked_at >= clock_timestamp() - interval '60 seconds'
      )
    returning * into d;
  if not found then return jsonb_build_object('allowed',false,'code','STALE_INTENT'); end if;
  return jsonb_build_object('allowed',true,'destination',public.buffer_worker_destination_json(d));
end;
$$;
revoke all on function public.arm_buffer_destination_v2(uuid,text,uuid,text,integer,text) from public, anon, authenticated, service_role;
grant execute on function public.arm_buffer_destination_v2(uuid,text,uuid,text,integer,text) to service_role;

create or replace function public.arm_buffer_destination(p_event_id uuid,p_channel_id text,p_lease_token uuid,
  p_preview_hash text,p_generation integer,p_mode text) returns jsonb
language sql security definer set search_path = '' as $$
  select public.arm_buffer_destination_v2(p_event_id,p_channel_id,p_lease_token,p_preview_hash,p_generation,p_mode)->'destination';
$$;

create table public.operational_diagnostics (
  diagnostic_id uuid primary key,
  run_id uuid not null,
  owner_id uuid not null references public.owners(user_id) on delete cascade,
  article_id uuid not null references public.articles(id) on delete cascade,
  revision_id uuid not null,
  job_id uuid,
  event_id uuid,
  destination_id uuid,
  workflow text not null check (workflow in ('review','publication','distribution','worker')),
  stage text not null,
  outcome text not null check (outcome in ('ok','failed','retry','blocked')),
  code text not null,
  duration_ms integer check (duration_ms between 0 and 86400000),
  attempt integer check (attempt between 1 and 1000),
  next_retry_at timestamptz,
  http_status integer check (http_status between 100 and 599),
  created_at timestamptz not null default clock_timestamp()
);
alter table public.operational_diagnostics enable row level security;
revoke all on public.operational_diagnostics from public,anon,authenticated,service_role;
create index operational_diagnostics_owner_time on public.operational_diagnostics(owner_id,created_at desc,diagnostic_id desc);
create index operational_diagnostics_article_time on public.operational_diagnostics(article_id,created_at desc,diagnostic_id desc);
create index operational_diagnostics_event_time on public.operational_diagnostics(event_id,created_at desc,diagnostic_id desc) where event_id is not null;
create index operational_diagnostics_retention on public.operational_diagnostics(created_at);

create function public.record_operational_diagnostic(p_event jsonb) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  v_job uuid;
  v_event uuid;
  v_revision uuid;
  v_destination uuid;
  v_article uuid;
  v_owner uuid;
  v_subject_revision uuid;
  v_subject_event uuid;
  v_retry_at timestamptz;
begin
  if jsonb_typeof(p_event) is distinct from 'object' or p_event - array['diagnosticId','runId','workflow','stage','outcome','code',
    'durationMs','attempt','nextRetryAt','httpStatus','jobId','revisionId','eventId','destinationId'] <> '{}'::jsonb
    or not (p_event ?& array['diagnosticId','runId','workflow','stage','outcome','code'])
    or not coalesce((p_event->>'stage') in ('review.load_revision', 'review.prior_claims', 'review.persist', 'review.reserve_budget', 'review.settle_budget', 'review.gemini', 'review.tavily', 'review.validate', 'publication.validate', 'publication.release', 'publication.enqueue', 'distribution.preview', 'distribution.health', 'distribution.pre_arm', 'distribution.buffer', 'distribution.reconcile'),false)
    or not coalesce((p_event->>'code') in ('OK', 'WORKER_PROCESSED', 'REVIEW_QUEUE_FAILED', 'OUTBOX_QUEUE_FAILED', 'WORKER_QUEUES_FAILED', 'STALE_INTENT', 'CHANNEL_INVALID', 'LEASE_LOST', 'PREVIEW_CHANGED', 'APPROVAL_REQUIRED', 'HEALTH_STALE', 'PROVIDER_BLOCKED', 'ATTEMPTS_EXHAUSTED', 'TELEMETRY_WRITE_FAILED', 'REVISION_READ_FAILED', 'NOT_FOUND', 'CONTINUITY_READ_FAILED', 'STALE_REVISION', 'STALE_LEASE', 'WORKER_STEP_FAILED', 'BUDGET_EXCEEDED', 'BUDGET_RESERVE_FAILED', 'BUDGET_SETTLE_FAILED', 'AI_DISABLED', 'INVALID_REVIEW_OPTIONS', 'REVIEW_SEARCH_DISABLED', 'INPUT_TOO_LARGE', 'INVALID_REVIEW_CHECKPOINT', 'AI_REVIEW_OUTPUT_INVALID', 'PROVIDER_RATE_LIMITED', 'PROVIDER_TIMEOUT', 'PROVIDER_UNAVAILABLE', 'PROVIDER_REJECTED', 'SEARCH_FAILED', 'PREVIEW_FAILED', 'AI_UNAVAILABLE', 'INVALID_PREVIEW', 'BUFFER_REJECTED', 'BUFFER_UNKNOWN_EFFECT', 'BUFFER_DRAFT_ACCEPTED', 'BUFFER_PUBLISHED', 'BUFFER_SCHEDULED', 'BUFFER_ACCEPTED', 'BUFFER_WORKER_FAILED', 'PROVIDER_POST_ERROR', 'BUFFER_POLL_RETRY', 'PUBLICATION_FAILED', 'REVIEW_STALE', 'UNAUTHORIZED', 'PREVIEW_READY', 'PUBLICATION_STALE', 'STALE', 'FINDINGS_UNACKNOWLEDGED', 'REVIEW_ACTIVE', 'ORIGINAL_ONLY', 'PUBLICATION_SOURCE_CONFLICT', 'INVALID_LOCALE'),false)
    or split_part(p_event->>'stage','.',1) is distinct from p_event->>'workflow'
  then raise exception using errcode='22023',message='INVALID_DIAGNOSTIC'; end if;
  v_job := (p_event->>'jobId')::uuid;
  v_event := (p_event->>'eventId')::uuid;
  v_revision := (p_event->>'revisionId')::uuid;
  v_destination := (p_event->>'destinationId')::uuid;
  if v_job is not null then
    select j.revision_id,j.publication_event_id into v_subject_revision,v_subject_event from public.jobs j where j.id=v_job;
    if not found or (v_revision is not null and v_revision <> v_subject_revision)
      or (v_event is not null and v_event is distinct from v_subject_event)
    then return false; end if;
    v_revision := v_subject_revision;
    v_event := v_subject_event;
  end if;
  if v_event is not null then
    select e.revision_id into v_subject_revision from public.publication_outbox e where e.event_id=v_event;
    if not found or (v_revision is not null and v_revision <> v_subject_revision) then return false; end if;
    v_revision := v_subject_revision;
  end if;
  if v_destination is not null and not exists (
    select 1 from public.buffer_destinations b where b.destination_id=v_destination and b.event_id=v_event
  ) then return false; end if;
  select a.id,a.owner_id into v_article,v_owner from public.article_revisions r
    join public.articles a on a.id=r.article_id where r.id=v_revision;
  if not found then return false; end if;
  if p_event->>'outcome' = 'retry' and v_job is not null then
    select j.available_at into v_retry_at from public.jobs j
      where j.id=v_job and j.status='queued' and j.attempts=(p_event->>'attempt')::integer;
  elsif p_event->>'outcome' in ('blocked','retry')
      and p_event->>'stage' in ('distribution.pre_arm','distribution.health') and v_destination is not null then
    select greatest(b.available_at,b.lease_until,s.rate_limited_until) into v_retry_at
      from public.buffer_destinations b join public.buffer_settings s on s.owner_id=b.owner_id
      where b.destination_id=v_destination and b.status='ready' and b.armed_at is null and public.buffer_eligible(b)
        and b.attempts=(p_event->>'attempt')::integer and b.attempts < 3
        and greatest(b.available_at,b.lease_until,s.rate_limited_until) > clock_timestamp();
  elsif p_event->>'outcome'='retry' and p_event->>'stage'='distribution.reconcile'
      and v_destination is not null then
    select greatest(b.reconcile_at,b.lease_until) into v_retry_at from public.buffer_destinations b
      where b.destination_id=v_destination and b.reconcile_at > clock_timestamp()
        and b.reconcile_attempts=(p_event->>'attempt')::integer
        and b.provider_post_id is not null;
  end if;
  insert into public.operational_diagnostics(diagnostic_id,run_id,owner_id,article_id,revision_id,job_id,event_id,destination_id,
    workflow,stage,outcome,code,duration_ms,attempt,next_retry_at,http_status)
  values ((p_event->>'diagnosticId')::uuid,(p_event->>'runId')::uuid,v_owner,v_article,v_revision,v_job,v_event,v_destination,
    p_event->>'workflow',p_event->>'stage',p_event->>'outcome',p_event->>'code',(p_event->>'durationMs')::integer,
    (p_event->>'attempt')::integer,v_retry_at,(p_event->>'httpStatus')::integer)
  on conflict (diagnostic_id) do nothing;
  return true;
end;
$$;
revoke all on function public.record_operational_diagnostic(jsonb) from public,anon,authenticated,service_role;
grant execute on function public.record_operational_diagnostic(jsonb) to service_role;

create function public.owner_operational_diagnostics(p_article_id uuid default null,p_event_id uuid default null,
  p_before_at timestamptz default null,p_before_id uuid default null,p_limit integer default 20,
  p_workflow text default null,p_channel_id text default null) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
    'diagnosticId',o.diagnostic_id,'runId',o.run_id,'articleId',o.article_id,'revisionId',o.revision_id,
    'jobId',o.job_id,'eventId',o.event_id,'destinationId',o.destination_id,'channelId',o.channel_id,
    'workflow',o.workflow,'stage',o.stage,'outcome',o.outcome,'code',o.code,'durationMs',o.duration_ms,
    'attempt',o.attempt,'nextRetryAt',o.next_retry_at,'httpStatus',o.http_status,'createdAt',o.created_at
  )) order by o.created_at desc,o.diagnostic_id desc),'[]'::jsonb) from (
    select d.*,b.channel_id from public.operational_diagnostics d
    left join public.buffer_destinations b on b.destination_id=d.destination_id and b.event_id=d.event_id
    where d.owner_id=(select auth.uid()) and d.created_at >= now() - interval '30 days'
      and (p_article_id is null or d.article_id=p_article_id)
      and (p_event_id is null or d.event_id=p_event_id)
      and (p_channel_id is null or b.channel_id=p_channel_id)
      and (p_workflow is null or d.workflow=p_workflow or (p_workflow='editorial' and d.workflow in ('review','publication')))
      and ((p_before_at is null and p_before_id is null) or (d.created_at,d.diagnostic_id) < (p_before_at,p_before_id))
    order by d.created_at desc,d.diagnostic_id desc limit greatest(1,least(coalesce(p_limit,20),21))
  ) o;
$$;
revoke all on function public.owner_operational_diagnostics(uuid,uuid,timestamptz,uuid,integer,text,text)
  from public,anon,authenticated,service_role;
grant execute on function public.owner_operational_diagnostics(uuid,uuid,timestamptz,uuid,integer,text,text) to authenticated;

create function public.prune_operational_diagnostics() returns integer
language sql security definer set search_path = '' as $$
  with picked as (
    select diagnostic_id from public.operational_diagnostics where created_at < now() - interval '30 days'
    order by created_at limit 200 for update skip locked
  ), removed as (
    delete from public.operational_diagnostics using picked where operational_diagnostics.diagnostic_id=picked.diagnostic_id returning 1
  )
  select count(*)::integer from removed;
$$;
revoke all on function public.prune_operational_diagnostics() from public,anon,authenticated,service_role;
grant execute on function public.prune_operational_diagnostics() to service_role;
