begin;

alter table public.article_removals add column through_version bigint not null default 0 check (through_version>=0);
update public.article_removals r set through_version=coalesce((
    select max(o.publication_version) from public.publication_outbox o where o.article_id=r.article_id
  ),0), next_check=case when r.finished_at is null then clock_timestamp() else r.next_check end;

-- Retry deadlines are per destination so one missing receipt never delays the next one.
create function public.buffer_removal_ready_at(d public.buffer_destinations)
returns timestamptz language sql immutable set search_path='' as $$
  select coalesce(d.removal_checked_at + case when d.removal_result='needs_verification' then interval '5 minutes'
    else interval '30 seconds' end, '-infinity'::timestamptz);
$$;
revoke all on function public.buffer_removal_ready_at(public.buffer_destinations) from public,anon,authenticated,service_role;

create function public.article_removal_work_due() returns boolean
language sql stable security definer set search_path='' as $$
  select exists(select 1 from public.article_removals where finished_at is null and next_check<=now()
    and (lease_until is null or lease_until<=now()));
$$;
revoke all on function public.article_removal_work_due() from public,anon,authenticated,service_role;
grant execute on function public.article_removal_work_due() to service_role;


create or replace function public.request_article_removal(p_article_id uuid,p_intent text) returns text
language plpgsql security definer set search_path='' as $$
declare a public.articles; v_intent text; v_scope bigint;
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
  -- The archive and publication paths both lock the article before assigning the
  -- publication version. Freeze the highest version that this removal may touch.
  select coalesce(max(publication_version),0) into v_scope from public.publication_outbox where article_id=a.id;
  insert into public.article_removals as r(article_id,owner_id,intent,through_version)
    values(a.id,a.owner_id,p_intent,v_scope)
    on conflict(article_id) do update
      set intent=excluded.intent,through_version=greatest(r.through_version,excluded.through_version),
        finished_at=null,next_check=clock_timestamp()
      where a.archived_at is null or (excluded.intent='delete' and r.intent='archive');
  update public.article_removals r set finished_at=clock_timestamp(),lease_token=null,lease_until=null
    where r.article_id=a.id and r.intent='archive' and r.finished_at is null
      and not exists(select 1 from public.buffer_destinations d join public.publication_outbox o using(event_id)
        where o.article_id=a.id and o.publication_version<=r.through_version and d.owner_id=r.owner_id
          and public.buffer_removal_unresolved(d));
  select intent into v_intent from public.article_removals where article_id=a.id;
  return case when v_intent='delete' then 'deletion_pending' else 'archived' end;
end;
$$;

create or replace function public.restore_archived_article(p_article_id uuid) returns text
language plpgsql security definer set search_path='' as $$
begin
  if auth.uid() is null or not exists(select 1 from public.owners where user_id=auth.uid()) then
    raise exception using errcode='42501',message='UNAUTHORIZED';
  end if;
  perform 1 from public.articles where id=p_article_id and owner_id=auth.uid() and archived_at is not null for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  perform 1 from public.article_removals where article_id=p_article_id and owner_id=auth.uid() and intent='archive' for update;
  if not found then raise exception 'RESTORE_BLOCKED'; end if;
  -- Restoration only changes editorial state. In-flight cleanup retains its
  -- existing lease and historical version boundary; it cannot touch a republish.
  delete from public.article_removals where article_id=p_article_id and owner_id=auth.uid() and finished_at is not null;
  update public.articles set archived_at=null,deleted_at=null,updated_at=clock_timestamp() where id=p_article_id;
  return 'draft';
end;
$$;

create or replace function public.claim_article_removal() returns jsonb language plpgsql security definer set search_path='' as $$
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
    where o.article_id=r.article_id and o.publication_version<=r.through_version
      and b.owner_id=r.owner_id and public.buffer_removal_unresolved(b)
      and public.buffer_removal_ready_at(b)<=clock_timestamp()
    order by case
      when b.provider_post_id is not null and b.status in ('draft','scheduled','sending')
        and (b.due_at is null or b.due_at>=clock_timestamp()) then 0
      when b.status='sent' or b.provider_status='sent' or b.sent_at is not null then 1 else 2 end,
      b.removal_checked_at nulls first,b.destination_id limit 1;
  if found then
    v_target:=jsonb_build_object('destinationId',d.destination_id,'postId',d.provider_post_id,'channelId',d.channel_id,
      'accountId',d.account_id,'organizationId',d.organization_id,'status',
      case when d.provider_post_id is not null and (d.provider_status='sent' or d.sent_at is not null)
        then 'sent' else d.status end);
  end if;
  return jsonb_build_object('articleId',r.article_id,'token',r.lease_token,'target',v_target);
end;
$$;

