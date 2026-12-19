alter table public.buffer_destinations
  add column preview_version integer not null default 0 check (preview_version >= 0),
  add column preview_fields jsonb,
  add column validation_reason text,
  add column validation_field text,
  add constraint buffer_preview_validation_reason check (validation_reason is null or validation_reason in (
    'invalid_json','invalid_shape','channel_mismatch','duplicate_copy','copy_field_invalid',
    'canonical_url_invalid','prohibited_copy','hook_too_long','copy_too_long','unknown'
  )),
  add constraint buffer_preview_validation_field check (
    validation_field is null or (validation_reason is not null and validation_field in ('hook','summary','takeaway'))
  );

create function public.buffer_preview_fields_valid(fields jsonb) returns boolean
language sql immutable set search_path = '' as $$
  select jsonb_typeof(fields) = 'object'
    and jsonb_typeof(fields->'hook') = 'string' and char_length(fields->>'hook') between 1 and 2000
    and jsonb_typeof(fields->'summary') = 'string' and char_length(fields->>'summary') between 1 and 2000
    and (not fields ? 'takeaway' or
      (jsonb_typeof(fields->'takeaway') = 'string' and char_length(fields->>'takeaway') between 1 and 2000))
    and fields - 'hook' - 'summary' - 'takeaway' = '{}'::jsonb;
$$;

alter table public.buffer_destinations add constraint buffer_preview_fields_shape
  check (preview_fields is null or (preview_hash is not null and public.buffer_preview_fields_valid(preview_fields) is true));

create function public.buffer_preview_editable(d public.buffer_destinations) returns boolean
language sql stable set search_path = '' as $$
  select d.armed_at is null and d.provider_post_id is null
    and (d.lease_until is null or d.lease_until <= statement_timestamp())
    and (d.status = 'awaiting_approval' and d.requires_approval
      or d.status = 'error' and d.error_code in (
        'AI_UNAVAILABLE','BUDGET_EXCEEDED','INVALID_PREVIEW','PREVIEW_FAILED','ATTEMPTS_EXHAUSTED','PROVIDER_BLOCKED'
      ))
    and public.buffer_eligible(d);
$$;

create or replace function public.guard_buffer_destination() returns trigger
language plpgsql set search_path = '' as $$
declare
  v_manual boolean;
  v_regenerated boolean;
begin
  if tg_op = 'DELETE' then
    raise exception using errcode = '23000', message = 'IMMUTABLE_BUFFER_DESTINATION';
  end if;

  -- A manual version is born unarmed and unapproved. No other transition
  -- can rewrite a saved subject or clear its approval.
  v_manual := new.preview_version = old.preview_version::bigint + 1
    and public.buffer_preview_editable(old) is true and new.status = 'awaiting_approval'
    and new.requires_approval and new.approved_at is null and new.armed_at is null
    and new.preview_hash is not null and new.preview_fields is not null
    and new.lease_token is null and new.error_code is null and new.validation_reason is null and new.validation_field is null;
  v_regenerated := new.preview_version = old.preview_version::bigint + 1
    and old.status = 'generating' and old.preview_hash is null and new.preview_hash is not null
    and new.status = case when old.requires_approval then 'awaiting_approval' else 'ready' end
    and new.approved_at is null and new.armed_at is null;
  if (new.event_id,new.owner_id,new.account_id,new.organization_id,new.channel_id,new.service,new.channel_name,
      new.generation,new.mode)
    is distinct from (old.event_id,old.owner_id,old.account_id,old.organization_id,old.channel_id,old.service,old.channel_name,
      old.generation,old.mode)
    or (not v_manual and (
      (not v_regenerated and new.preview_version <> old.preview_version)
      or new.requires_approval <> old.requires_approval
      or (old.preview_hash is not null and (new.preview_hash,new.preview_text,new.preview_fields)
        is distinct from (old.preview_hash,old.preview_text,old.preview_fields))
      or (old.approved_at is not null and new.approved_at is distinct from old.approved_at)
    ))
    or (old.arm_token is not null and (new.arm_token,new.armed_at) is distinct from (old.arm_token,old.armed_at))
    or (old.provider_post_id is not null and new.provider_post_id is distinct from old.provider_post_id)
  then raise exception using errcode = '23000', message = 'IMMUTABLE_BUFFER_DESTINATION'; end if;
  return new;
end;
$$;

