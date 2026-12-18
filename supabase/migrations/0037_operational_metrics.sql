-- Read-only aggregates over owner diagnostics and the existing usage meter.
create function public.owner_operational_metrics(p_window text default '24h')
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_owner uuid := auth.uid();
  v_now timestamptz := now();
  v_since timestamptz;
begin
  if v_owner is null or not exists (select 1 from public.owners where user_id = v_owner) then
    raise exception using errcode = '42501', message = 'UNAUTHORIZED';
  end if;
  v_since := case p_window
    when '24h' then v_now - interval '24 hours'
    when '7d' then v_now - interval '168 hours'
    when '30d' then v_now - interval '720 hours'
  end;
  if v_since is null then
    raise exception using errcode = '22023', message = 'INVALID_WINDOW';
  end if;

  return (
    with diagnostic_window as (
      select d.* from public.operational_diagnostics d
      where d.owner_id = v_owner and d.created_at >= v_since and d.created_at <= v_now
    ),
    attempts as (
      -- Multiple observations of the same stage run/attempt do not inflate the stage counters.
      select distinct on (d.run_id,d.stage,d.job_id,d.revision_id,d.event_id,d.destination_id,d.attempt) d.*
      from diagnostic_window d
      order by d.run_id,d.stage,d.job_id,d.revision_id,d.event_id,d.destination_id,d.attempt,
        d.created_at desc,d.diagnostic_id desc
    ),
    stage_metrics as (
      select stage,
        count(*) filter (where outcome = 'failed' and code <> 'BUFFER_UNKNOWN_EFFECT') as failures,
        count(*) filter (where code = 'BUFFER_UNKNOWN_EFFECT') as uncertain,
        count(*) filter (where outcome = 'retry') as retries,
        count(*) filter (where outcome = 'blocked') as blocked,
        round(count(*) filter (where outcome = 'failed' and code <> 'BUFFER_UNKNOWN_EFFECT')::numeric /
          nullif(count(*) filter (where outcome in ('ok','failed') and code <> 'BUFFER_UNKNOWN_EFFECT'),0), 4) as "failureRate",
        count(duration_ms) as samples,
        percentile_cont(0.5) within group (order by duration_ms) as "p50Ms",
        percentile_cont(0.95) within group (order by duration_ms) as "p95Ms"
      from attempts group by stage
    ),
    queues as (
      select case j.kind when 'distribution_preview' then 'preview' else 'editorial' end as queue,
        case j.status when 'running' then j.lease_until else j.available_at end as due
      from public.jobs j
      where j.owner_id = v_owner and j.kind in ('review','distribution_preview') and j.attempts < 3
        and (j.kind <> 'distribution_preview' or exists (
          select 1 from public.buffer_destinations d where d.event_id = j.publication_event_id and public.buffer_eligible(d)
        ))
        and ((j.status = 'queued' and j.available_at <= v_now) or (j.status = 'running' and j.lease_until <= v_now))
      union all
      select 'delivery', greatest(d.available_at,coalesce(d.lease_until,d.available_at))
      from public.buffer_destinations d
      where d.owner_id = v_owner and d.status = 'ready' and d.armed_at is null and d.available_at <= v_now
        and (d.lease_until is null or d.lease_until <= v_now) and d.attempts < 3 and public.buffer_eligible(d)
        and not exists (
          select 1 from public.buffer_settings s where s.owner_id = d.owner_id and s.rate_limited_until > v_now
        )
      union all
      select 'reconciliation', d.reconcile_at
      from public.buffer_destinations d
      where d.owner_id = v_owner and d.reconcile_at is not null and public.buffer_can_reconcile(d)
    ),
    queue_metrics as (
      select names.queue, count(q.due) as backlog,
        floor(extract(epoch from v_now - min(q.due))) as "oldestSeconds"
      from (values ('editorial'),('preview'),('delivery'),('reconciliation')) names(queue)
      left join queues q using (queue)
      group by names.queue
    )
    select jsonb_build_object(
      'stages', coalesce((select jsonb_agg(to_jsonb(s) order by s.stage) from stage_metrics s),'[]'::jsonb),
      'queues', (select jsonb_agg(to_jsonb(q) order by q.queue) from queue_metrics q),
      'delivery', (select jsonb_build_object(
        'preview', count(distinct event_id) filter (where code = 'PREVIEW_READY'),
        'draft', count(distinct (event_id,destination_id)) filter (where code = 'BUFFER_DRAFT_ACCEPTED' and destination_id is not null),
        'scheduled', count(distinct (event_id,destination_id)) filter (where code = 'BUFFER_SCHEDULED' and destination_id is not null),
        'published', count(distinct (event_id,destination_id)) filter (where code = 'BUFFER_PUBLISHED' and destination_id is not null))
        from diagnostic_window where outcome = 'ok' and event_id is not null),
      'usage', (select jsonb_build_object(
        'costMicrousd', sum(actual_microusd) filter (where state = 'settled'),
        'measured', count(actual_microusd) filter (where state = 'settled'),
        'inputTokens', sum(input_tokens),
        'outputTokens', sum(output_tokens),
        'searches', sum(search_requests))
        from public.ai_usage_reservations where owner_id = v_owner and created_at >= v_since and created_at <= v_now)
    )
  );
end;
$$;

revoke all on function public.owner_operational_metrics(text) from public, anon, authenticated, service_role;
grant execute on function public.owner_operational_metrics(text) to authenticated;