create or replace function public.finish_article_removal(p_article_id uuid,p_token uuid,p_destination_id uuid,p_post_id text,p_result text)
returns boolean language plpgsql security definer set search_path='' as $$
declare r public.article_removals; v_channels text[]; v_archived boolean; v_next timestamptz;
begin
  select archived_at is not null and deleted_at is not null into v_archived from public.articles where id=p_article_id for update;
  if not found then return false; end if;
  select * into r from public.article_removals where article_id=p_article_id and finished_at is null
    and lease_token=p_token and lease_until>clock_timestamp() for update;
  if not found or (r.intent='delete' and not v_archived) then return false; end if;
  if p_destination_id is not null and p_result in ('pending','cancelled','manual_network_removal','needs_verification')
    and (p_post_id is not null or p_result in ('pending','needs_verification')) then
    update public.buffer_destinations d set removal_result=p_result,removal_checked_at=clock_timestamp(),
      status=case when p_result='cancelled' then 'skipped' else d.status end,
      reconcile_at=case when p_result='cancelled' then null else d.reconcile_at end,
      lease_token=case when p_result='cancelled' then null else d.lease_token end,
      lease_started_at=case when p_result='cancelled' then null else d.lease_started_at end,
      lease_until=case when p_result='cancelled' then null else d.lease_until end
      from public.publication_outbox o where d.event_id=o.event_id and o.article_id=p_article_id and o.publication_version<=r.through_version
        and d.destination_id=p_destination_id and d.owner_id=r.owner_id and d.provider_post_id is not distinct from p_post_id
        and public.buffer_removal_unresolved(d)
        and ((d.status<>'sent' and d.provider_status is distinct from 'sent' and d.sent_at is null)
          or p_result='manual_network_removal');
  end if;
  select min(public.buffer_removal_ready_at(d)) into v_next
    from public.buffer_destinations d join public.publication_outbox o using(event_id)
    where o.article_id=p_article_id and o.publication_version<=r.through_version
      and d.owner_id=r.owner_id and public.buffer_removal_unresolved(d);
  if v_next is not null then
    update public.article_removals set lease_token=null,lease_until=null,next_check=greatest(v_next,clock_timestamp())
      where article_id=p_article_id;
    return false;
  end if;
  if not v_archived then
    delete from public.article_removals where article_id=p_article_id;
    return true;
  end if;

  select coalesce(array_agg(distinct d.channel_name order by d.channel_name),'{}') into v_channels
    from public.buffer_destinations d join public.publication_outbox o using(event_id)
    where o.article_id=p_article_id and o.publication_version<=r.through_version and d.owner_id=r.owner_id
      and d.removal_result='manual_network_removal';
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

create or replace function public.owner_article_removal(p_article_id uuid) returns jsonb
language sql stable security definer set search_path='' as $$
  select coalesce((select jsonb_build_object('intent',r.intent,'canRestore',r.intent='archive' and a.archived_at is not null,'finished',r.finished_at is not null,'manualChannels',r.manual_channels,
    'title',coalesce(nullif(w.title,''),rev.title),'locale',a.source_locale,'channels',coalesce((
      select jsonb_agg(jsonb_build_object('id',d.destination_id,'name',d.channel_name,'state',
        coalesce(d.removal_result,case when d.status='uncertain' then 'needs_verification' else 'pending' end))
        order by o.publication_version desc,d.channel_name)
      from public.buffer_destinations d join public.publication_outbox o using(event_id)
      where o.article_id=r.article_id and o.publication_version<=r.through_version and d.owner_id=r.owner_id and d.armed_at is not null
        and (public.buffer_removal_unresolved(d) or d.removal_result is not null)
    ),'[]'::jsonb))
  from public.article_removals r left join public.articles a on a.id=r.article_id
  left join public.article_working_drafts w on w.article_id=a.id
  left join public.article_heads h on h.article_id=a.id and h.locale=a.source_locale
  left join public.article_revisions rev on rev.id=h.revision_id
  where r.article_id=p_article_id and r.owner_id=auth.uid()
    and ((r.intent='archive' and a.archived_at is not null)
      or (r.intent='delete' and (r.finished_at is null or r.finished_at>now()-interval '7 days')))),
    (select jsonb_build_object('intent','archive','finished',false,'manualChannels','[]'::jsonb,'channels','[]'::jsonb,
      'title',coalesce(nullif(w.title,''),rev.title),'locale',a.source_locale,'receiptsUnavailable',true)
      from public.articles a
      left join public.article_working_drafts w on w.article_id=a.id
      left join public.article_heads h on h.article_id=a.id and h.locale=a.source_locale
      left join public.article_revisions rev on rev.id=h.revision_id
      where a.id=p_article_id and a.owner_id=auth.uid() and a.archived_at is not null));
$$;

create or replace function public.retry_article_removal(p_article_id uuid) returns void
language plpgsql security definer set search_path='' as $$
declare r public.article_removals;
begin
  select * into r from public.article_removals where article_id=p_article_id and owner_id=auth.uid()
    and finished_at is null and (lease_until is null or lease_until<=clock_timestamp()) for update;
  if not found then return; end if;
  update public.buffer_destinations d set removal_checked_at=null
    from public.publication_outbox o where d.event_id=o.event_id and o.article_id=r.article_id
      and o.publication_version<=r.through_version and d.owner_id=r.owner_id
      and public.buffer_removal_unresolved(d);
  update public.article_removals set next_check=clock_timestamp() where article_id=r.article_id;
end;
$$;

commit;
