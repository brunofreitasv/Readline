begin;

-- Pause old workers/routes before deploying this migration: a provider request
-- already in flight cannot be recalled by changing database privileges.
select pg_advisory_xact_lock(48105, 1);
lock table public.jobs in share row exclusive mode;

revoke all on function public.create_channel_version(uuid,text,text,text,text,uuid),
  public.record_manual_channel_publication(uuid,text),
  public.worker_create_channel_version(uuid,uuid,text,text,text),
  public.claim_linkedin_oauth_state(uuid,text),
  public.save_linkedin_connection(uuid,text,text,text,timestamptz,text[]),
  public.disconnect_linkedin(uuid),
  public.validate_linkedin_version(uuid,uuid,text),
  public.approve_linkedin(uuid,uuid,text,text,text,text),
  public.begin_linkedin_send(uuid,uuid,text),
  public.finish_linkedin_send(uuid,uuid,text,text,text),
  public.confirm_linkedin_manually(uuid,uuid,text)
from public, anon, authenticated, service_role;

revoke all on public.linkedin_oauth_states, public.linkedin_connections
from public, anon, authenticated, service_role;
revoke insert, update, delete, truncate on public.channel_versions,
  public.channel_version_heads, public.manual_channel_publications, public.linkedin_publications
from public, anon, authenticated, service_role;

-- An in-flight send is conservatively unknown even if the intent row was not
-- observed. Preserve previous terminal jobs, receipts and settled usage.
with retired as (
  update public.jobs j set
    status = case when j.kind = 'linkedin_publish' and (
      j.status = 'running' or exists (
        select 1 from public.linkedin_publications lp
        where lp.job_id = j.id and lp.send_intended_at is not null
      )
    ) then 'uncertain' else 'cancelled' end,
    error_code = case when j.kind = 'linkedin_publish' and (
      j.status = 'running' or exists (
        select 1 from public.linkedin_publications lp
        where lp.job_id = j.id and lp.send_intended_at is not null
      )
    ) then 'LINKEDIN_RESULT_UNKNOWN' else 'DISTRIBUTION_RETIRED' end,
    lease_token = null, lease_until = null, updated_at = now()
  where j.kind in ('adaptation_linkedin','adaptation_substack','linkedin_publish')
    and j.status in ('queued','running')
  returning j.id
)
update public.ai_usage_reservations u set state = 'uncertain'
from retired where u.job_id = retired.id and u.state = 'reserved';

create function public.reject_retired_distribution_jobs() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.kind in ('adaptation_linkedin','adaptation_substack','linkedin_publish') then
    raise exception using errcode = '22023', message = 'DISTRIBUTION_RETIRED';
  end if;
  return new;
end;
$$;
-- Existing terminal rows remain readable; no API may insert or reactivate them.
drop trigger check_linkedin_job_transition on public.jobs;
create trigger reject_retired_distribution_jobs before insert or update of kind, status on public.jobs
  for each row execute function public.reject_retired_distribution_jobs();
revoke all on function public.reject_retired_distribution_jobs() from public, anon, authenticated, service_role;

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
    on conflict (revision_id, kind) where status in ('queued', 'running')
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
        and j.kind not in ('adaptation_linkedin', 'adaptation_substack', 'linkedin_publish')
      returning id
  )
  update public.ai_usage_reservations u set state = 'uncertain'
    from expired where u.job_id = expired.id and u.state = 'reserved';
  if exists (select 1 from public.jobs where status = 'running' and lease_until > now()) then return null; end if;
  select j.* into v_job from public.jobs j
    where ((status = 'queued' and available_at <= now()) or (status = 'running' and lease_until <= now()))
      and j.kind not in ('adaptation_linkedin', 'adaptation_substack', 'linkedin_publish')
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

commit;
