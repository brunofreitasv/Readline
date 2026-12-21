begin;
-- deleted_at already fences public and worker entry points. archived_at distinguishes reversible
-- rows from historical soft deletes, which are not eligible for restoration.
alter table public.articles add column archived_at timestamptz,
  add constraint article_archive_is_private check (archived_at is null or deleted_at is not null);

create table public.article_removals (
  article_id uuid primary key,
  owner_id uuid not null references public.owners(user_id) on delete cascade,
  intent text not null check (intent in ('archive','delete')),
  next_check timestamptz not null default clock_timestamp(),
  lease_token uuid, lease_until timestamptz,
  finished_at timestamptz,
  manual_channels text[] not null default '{}'
);
alter table public.article_removals enable row level security;
revoke all on public.article_removals from public,anon,authenticated,service_role;
create index article_removals_due on public.article_removals(next_check) where finished_at is null;

create function public.request_article_removal(p_article_id uuid,p_intent text) returns text
language plpgsql security definer set search_path='' as $$
declare a public.articles; v_intent text;
begin
  if auth.uid() is null or not exists(select 1 from public.owners where user_id=auth.uid()) then
    raise exception using errcode='42501',message='UNAUTHORIZED';
  end if;
  if p_intent is null or p_intent not in ('archive','delete') then raise exception 'INVALID_INTENT'; end if;
  select * into a from public.articles where id=p_article_id and owner_id=auth.uid() for update;
  if not found or (a.deleted_at is not null and a.archived_at is null) then raise exception 'NOT_FOUND'; end if;
  if a.archived_at is not null and not exists(select 1 from public.article_removals where article_id=a.id) then
    raise exception 'REMOVAL_RECEIPTS_UNAVAILABLE';
  end if;
  if a.archived_at is null then
    perform public.unpublish_article(a.id,a.source_locale);
    update public.articles set archived_at=clock_timestamp(),deleted_at=clock_timestamp(),updated_at=clock_timestamp() where id=a.id;
  end if;
  insert into public.article_removals as r(article_id,owner_id,intent) values(a.id,a.owner_id,p_intent)
    on conflict(article_id) do update set intent='delete',finished_at=null,next_check=clock_timestamp()
      where excluded.intent='delete' and r.intent='archive';
  update public.article_removals r set finished_at=clock_timestamp()
    where r.article_id=a.id and r.intent='archive' and r.finished_at is null
      and not exists(select 1 from public.buffer_destinations d join public.publication_outbox o using(event_id)
        where o.article_id=a.id and d.armed_at is not null);
  select intent into v_intent from public.article_removals where article_id=a.id;
  return case when v_intent='delete' then 'deletion_pending' else 'archived' end;
end;
$$;

create function public.restore_archived_article(p_article_id uuid) returns text
language plpgsql security definer set search_path='' as $$
begin
  if auth.uid() is null or not exists(select 1 from public.owners where user_id=auth.uid()) then
    raise exception using errcode='42501',message='UNAUTHORIZED';
  end if;
  perform 1 from public.articles where id=p_article_id and owner_id=auth.uid() and archived_at is not null for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  delete from public.article_removals where article_id=p_article_id and owner_id=auth.uid() and intent='archive' and finished_at is not null;
  if not found then raise exception 'RESTORE_BLOCKED'; end if;
  update public.articles set archived_at=null,deleted_at=null,updated_at=clock_timestamp() where id=p_article_id;
  return 'draft';
end;
$$;
revoke all on function public.request_article_removal(uuid,text),public.restore_archived_article(uuid) from public,anon,authenticated,service_role;
grant execute on function public.request_article_removal(uuid,text),public.restore_archived_article(uuid) to authenticated;

alter table public.buffer_destinations add column removal_result text
  check (removal_result in ('pending','cancelled','manual_network_removal','needs_verification')),
  add column removal_checked_at timestamptz;

-- An arm without a receipt is unresolved unless the provider definitively rejected it.
create function public.buffer_removal_unresolved(d public.buffer_destinations) returns boolean
language sql immutable set search_path='' as $$
  select d.armed_at is not null
    and d.removal_result is distinct from 'cancelled'
    and d.removal_result is distinct from 'manual_network_removal'
    and not (d.provider_post_id is null and d.error_code is not distinct from 'PROVIDER_REJECTED');
$$;
revoke all on function public.buffer_removal_unresolved(public.buffer_destinations) from public,anon,authenticated,service_role;

create function public.claim_article_removal() returns jsonb language plpgsql security definer set search_path='' as $$
declare r public.article_removals; d public.buffer_destinations; v_target jsonb;
begin
  select * into r from public.article_removals
    where finished_at is null and next_check<=clock_timestamp()
      and (lease_until is null or lease_until<=clock_timestamp())
    order by next_check,article_id limit 1 for update skip locked;
  if not found then return null; end if;
  update public.article_removals set lease_token=gen_random_uuid(),lease_until=clock_timestamp()+interval '90 seconds'
    where article_id=r.article_id returning * into r;
  select b.* into d from public.buffer_destinations b join public.publication_outbox o using(event_id)
    where o.article_id=r.article_id and b.owner_id=r.owner_id and public.buffer_removal_unresolved(b)
    order by b.removal_checked_at nulls first,b.destination_id limit 1;
  if found then
    v_target:=jsonb_build_object('destinationId',d.destination_id,'postId',d.provider_post_id,'channelId',d.channel_id,
      'accountId',d.account_id,'organizationId',d.organization_id,'status',d.status);
  end if;
  return jsonb_build_object('articleId',r.article_id,'token',r.lease_token,'target',v_target);