create function public.buffer_preview_edit_context(p_owner_id uuid,p_event_id uuid,p_channel_id text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('service',d.service,'mode',d.mode,
    'locale',e.snapshot->>'locale','slug',e.slug,'version',d.preview_version)
  from public.buffer_destinations d join public.publication_outbox e using(event_id)
  where d.event_id = p_event_id and d.channel_id = p_channel_id and d.owner_id = p_owner_id
    and public.buffer_preview_editable(d);
$$;

create function public.save_buffer_preview(p_owner_id uuid,p_event_id uuid,p_channel_id text,
  p_expected_version integer,p_mode text,p_fields jsonb,p_canonical_url text,p_text text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_destination public.buffer_destinations;
  v_event public.publication_outbox;
  v_suffix text;
  v_text text;
begin
  if p_owner_id is null or public.buffer_lock_event(p_event_id,p_owner_id) is distinct from p_owner_id then
    return null;
  end if;

  select * into v_destination from public.buffer_destinations
    where event_id = p_event_id and channel_id = p_channel_id and owner_id = p_owner_id for update;
  if not found or public.buffer_preview_editable(v_destination) is not true
    or v_destination.preview_version is distinct from p_expected_version or p_expected_version = 2147483647
    or v_destination.mode is distinct from p_mode then
    return null;
  end if;

  select * into strict v_event from public.publication_outbox where event_id = p_event_id;
  v_suffix := (case when v_event.snapshot->>'locale' = 'pt' then '/pt/artigos/' else '/en/articles/' end) || v_event.slug;
  if public.buffer_preview_fields_valid(p_fields) is not true or p_canonical_url is null
    or p_canonical_url !~ '^https?://[^/?#@[:space:]]+/(pt/artigos|en/articles)/[a-z0-9]+(-[a-z0-9]+)*$'
    or right(p_canonical_url,length(v_suffix)) <> v_suffix then
    raise exception using errcode = '22023', message = 'INVALID_BUFFER_PREVIEW_COPY';
  end if;
  v_text := (p_fields->>'hook') || E'\n\n' || (p_fields->>'summary')
    || case when p_fields ? 'takeaway' then E'\n\n'
      || (case when v_event.snapshot->>'locale' = 'pt' then 'A lição que fica: ' else 'The takeaway: ' end)
      || (p_fields->>'takeaway') else '' end
    || E'\n\n' || (case when v_event.snapshot->>'locale' = 'pt' then 'Veja o post completo em:' else 'Read the full post:' end)
    || E'\n' || p_canonical_url;
  if p_text is distinct from v_text or char_length(v_text) not between 1 and 1500 then
    raise exception using errcode = '22023', message = 'INVALID_BUFFER_PREVIEW_COPY';
  end if;

  update public.buffer_destinations d set preview_text = v_text,preview_hash = public.buffer_preview_hash(d,v_text),
    preview_fields = p_fields,preview_version = d.preview_version + 1,requires_approval = true,
    approved_at = null,status = 'awaiting_approval',available_at = clock_timestamp(),attempts = 0,
    lease_token = null,lease_started_at = null,lease_until = null,error_code = null,validation_reason = null,validation_field = null
    where d.event_id = p_event_id and d.channel_id = p_channel_id returning * into v_destination;
  return jsonb_build_object('previewHash',v_destination.preview_hash,'version',v_destination.preview_version);
end;
$$;

create function public.owner_approve_buffer_preview(p_event_id uuid,p_channel_id text,p_preview_hash text,p_version integer)
returns boolean language plpgsql security definer set search_path = '' as $$
declare v_owner uuid := auth.uid();
begin
  if not exists (select 1 from public.owners where user_id = v_owner) then
    raise exception using errcode = '42501', message = 'UNAUTHORIZED';
  end if;
  if public.buffer_lock_event(p_event_id,v_owner) is distinct from v_owner then return false; end if;
  update public.buffer_destinations d set status = 'ready',approved_at = coalesce(d.approved_at,clock_timestamp())
    where d.event_id = p_event_id and d.channel_id = p_channel_id and d.owner_id = v_owner and d.armed_at is null
      and d.provider_post_id is null and d.requires_approval and d.status in ('awaiting_approval','ready')
      and d.preview_hash = p_preview_hash and d.preview_version = p_version and public.buffer_eligible(d);
  return found;
end;
$$;

-- Existing callers can still approve an unedited preview.
create or replace function public.owner_approve_buffer_preview(p_event_id uuid,p_channel_id text,p_preview_hash text)
returns boolean language sql security definer set search_path = '' as $$
  select public.owner_approve_buffer_preview(p_event_id,p_channel_id,p_preview_hash,0);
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
    'previewFields',d.preview_fields,'previewVersion',d.preview_version,
    'validationReason',d.validation_reason,'validationField',d.validation_field,
    'canEditPreview',coalesce(public.buffer_preview_editable(d),false),'canConsult',public.buffer_receipt_consultable(d),'errorCode',d.error_code);
$$;

create or replace function public.owner_article_distribution(p_article_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.articles a join public.owners o on o.user_id = a.owner_id
    where a.id = p_article_id and a.owner_id = auth.uid() and a.deleted_at is null) then
    raise exception using errcode = '42501', message = 'UNAUTHORIZED';
  end if;
  return jsonb_build_object('articleId',p_article_id,'events',coalesce((
    select jsonb_agg(jsonb_build_object('eventId',e.event_id,'revisionId',e.revision_id,
      'locale',e.snapshot->>'locale','slug',e.slug,'publicationVersion',e.publication_version,'publishedAt',e.published_at,'legacy',e.distribution_legacy,
      'current',public.publication_event_is_current(e.event_id),
      'canRetryPreview',exists (select 1 from public.jobs j where j.publication_event_id = e.event_id
        and public.buffer_preview_retryable(j,auth.uid())), 'destinations',coalesce((
        select jsonb_agg(public.buffer_destination_json(d) order by d.service,d.channel_id)
          from public.buffer_destinations d where d.event_id = e.event_id and d.owner_id = auth.uid()), '[]'::jsonb))
      order by e.publication_version desc)
    from public.publication_outbox e where e.article_id = p_article_id), '[]'::jsonb));
end;
$$;

create or replace function public.claim_buffer_preview() returns jsonb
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
    and exists (select 1 from public.buffer_destinations d where d.event_id = j.publication_event_id and d.status in ('pending','generating')
      and public.buffer_eligible(d))
    order by j.available_at,j.created_at,j.id limit 1 for update skip locked;
  if not found then return null; end if;
  if v_job.status = 'running' then
    update public.ai_usage_reservations set state = 'uncertain' where job_id = v_job.id and state = 'reserved';
  end if;
  update public.jobs set status = 'running', attempts = attempts + 1, lease_token = gen_random_uuid(),
    lease_until = clock_timestamp() + interval '120 seconds', updated_at = clock_timestamp()
    where id = v_job.id returning * into v_job;
  update public.buffer_destinations set status = 'generating'
    where event_id = v_job.publication_event_id and status in ('pending','generating') and public.buffer_eligible(buffer_destinations);
  return (select jsonb_build_object('job',to_jsonb(v_job),'event',e.snapshot,'slug',e.slug,'channels',
      (select jsonb_agg(public.buffer_destination_json(d) order by d.service,d.channel_id)
        from public.buffer_destinations d where d.event_id = e.event_id and d.status = 'generating' and public.buffer_eligible(d)))
    from public.publication_outbox e where e.event_id = v_job.publication_event_id);
end;
$$;

create function public.finish_buffer_preview(p_job_id uuid,p_lease_token uuid,p_copies jsonb,
  p_error_code text,p_retry boolean,p_validation_reason text,p_validation_channel_id text,p_validation_field text)
returns boolean
language plpgsql security definer set search_path = '' as $$
declare v_event_id uuid; v_job public.jobs; v_retry boolean; v_reason text;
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
    if jsonb_array_length(p_copies) <> (select count(*) from public.buffer_destinations d where d.event_id = v_event_id and d.status = 'generating' and public.buffer_eligible(d))
      or jsonb_array_length(p_copies) <> (select count(distinct x->>'channelId') from jsonb_array_elements(p_copies) x)
      or exists (select 1 from jsonb_to_recordset(p_copies) x("channelId" text, text text, "previewHash" text,fields jsonb)
        left join public.buffer_destinations d on d.event_id = v_event_id and d.channel_id = x."channelId"
        where d.event_id is null or not public.buffer_eligible(d) or d.status <> 'generating'
          or (x.fields is not null and public.buffer_preview_fields_valid(x.fields) is not true)
          or x.text is null or char_length(x.text) not between 1 and 1500
          or x."previewHash" is distinct from public.buffer_preview_hash(d,x.text))
    then raise exception using errcode = '22023', message = 'INVALID_BUFFER_PREVIEW_COPY'; end if;
    update public.buffer_destinations d set preview_text = x.text,preview_hash = x."previewHash",preview_fields = x.fields,
      preview_version = d.preview_version + case when v_job.buffer_preview_retries > 0 then 1 else 0 end,
      validation_reason = null,validation_field = null,
      status = case when d.requires_approval then 'awaiting_approval' else 'ready' end,
      available_at = clock_timestamp(), error_code = null
      from jsonb_to_recordset(p_copies) x("channelId" text, text text, "previewHash" text,fields jsonb)
      where d.event_id = v_event_id and d.channel_id = x."channelId" and d.status = 'generating';
  else
    if p_error_code = 'INVALID_PREVIEW' and p_validation_reason in (
      'invalid_json','invalid_shape','channel_mismatch','duplicate_copy','copy_field_invalid',
      'canonical_url_invalid','prohibited_copy','hook_too_long','copy_too_long','unknown'
    ) then v_reason := p_validation_reason; end if;
    update public.buffer_destinations d set status = case when v_retry then 'pending' else 'error' end,
      error_code = p_error_code,
      validation_reason = case when d.channel_id = p_validation_channel_id or (
        p_validation_channel_id is null and v_reason in ('invalid_json','invalid_shape','channel_mismatch','duplicate_copy','unknown')
      ) then v_reason end,
      validation_field = case when d.channel_id = p_validation_channel_id
        and v_reason in ('invalid_shape','copy_field_invalid','prohibited_copy','hook_too_long')
        and p_validation_field in ('hook','summary','takeaway') then p_validation_field end
      where d.event_id = v_event_id and d.status = 'generating';
  end if;
  update public.jobs set status = case when p_error_code is null then 'succeeded' when v_retry then 'queued' else 'failed' end,
    updated_at = clock_timestamp(), available_at = clock_timestamp() + (60 * attempts) * interval '1 second',
    lease_token = null,lease_until = null,error_code = p_error_code where id = p_job_id;
  update public.ai_usage_reservations set state = 'uncertain' where job_id = p_job_id and state = 'reserved';
  return true;
end;
$$;

-- Preserve the generator contract for a worker deployed before this migration.
create or replace function public.finish_buffer_preview(p_job_id uuid,p_lease_token uuid,p_copies jsonb,
  p_error_code text,p_retry boolean) returns boolean language sql security definer set search_path = '' as $$
  select public.finish_buffer_preview(p_job_id,p_lease_token,p_copies,p_error_code,p_retry,null,null,null);
$$;

create or replace function public.buffer_preview_retryable(j public.jobs,p_owner_id uuid) returns boolean
language sql stable set search_path = '' as $$
  select j.owner_id = p_owner_id and j.kind = 'distribution_preview' and j.status = 'failed'
    and j.buffer_preview_retries = 0 and j.error_code in ('AI_UNAVAILABLE','BUDGET_EXCEEDED','INVALID_PREVIEW','PREVIEW_FAILED')
    and not exists (select 1 from public.ai_usage_reservations u where u.job_id = j.id and u.state <> 'settled')
    and exists (select 1 from public.buffer_destinations d where d.event_id = j.publication_event_id
      and d.owner_id = p_owner_id and public.buffer_eligible(d) and d.status = 'error'
      and d.error_code = j.error_code and d.preview_hash is null and d.armed_at is null);
$$;

create or replace function public.owner_retry_buffer_preview(p_event_id uuid) returns boolean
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
  update public.buffer_destinations d set status = 'pending',error_code = null,validation_reason = null,validation_field = null
    where d.event_id = p_event_id and d.owner_id = v_owner and public.buffer_eligible(d)
      and d.status = 'error' and d.error_code = v_job.error_code and d.preview_hash is null and d.armed_at is null;
  return true;
end;
$$;

revoke all on function public.buffer_preview_fields_valid(jsonb),public.buffer_preview_editable(public.buffer_destinations),
  public.buffer_preview_edit_context(uuid,uuid,text),public.save_buffer_preview(uuid,uuid,text,integer,text,jsonb,text,text),
  public.owner_approve_buffer_preview(uuid,text,text,integer),public.finish_buffer_preview(uuid,uuid,jsonb,text,boolean,text,text,text)
  from public,anon,authenticated,service_role;
grant execute on function public.owner_approve_buffer_preview(uuid,text,text,integer) to authenticated;
grant execute on function public.buffer_preview_edit_context(uuid,uuid,text),
  public.save_buffer_preview(uuid,uuid,text,integer,text,jsonb,text,text),
  public.finish_buffer_preview(uuid,uuid,jsonb,text,boolean,text,text,text) to service_role;
