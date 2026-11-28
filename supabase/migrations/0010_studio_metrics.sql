alter table public.site_settings
  add column github_url text not null default '' check (
    github_url = '' or github_url ~ '^https://github[.]com/[A-Za-z0-9-]+/?$'
  ),
  add column linkedin_url text not null default '' check (
    linkedin_url = '' or linkedin_url ~ '^https://(www[.])?linkedin[.]com/in/[A-Za-z0-9_%.-]+/?$'
  );

alter table public.ai_usage_reservations
  add column input_tokens bigint check (input_tokens >= 0),
  add column output_tokens bigint check (output_tokens >= 0),
  add column search_requests bigint check (search_requests >= 0);

create function public.settle_metered_ai_usage(
  p_reservation_id uuid, p_actual_microusd bigint,
  p_input_tokens bigint, p_output_tokens bigint, p_search_requests bigint
) returns void language plpgsql security definer set search_path = '' as $$
begin
  perform public.settle_ai_usage(p_reservation_id, p_actual_microusd);
  update public.ai_usage_reservations set
    input_tokens = p_input_tokens, output_tokens = p_output_tokens, search_requests = p_search_requests
  where id = p_reservation_id and state = 'settled' and actual_microusd = p_actual_microusd
    and input_tokens is null;
end;
$$;

revoke all on function public.settle_metered_ai_usage(uuid, bigint, bigint, bigint, bigint) from public, anon, authenticated;
grant execute on function public.settle_metered_ai_usage(uuid, bigint, bigint, bigint, bigint) to service_role;

create function public.get_studio_metrics()
returns jsonb language plpgsql stable security invoker set search_path = '' as $$
declare
  v_owner uuid := auth.uid();
  v_month date := date_trunc('month', now() at time zone 'UTC')::date;
begin
  if v_owner is null or not exists (select 1 from public.owners where user_id = v_owner) then
    raise exception using errcode = '42501', message = 'UNAUTHORIZED';
  end if;

  return jsonb_build_object(
    'month', to_char(v_month, 'YYYY-MM'),
    'costs', (select jsonb_build_object(
      'settled', coalesce(sum(actual_microusd) filter (where state = 'settled'), 0),
      'reserved', coalesce(sum(estimated_microusd) filter (where state = 'reserved'), 0),
      'uncertain', coalesce(sum(estimated_microusd) filter (where state = 'uncertain'), 0),
      'inputTokens', coalesce(sum(input_tokens), 0),
      'outputTokens', coalesce(sum(output_tokens), 0),
      'searchRequests', coalesce(sum(search_requests), 0),
      'meteredResponses', count(input_tokens)
    ) from public.ai_usage_reservations where owner_id = v_owner and month = v_month),
    'costByKind', (select coalesce(jsonb_agg(to_jsonb(total) order by total.kind), '[]'::jsonb) from (
      select coalesce(j.kind, 'other') as kind,
        sum(coalesce(u.actual_microusd, u.estimated_microusd)) as microusd
      from public.ai_usage_reservations u left join public.jobs j on j.id = u.job_id
      where u.owner_id = v_owner and u.month = v_month group by 1
    ) total),
    'editorial', (select jsonb_build_object(
      'articles', count(distinct a.id),
      'drafts', count(h.revision_id) filter (where p.revision_id is distinct from h.revision_id),
      'publishedPt', count(p.id) filter (where p.locale = 'pt'),
      'publishedEn', count(p.id) filter (where p.locale = 'en')
    ) from public.articles a
      left join public.article_heads h on h.article_id = a.id
      left join public.publications p on p.article_id = a.id and p.locale = h.locale and p.withdrawn_at is null
      where a.owner_id = v_owner and a.deleted_at is null),
    'jobs', (select jsonb_build_object(
      'queued', count(*) filter (where status = 'queued'),
      'running', count(*) filter (where status = 'running'),
      'succeeded', count(*) filter (where status = 'succeeded' and updated_at >= (v_month::timestamp at time zone 'UTC')),
      'failed', count(*) filter (where status = 'failed' and updated_at >= (v_month::timestamp at time zone 'UTC')),
      'uncertain', count(*) filter (where status = 'uncertain')
    ) from public.jobs where owner_id = v_owner),
    'recent', (select coalesce(jsonb_agg(to_jsonb(activity) order by activity.started desc), '[]'::jsonb) from (
      select j.id, j.kind, j.status, j.created_at as started, j.error_code as "errorCode",
        coalesce(sum(coalesce(u.actual_microusd, u.estimated_microusd)), 0) as microusd
      from (select id, kind, status, created_at, error_code from public.jobs where owner_id = v_owner
        order by created_at desc limit 15) j
      left join public.ai_usage_reservations u on u.job_id = j.id and u.owner_id = v_owner
      group by j.id, j.kind, j.status, j.created_at, j.error_code
    ) activity)
  );
end;
$$;

revoke all on function public.get_studio_metrics() from public, anon, authenticated;
grant execute on function public.get_studio_metrics() to authenticated;