end;
$$;

-- Keep frozen intents immutable except inside the checked final deletion transaction.
create function public.guard_article_artifact_delete() returns trigger
language plpgsql security definer set search_path='' as $$
declare v_article_id uuid;
begin
  if tg_table_name='publication_outbox' then
    v_article_id:=old.article_id;
  else
    select article_id into v_article_id from public.publication_outbox where event_id=old.event_id;
  end if;
  if exists(select 1 from public.article_removals r
    where r.article_id=v_article_id and r.intent='delete' and r.finished_at is not null)
  then return old; end if;
  if tg_table_name='publication_outbox' then
    raise exception using errcode='23000',message='IMMUTABLE_PUBLICATION_EVENT';
  end if;
  raise exception using errcode='23000',message='IMMUTABLE_BUFFER_DESTINATION';
end;
$$;
revoke all on function public.guard_article_artifact_delete() from public,anon,authenticated,service_role;
drop trigger publication_outbox_immutable on public.publication_outbox;
create trigger publication_outbox_immutable before update on public.publication_outbox
  for each row execute function public.guard_publication_outbox();
create trigger publication_outbox_protect_delete before delete on public.publication_outbox
  for each row execute function public.guard_article_artifact_delete();
drop trigger buffer_destination_immutable on public.buffer_destinations;
create trigger buffer_destination_immutable before update on public.buffer_destinations
  for each row execute function public.guard_buffer_destination();
create trigger buffer_destination_protect_delete before delete on public.buffer_destinations
  for each row execute function public.guard_article_artifact_delete();

create function public.finish_article_removal(p_article_id uuid,p_token uuid,p_destination_id uuid,p_post_id text,p_result text)
returns boolean language plpgsql security definer set search_path='' as $$
declare r public.article_removals; v_channels text[];
begin
  perform 1 from public.articles where id=p_article_id and archived_at is not null and deleted_at is not null for update;
  if not found then return false; end if;
  select * into r from public.article_removals where article_id=p_article_id and finished_at is null
    and lease_token=p_token and lease_until>clock_timestamp() for update;
  if not found then return false; end if;
  if p_destination_id is not null and p_result in ('pending','cancelled','manual_network_removal','needs_verification')
    and (p_post_id is not null or p_result in ('pending','needs_verification')) then
    update public.buffer_destinations d set removal_result=p_result,removal_checked_at=clock_timestamp(),
      status=case when p_result='cancelled' then 'skipped' else d.status end,
      reconcile_at=case when p_result='cancelled' then null else d.reconcile_at end,
      lease_token=case when p_result='cancelled' then null else d.lease_token end,
      lease_started_at=case when p_result='cancelled' then null else d.lease_started_at end,
      lease_until=case when p_result='cancelled' then null else d.lease_until end
      from public.publication_outbox o where d.event_id=o.event_id and o.article_id=p_article_id
        and d.destination_id=p_destination_id and d.owner_id=r.owner_id and d.provider_post_id is not distinct from p_post_id
        and public.buffer_removal_unresolved(d)
        and (d.status<>'sent' or p_result='manual_network_removal');
  end if;
  if exists(select 1 from public.buffer_destinations d join public.publication_outbox o using(event_id)
    where o.article_id=p_article_id and public.buffer_removal_unresolved(d)) then
    update public.article_removals set lease_token=null,lease_until=null,
      next_check=clock_timestamp()+case when p_result in ('cancelled','manual_network_removal') then interval '0'
        when p_result='needs_verification' then interval '5 minutes' else interval '30 seconds' end
      where article_id=p_article_id;
    return false;
  end if;

  select coalesce(array_agg(distinct d.channel_name order by d.channel_name),'{}') into v_channels
    from public.buffer_destinations d join public.publication_outbox o using(event_id)
    where o.article_id=p_article_id and d.removal_result='manual_network_removal';
  update public.article_removals set finished_at=clock_timestamp(),manual_channels=v_channels,lease_token=null,lease_until=null
    where article_id=p_article_id;

  if r.intent='delete' then
    delete from public.publication_effect_attestations x using public.article_revisions rev
      where x.revision_id=rev.id and rev.article_id=p_article_id;
    delete from public.jobs j using public.publication_outbox o
      where j.publication_event_id=o.event_id and o.article_id=p_article_id;
    delete from public.buffer_destinations d using public.publication_outbox o
      where d.event_id=o.event_id and o.article_id=p_article_id;
    delete from public.publication_outbox where article_id=p_article_id;
    delete from public.articles where id=p_article_id and owner_id=r.owner_id;
  end if;
  return true;
end;
$$;

