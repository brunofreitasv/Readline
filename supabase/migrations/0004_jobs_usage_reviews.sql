create table public.jobs (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.owners(user_id) on delete cascade,
  revision_id uuid not null references public.article_revisions(id) on delete cascade,
  kind text not null check (kind in ('review', 'translation', 'adaptation_linkedin', 'adaptation_substack', 'linkedin_publish')),
  status text not null default 'queued' check (status in ('queued', 'running', 'succeeded', 'failed', 'cancelled', 'uncertain')),
  payload jsonb not null default '{}' check (jsonb_typeof(payload) = 'object'),
  checkpoint jsonb not null default '{}' check (jsonb_typeof(checkpoint) = 'object'),
  attempts integer not null default 0 check (attempts between 0 and 3),
  available_at timestamptz not null default now(),
  lease_token uuid,
  lease_until timestamptz,
  error_code text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((status = 'running' and lease_token is not null and lease_until is not null)
    or (status <> 'running' and lease_token is null and lease_until is null))
);

create unique index jobs_one_active_kind on public.jobs(revision_id, kind)
  where status in ('queued', 'running');
create index jobs_dispatch on public.jobs(available_at, created_at) where status in ('queued', 'running');
create index jobs_revision on public.jobs(revision_id, created_at desc);

create table public.ai_usage_months (
  owner_id uuid not null references public.owners(user_id) on delete cascade,
  month date not null,
  primary key (owner_id, month)
);

create table public.ai_usage_reservations (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null,
  month date not null,
  job_id uuid references public.jobs(id) on delete set null,
  attempt_key text not null,
  estimated_microusd bigint not null check (estimated_microusd >= 0),
  actual_microusd bigint check (actual_microusd >= 0),
  state text not null default 'reserved' check (state in ('reserved', 'settled', 'uncertain')),
  created_at timestamptz not null default now(),
  foreign key (owner_id, month) references public.ai_usage_months(owner_id, month) on delete cascade,
  unique (job_id, attempt_key),
  check ((state = 'settled') = (actual_microusd is not null))
);

alter table public.review_findings
  add column job_id uuid references public.jobs(id) on delete cascade,
  add column quote text not null default '',
  add column category text not null default 'fact' check (category in ('fact', 'experiment', 'opinion')),
  add column explanation text not null default '',
  add column suggestion text,
  add column evidence jsonb not null default '[]' check (jsonb_typeof(evidence) = 'array'),
  add column decision text check (decision in ('accepted', 'rejected')),
  add column accepted_revision_id uuid references public.article_revisions(id) on delete set null;

alter table public.jobs enable row level security;
alter table public.ai_usage_months enable row level security;
alter table public.ai_usage_reservations enable row level security;
create policy "owner reads own jobs" on public.jobs for select to authenticated using (owner_id = auth.uid());
create policy "owner reads own usage" on public.ai_usage_reservations for select to authenticated using (owner_id = auth.uid());
revoke all on public.jobs, public.ai_usage_months, public.ai_usage_reservations from public, anon, authenticated;
grant select on public.jobs, public.ai_usage_reservations to authenticated;
grant all on public.jobs, public.ai_usage_months, public.ai_usage_reservations to service_role;
revoke insert on public.review_findings from authenticated;
grant insert (id, revision_id, status) on public.review_findings to authenticated;

create function public.enqueue_job(p_kind text, p_revision_id uuid, p_payload jsonb default '{}')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_job public.jobs%rowtype;
begin
  if auth.uid() is null or not exists (select 1 from public.owners where user_id = auth.uid()) then
    raise exception using errcode = '42501', message = 'UNAUTHORIZED';
  end if;
  if p_kind is null or p_kind not in ('review', 'translation', 'adaptation_linkedin', 'adaptation_substack') then
    raise exception using errcode = '22023', message = 'INVALID_JOB_KIND';
  end if;
  perform 1 from public.article_revisions r join public.articles a on a.id = r.article_id
    where r.id = p_revision_id and a.owner_id = auth.uid() and a.deleted_at is null
      and length(r.body) <= 100000 for update of a;
  if not found then raise exception using errcode = 'P0002', message = 'NOT_FOUND'; end if;
  insert into public.jobs (owner_id, revision_id, kind, payload)
    values (auth.uid(), p_revision_id, p_kind, p_payload)
    on conflict (revision_id, kind) where status in ('queued', 'running')
    do update set revision_id = excluded.revision_id
    returning * into v_job;
  return to_jsonb(v_job);
end;
$$;

