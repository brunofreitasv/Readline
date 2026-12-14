-- Non-article translation uses the same leased queue and cost ledger, but its
-- candidate remains private and never changes a subject draft or release.
create function public.content_translation_source_valid(p_subject text, p_source jsonb)
returns boolean language plpgsql immutable set search_path = '' as $$
begin
  if jsonb_typeof(p_source) is distinct from 'object' then return false; end if;
  case p_subject
    when 'resume' then
      if not public.resume_valid(jsonb_build_object('pt',p_source,'en',p_source),false) then return false; end if;
      return not exists (select 1 from jsonb_array_elements(p_source->'experience') e where not (e ? 'start'));
    when 'profile' then
      return p_source - array['title','bio'] = '{}' and public.resume_text_valid(p_source->'title',100,false)
        and public.resume_text_valid(p_source->'bio',3000,false);
    when 'identity' then
      return p_source - 'slogan' = '{}' and public.resume_text_valid(p_source->'slogan',160,false)
        and p_source->>'slogan' !~ '[\r\n]';
    else return false;
  end case;
end;
$$;

-- Compare ordered invariants (including missing dates versus present dates)
-- and emptiness of mutable paths independently of the model/worker.
create function public.content_translation_invariants(p_subject text, p_source jsonb)
returns jsonb language sql immutable set search_path = '' as $$
  select case p_subject
    when 'resume' then jsonb_build_array(p_source->>'summary' ~ '[^[:space:]]',
      (select jsonb_agg(jsonb_build_array(e - array['role','highlights'], e->>'role' ~ '[^[:space:]]',
        jsonb_array_length(e->'highlights')) order by n)
        from jsonb_array_elements(p_source->'experience') with ordinality as x(e,n)),
      (select jsonb_agg(jsonb_build_array(e - 'qualification', e->>'qualification' ~ '[^[:space:]]') order by n)
        from jsonb_array_elements(p_source->'education') with ordinality as x(e,n)),
      (select jsonb_agg(jsonb_build_array(e - 'label', e->>'label' ~ '[^[:space:]]') order by n)
        from jsonb_array_elements(p_source->'skills') with ordinality as x(e,n)))
    when 'profile' then jsonb_build_array(p_source->>'title' ~ '[^[:space:]]', p_source->>'bio' ~ '[^[:space:]]')
    when 'identity' then jsonb_build_array(p_source->>'slogan' ~ '[^[:space:]]')
  end;
$$;

create table public.content_translation_requests (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.owners(user_id) on delete cascade,
  subject text not null check (subject in ('resume','profile','identity')),
  source_locale text not null check (source_locale in ('pt','en')),
  source_version integer not null check (source_version >= 0),
  expected_draft_revision integer not null check (expected_draft_revision >= 0),
  source jsonb not null check (public.content_translation_source_valid(subject, source)),
  invalidated_at timestamptz,
  result jsonb,
  created_at timestamptz not null default now(),
  unique (id, owner_id)
);
create unique index content_translation_active_revision on public.content_translation_requests(owner_id, subject, expected_draft_revision)
  where invalidated_at is null;
alter table public.content_translation_requests enable row level security;
create policy "owner reads own content translation" on public.content_translation_requests
  for select to authenticated using (owner_id = auth.uid());
revoke all on public.content_translation_requests from public, anon, authenticated, service_role;
grant select on public.content_translation_requests to authenticated, service_role;

alter table public.jobs alter column revision_id drop not null;
alter table public.jobs add column content_request_id uuid;
alter table public.jobs add constraint jobs_content_request_owner_fk
  foreign key (content_request_id, owner_id) references public.content_translation_requests(id, owner_id) on delete cascade;
alter table public.jobs drop constraint jobs_kind_check;
alter table public.jobs add constraint jobs_kind_check
  check (kind in ('review','translation','adaptation_linkedin','adaptation_substack','linkedin_publish','content_translation'));