revoke all on function public.claim_article_removal(),public.finish_article_removal(uuid,uuid,uuid,text,text)
  from public,anon,authenticated,service_role;
grant execute on function public.claim_article_removal(),public.finish_article_removal(uuid,uuid,uuid,text,text)
  to service_role;


create or replace function public.buffer_destination_json(d public.buffer_destinations) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('eventId',d.event_id,'accountId',d.account_id,'organizationId',d.organization_id,
    'channelId',d.channel_id,'service',d.service,'channelName',d.channel_name,'generation',d.generation,
    'mode',d.mode,'requiresApproval',d.requires_approval,'status',
      case when d.armed_at is null and d.status <> 'error' and not public.buffer_eligible(d) then 'skipped'
        when d.status = 'armed' and d.lease_until <= clock_timestamp() then 'uncertain' else d.status end,
    'previewText',d.preview_text,'previewHash',d.preview_hash,'approvedAt',d.approved_at,'armedAt',d.armed_at,
    'providerStatus',d.provider_status,'externalUrl',d.external_url,'checkedAt',d.checked_at,'dueAt',d.due_at,'sentAt',d.sent_at,
    'removedFromBuffer',coalesce(d.removal_result='cancelled',false),'previewFields',d.preview_fields,'previewVersion',d.preview_version,
    'validationReason',d.validation_reason,'validationField',d.validation_field,
    'canEditPreview',coalesce(public.buffer_preview_editable(d),false),'canConsult',public.buffer_receipt_consultable(d),'errorCode',d.error_code);
$$;

create function public.owner_article_removal(p_article_id uuid) returns jsonb
language sql stable security definer set search_path='' as $$
  select coalesce((select jsonb_build_object('intent',r.intent,'finished',r.finished_at is not null,'manualChannels',r.manual_channels,
    'title',coalesce(nullif(w.title,''),rev.title),'locale',a.source_locale,'channels',coalesce((
      select jsonb_agg(jsonb_build_object('id',d.destination_id,'name',d.channel_name,'state',
        coalesce(d.removal_result,case when d.status='uncertain' then 'needs_verification' else 'pending' end))
        order by o.publication_version desc,d.channel_name)
      from public.buffer_destinations d join public.publication_outbox o using(event_id)
      where o.article_id=r.article_id and d.owner_id=r.owner_id and d.armed_at is not null
        and (public.buffer_removal_unresolved(d) or d.removal_result is not null)
    ),'[]'::jsonb))
  from public.article_removals r left join public.articles a on a.id=r.article_id
  left join public.article_working_drafts w on w.article_id=a.id
  left join public.article_heads h on h.article_id=a.id and h.locale=a.source_locale
  left join public.article_revisions rev on rev.id=h.revision_id
  where r.article_id=p_article_id and r.owner_id=auth.uid()
    and (r.intent='archive' or r.finished_at is null or r.finished_at>now()-interval '7 days')),
    (select jsonb_build_object('intent','archive','finished',false,'manualChannels','[]'::jsonb,'channels','[]'::jsonb,
      'title',coalesce(nullif(w.title,''),rev.title),'locale',a.source_locale,'receiptsUnavailable',true)
      from public.articles a
      left join public.article_working_drafts w on w.article_id=a.id
      left join public.article_heads h on h.article_id=a.id and h.locale=a.source_locale
      left join public.article_revisions rev on rev.id=h.revision_id
      where a.id=p_article_id and a.owner_id=auth.uid() and a.archived_at is not null));
$$;
create function public.owner_studio_archived_index()
returns table(id uuid,updated_at timestamptz,source_locale text,title text,intent text)
language sql stable security definer set search_path='' as $$
  select a.id,a.updated_at,a.source_locale,coalesce(nullif(w.title,''),rev.title),coalesce(r.intent,'archive')
    from public.articles a left join public.article_removals r on r.article_id=a.id and r.owner_id=a.owner_id
    left join public.article_working_drafts w on w.article_id=a.id
    left join public.article_heads h on h.article_id=a.id and h.locale=a.source_locale
    left join public.article_revisions rev on rev.id=h.revision_id
    where a.owner_id=auth.uid() and a.archived_at is not null order by a.updated_at desc;
$$;
create function public.retry_article_removal(p_article_id uuid) returns void
language sql security definer set search_path='' as $$
  update public.article_removals
    set next_check=least(next_check,clock_timestamp())
    where article_id=p_article_id and owner_id=auth.uid() and finished_at is null;
$$;
create function public.prune_article_removal_receipts() returns void
language sql security definer set search_path='' as $$
  delete from public.article_removals r where r.intent='delete'
    and r.finished_at<now()-interval '7 days'
    and not exists(select 1 from public.articles a where a.id=r.article_id);
$$;
revoke all on function public.owner_article_removal(uuid),public.owner_studio_archived_index(),public.retry_article_removal(uuid),
  public.prune_article_removal_receipts() from public,anon,authenticated,service_role;
grant execute on function public.owner_article_removal(uuid),public.owner_studio_archived_index(),public.retry_article_removal(uuid) to authenticated;
grant execute on function public.prune_article_removal_receipts() to service_role;
commit;