create function public.cancel_job(p_job_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare v_cancelled uuid;
begin
  update public.jobs set status = 'cancelled', lease_token = null, lease_until = null, updated_at = now()
    where id = p_job_id and owner_id = auth.uid() and status in ('queued', 'running')
      and (kind <> 'linkedin_publish' or status = 'queued') returning id into v_cancelled;
  update public.ai_usage_reservations set state = 'uncertain' where job_id = v_cancelled and state = 'reserved';
end;
$$;

create function public.claim_job()
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_job public.jobs%rowtype;
begin
  perform pg_advisory_xact_lock(48105, 1);
  with expired as (
    update public.jobs set status = 'failed', lease_token = null, lease_until = null,
      error_code = 'ATTEMPTS_EXHAUSTED', updated_at = now()
      where status = 'running' and lease_until <= now() and attempts >= 3 returning id
  )
  update public.ai_usage_reservations u set state = 'uncertain'
    from expired where u.job_id = expired.id and u.state = 'reserved';
  if exists (select 1 from public.jobs where status = 'running' and lease_until > now()) then return null; end if;
  select * into v_job from public.jobs
    where (status = 'queued' and available_at <= now()) or (status = 'running' and lease_until <= now())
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

create function public.finish_job_step(
  p_job_id uuid, p_lease_token uuid, p_status text, p_checkpoint jsonb,
  p_error_code text default null, p_retry boolean default false, p_findings jsonb default '[]'
) returns void language plpgsql security definer set search_path = '' as $$
declare v_job public.jobs%rowtype;
begin
  select * into v_job from public.jobs where id = p_job_id and status = 'running'
    and lease_token = p_lease_token for update;
  if not found or v_job.lease_until <= clock_timestamp() then
    raise exception using errcode = '40001', message = 'STALE_LEASE';
  end if;
  if p_status is null or p_status not in ('queued', 'succeeded', 'failed', 'uncertain') then
    raise exception using errcode = '22023', message = 'INVALID_JOB_STATUS';
  end if;
  if p_retry then
    p_status := case when v_job.attempts >= 3 then 'failed' else 'queued' end;
  end if;
  if v_job.kind = 'review' and p_status = 'succeeded' then
    insert into public.review_findings (id, job_id, revision_id, quote, category, status, explanation, suggestion, evidence)
      select f.id, v_job.id, v_job.revision_id, f.quote, f.category, f.status, f.explanation, f.suggestion, f.evidence
      from jsonb_to_recordset(p_findings) f(id uuid, quote text, category text, status text, explanation text, suggestion text, evidence jsonb);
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

create function public.reserve_ai_usage(
  p_job_id uuid, p_attempt_key text, p_estimated_microusd bigint, p_month_limit_microusd bigint
) returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_job public.jobs%rowtype;
  v_month date := date_trunc('month', now() at time zone 'UTC')::date;
  v_id uuid;
  v_total numeric;
begin
  select * into v_job from public.jobs where id = p_job_id and status = 'running'
    and split_part(p_attempt_key, ':', 1) = lease_token::text for update;
  if not found or v_job.lease_until <= clock_timestamp() then
    raise exception using errcode = '40001', message = 'STALE_LEASE';
  end if;
  if p_estimated_microusd is null or p_estimated_microusd < 0 or p_month_limit_microusd is null or p_month_limit_microusd <= 0 then
    raise exception using errcode = '22023', message = 'INVALID_USAGE';
  end if;
  select id into v_id from public.ai_usage_reservations where job_id = p_job_id and attempt_key = p_attempt_key;
  if found then return v_id; end if;
  insert into public.ai_usage_months (owner_id, month) values (v_job.owner_id, v_month) on conflict do nothing;
  perform 1 from public.ai_usage_months where owner_id = v_job.owner_id and month = v_month for update;
  select coalesce(sum(coalesce(actual_microusd, estimated_microusd)), 0) into v_total
    from public.ai_usage_reservations where owner_id = v_job.owner_id and month = v_month;
  if v_total + p_estimated_microusd > p_month_limit_microusd then
    raise exception using errcode = '22023', message = 'BUDGET_EXCEEDED';
  end if;
  insert into public.ai_usage_reservations (owner_id, month, job_id, attempt_key, estimated_microusd)
    values (v_job.owner_id, v_month, p_job_id, p_attempt_key, p_estimated_microusd) returning id into v_id;
  return v_id;
end;
$$;

create function public.settle_ai_usage(p_reservation_id uuid, p_actual_microusd bigint)
returns void language plpgsql security definer set search_path = '' as $$
declare v_reservation public.ai_usage_reservations%rowtype;
begin
  select * into v_reservation from public.ai_usage_reservations where id = p_reservation_id;
  if not found then raise exception using errcode = 'P0002', message = 'NOT_FOUND'; end if;
  perform 1 from public.ai_usage_months where owner_id = v_reservation.owner_id and month = v_reservation.month for update;
  update public.ai_usage_reservations set actual_microusd = p_actual_microusd,
    state = case when p_actual_microusd is null then 'uncertain' else 'settled' end
    where id = p_reservation_id and state <> 'settled';
end;
$$;

create function public.decide_review_finding(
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
    v_new_revision := public.save_article_revision(v_revision.article_id, v_revision.locale, v_revision.title,
      v_revision.slug, p_new_body, v_revision.tags, p_new_hash, v_revision.source_pt_revision_id, v_revision.id);
  elsif p_decision is distinct from 'rejected' then
    raise exception using errcode = '22023', message = 'INVALID_DECISION';
  end if;
  update public.review_findings set decision = p_decision, accepted_revision_id = v_new_revision where id = p_finding_id;
  return v_new_revision;
end;
$$;

revoke all on function public.enqueue_job(text, uuid, jsonb), public.cancel_job(uuid),
  public.decide_review_finding(uuid, text, text, text) from public, anon;
grant execute on function public.enqueue_job(text, uuid, jsonb), public.cancel_job(uuid),
  public.decide_review_finding(uuid, text, text, text) to authenticated;
revoke all on function public.claim_job(), public.finish_job_step(uuid, uuid, text, jsonb, text, boolean, jsonb),
  public.reserve_ai_usage(uuid, text, bigint, bigint), public.settle_ai_usage(uuid, bigint) from public, anon, authenticated;
grant execute on function public.claim_job(), public.finish_job_step(uuid, uuid, text, jsonb, text, boolean, jsonb),
  public.reserve_ai_usage(uuid, text, bigint, bigint), public.settle_ai_usage(uuid, bigint) to service_role;