alter table public.jobs add constraint jobs_subject_check check (
  (kind = 'content_translation' and revision_id is null and content_request_id is not null)
  or (kind <> 'content_translation' and revision_id is not null and content_request_id is null)
);
create unique index jobs_one_active_content_request on public.jobs(content_request_id)
  where content_request_id is not null and status in ('queued','running');
create index jobs_content_history on public.jobs(content_request_id, created_at desc, id desc)
  where content_request_id is not null;

-- Call from a subject-specific definer RPC after locking and validating the
-- exact subject/draft row. Only these trusted callers supply the snapshot.
create function public.create_content_translation_request(p_owner_id uuid, p_subject text, p_source_locale text,
  p_source_version integer, p_expected_revision integer, p_source jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_request public.content_translation_requests%rowtype;
begin
  if p_subject is null or p_subject not in ('resume','profile','identity')
    or p_source_locale is null or p_source_locale not in ('pt','en')
    or p_source_version is null or p_source_version < 0 or p_expected_revision is null or p_expected_revision < 0
    or not public.content_translation_source_valid(p_subject,p_source) then
    raise exception using errcode='22023', message='INVALID_CONTENT';
  end if;
  insert into public.content_translation_requests(owner_id,subject,source_locale,source_version,expected_draft_revision,source)
    values (p_owner_id,p_subject,p_source_locale,p_source_version,p_expected_revision,p_source)
    on conflict (owner_id,subject,expected_draft_revision) where invalidated_at is null do nothing
    returning * into v_request;
  if not found then
    select * into v_request from public.content_translation_requests
      where owner_id=p_owner_id and subject=p_subject and expected_draft_revision=p_expected_revision
        and invalidated_at is null for update;
    if not found or v_request.source_locale is distinct from p_source_locale
      or v_request.source_version is distinct from p_source_version or v_request.source is distinct from p_source then
      raise exception using errcode='40001', message='CONFLICT';
    end if;
  end if;
  return v_request.id;
end;
$$;

-- Subject caller must only enqueue a terminal request on explicit retry.
-- While a lease/job exists (or a result exists), repeated requests return it.
create function public.enqueue_content_translation(p_request_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_request public.content_translation_requests%rowtype;
  v_job public.jobs%rowtype;
begin
  select * into v_request from public.content_translation_requests where id=p_request_id for update;
  if not found or v_request.invalidated_at is not null then
    raise exception using errcode='40001', message='STALE';
  end if;
  select * into v_job from public.jobs where content_request_id=v_request.id and
    (status in ('queued','running') or (status='succeeded' and v_request.result is not null))
    order by created_at desc, id desc limit 1 for update;
  if not found then
    insert into public.jobs(owner_id,content_request_id,kind)
      values (v_request.owner_id,v_request.id,'content_translation') returning * into v_job;
  end if;
  return to_jsonb(v_job) - 'lease_token' - 'lease_until';
end;
$$;

create function public.invalidate_content_translation(p_owner_id uuid, p_subject text)
returns void language plpgsql security definer set search_path = '' as $$
begin
  -- Lock requests in deterministic order before touching any jobs or usage.
  perform 1 from public.content_translation_requests where owner_id=p_owner_id and subject=p_subject
    and invalidated_at is null order by id for update;
  with invalidated as (
    update public.content_translation_requests set invalidated_at=clock_timestamp()
      where owner_id=p_owner_id and subject=p_subject and invalidated_at is null returning id
  ), cancelled as (
    update public.jobs j set status='cancelled', lease_token=null, lease_until=null, updated_at=now(), error_code='STALE'
      from invalidated r where j.content_request_id=r.id and j.status in ('queued','running') returning j.id
  )
  update public.ai_usage_reservations u set state='uncertain'
    from cancelled j where u.job_id=j.id and u.state='reserved';
end;
$$;

-- Lock request first, then re-read/lock the exact claimed job. No subject
-- draft lock is taken: writes fence earlier work via invalidation.
create function public.check_content_translation_job(p_job_id uuid,p_lease_token uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_request public.content_translation_requests%rowtype;
begin
  select r.* into v_request from public.content_translation_requests r join public.jobs j
    on j.content_request_id=r.id and j.owner_id=r.owner_id
    where j.id=p_job_id and j.kind='content_translation' for update of r;
  if not found or v_request.invalidated_at is not null or v_request.result is not null then
    raise exception using errcode='40001', message='STALE_LEASE';
  end if;
  perform 1 from public.jobs where id=p_job_id and content_request_id=v_request.id and owner_id=v_request.owner_id
    and kind='content_translation' and status='running' and lease_token=p_lease_token for update;
  if not found or not exists (select 1 from public.jobs where id=p_job_id and lease_until > clock_timestamp()) then
    raise exception using errcode='40001', message='STALE_LEASE';
  end if;
  return to_jsonb(v_request);
end;
$$;

create function public.finish_content_translation_job(p_job_id uuid,p_lease_token uuid,p_result jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare
  v_request jsonb := public.check_content_translation_job(p_job_id,p_lease_token);
  v_subject text := v_request->>'subject';
begin
  if not public.content_translation_source_valid(v_subject,p_result) then
    raise exception using errcode='22023', message='INVALID_CONTENT';
  end if;
  if public.content_translation_invariants(v_subject,v_request->'source') is distinct from
      public.content_translation_invariants(v_subject,p_result) then
    raise exception using errcode='22023', message='INVALID_CONTENT';
  end if;
  update public.jobs set status='succeeded', lease_token=null, lease_until=null, error_code=null, updated_at=now()
    where id=p_job_id and lease_until > clock_timestamp();
  if not found then raise exception using errcode='40001', message='STALE_LEASE'; end if;
  update public.content_translation_requests set result=p_result where id=(v_request->>'id')::uuid;
  update public.ai_usage_reservations set state='uncertain' where job_id=p_job_id and state='reserved';
end;
$$;

-- Keep generic completion for existing jobs and for bounded failures in the
-- content worker; only the dedicated finisher may succeed a content job.
create or replace function public.finish_job_step(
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
  if v_job.kind = 'content_translation' and (p_status <> 'failed' or p_checkpoint is distinct from '{}'::jsonb) then
    raise exception using errcode='22023', message='INVALID_JOB_STATUS';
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

revoke all on function public.content_translation_source_valid(text,jsonb),
  public.content_translation_invariants(text,jsonb),
  public.create_content_translation_request(uuid,text,text,integer,integer,jsonb),
  public.enqueue_content_translation(uuid), public.invalidate_content_translation(uuid,text),
  public.check_content_translation_job(uuid,uuid), public.finish_content_translation_job(uuid,uuid,jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.check_content_translation_job(uuid,uuid),
  public.finish_content_translation_job(uuid,uuid,jsonb) to service_role;
-- Trusted service-role use supports controlled queue operations and fixtures.
grant execute on function public.create_content_translation_request(uuid,text,text,integer,integer,jsonb),
  public.enqueue_content_translation(uuid), public.invalidate_content_translation(uuid,text) to service_role;

-- Return a single consistent request/job snapshot. Separate reads can see a
-- terminal job paired with the request before its result was committed.
create function public.read_content_translation_preparation(p_request_id uuid)
returns jsonb language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object(
    'request', to_jsonb(r),
    'job', (select to_jsonb(j) - 'lease_token' - 'lease_until'
          from public.jobs j
          where j.content_request_id = r.id and j.owner_id = r.owner_id
          order by (j.status in ('queued','running')) desc, j.created_at desc, j.id desc limit 1))
  from public.content_translation_requests r
  where r.id = p_request_id and r.owner_id = (select auth.uid());
$$;
revoke all on function public.read_content_translation_preparation(uuid) from public, anon, authenticated, service_role;
grant execute on function public.read_content_translation_preparation(uuid) to authenticated;
