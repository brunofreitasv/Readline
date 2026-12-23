begin;

alter table public.buffer_destinations drop constraint buffer_destinations_removal_result_check,
  add constraint buffer_destinations_removal_result_check
  check (removal_result in ('pending','cancelled','manual_network_removal','needs_verification','verified_by_owner'));

create or replace function public.buffer_removal_unresolved(d public.buffer_destinations) returns boolean
language sql immutable set search_path='' as $$
  select d.armed_at is not null
    and d.removal_result is distinct from 'cancelled'
    and d.removal_result is distinct from 'manual_network_removal'
    and d.removal_result is distinct from 'verified_by_owner'
    and not (d.provider_post_id is null and d.error_code is not distinct from 'PROVIDER_REJECTED');
$$;

-- Missing receipt IDs, confirmed sends, or a publication in progress cannot be attested.
create function public.buffer_owner_can_confirm_absence(d public.buffer_destinations) returns boolean
language sql immutable set search_path='' as $$
  select d.removal_result='needs_verification' and d.armed_at is not null
    and d.provider_post_id is not null and d.sent_at is null
    and d.status not in ('armed','sending','sent')
    and d.provider_status not in ('sending','sent');
$$;
revoke all on function public.buffer_owner_can_confirm_absence(public.buffer_destinations)
  from public,anon,authenticated,service_role;

create function public.confirm_buffer_removal_absence(p_article_id uuid,p_destination_id uuid,p_post_id text)
returns boolean language plpgsql security definer set search_path='' as $$
declare v_owner uuid := auth.uid(); r public.article_removals;
begin
  if v_owner is null or not exists(select 1 from public.owners where user_id=v_owner)
    or not coalesce(public.buffer_valid_id(p_post_id),false) then return false; end if;

  -- Match the finalizer's lock order. Hold the removal row so no worker may claim it
  -- while we recheck the exact destination and record the owner's observation.
  perform 1 from public.articles where id=p_article_id and owner_id=v_owner
    and archived_at is not null and deleted_at is not null for update;
  if not found then return false; end if;

  select * into r from public.article_removals where article_id=p_article_id and owner_id=v_owner
    and intent='delete' and finished_at is null for update;
  if not found or r.lease_until>clock_timestamp() then return false; end if;

  update public.buffer_destinations d set removal_result='verified_by_owner',removal_checked_at=clock_timestamp(),
    reconcile_at=null,lease_token=null,lease_started_at=null,lease_until=null
    from public.publication_outbox o where d.event_id=o.event_id and o.article_id=p_article_id
      and o.publication_version<=r.through_version and d.owner_id=v_owner
      and d.destination_id=p_destination_id and d.provider_post_id=p_post_id
      and public.buffer_owner_can_confirm_absence(d)
      and (d.lease_until is null or d.lease_until<=clock_timestamp());
  if not found then return false; end if;

  -- Do not delete here. The ordinary worker finalizes only after all sends are resolved.
  update public.article_removals set next_check=clock_timestamp() where article_id=p_article_id;
  return true;
end;
$$;
revoke all on function public.confirm_buffer_removal_absence(uuid,uuid,text)
  from public,anon,authenticated,service_role;
grant execute on function public.confirm_buffer_removal_absence(uuid,uuid,text) to authenticated;

create or replace function public.owner_article_removal(p_article_id uuid) returns jsonb
language sql stable security definer set search_path='' as $$
  select coalesce((select jsonb_build_object('intent',r.intent,'canRestore',r.intent='archive' and a.archived_at is not null,'finished',r.finished_at is not null,'manualChannels',r.manual_channels,
    'title',coalesce(nullif(w.title,''),rev.title),'locale',a.source_locale,'channels',coalesce((
      select jsonb_agg(jsonb_build_object('id',d.destination_id,'name',d.channel_name,
        'publicationVersion',o.publication_version,'publishedAt',o.published_at,
        'verifiedAt',case when d.removal_result='verified_by_owner' then d.removal_checked_at end,
        'verificationPostId',case when r.intent='delete' and r.finished_at is null
          and a.archived_at is not null and a.deleted_at is not null
          and public.buffer_owner_can_confirm_absence(d) then d.provider_post_id end,'state',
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

commit;
