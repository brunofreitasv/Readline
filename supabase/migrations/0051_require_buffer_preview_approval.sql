begin;

-- Publish the blog independently. Both the attestation and v5 release read
-- this snapshot, so no channel is authorized for dispatch by blog publication.
create or replace function public.publication_effects_snapshot(p_owner_id uuid,p_article_id uuid,
  p_requires_approval boolean,p_runtime_mode text) returns jsonb
language sql stable set search_path = '' as $$
  with settings as (
    select * from public.buffer_settings where owner_id = p_owner_id
  ), destinations as (
    select coalesce(jsonb_agg(jsonb_build_object('channelId',c.channel_id,'name',c.name,'service',c.service,
      'effect','approve')
      order by c.channel_id), '[]'::jsonb) as channels
    from settings s join public.buffer_channels c on c.owner_id = s.owner_id
    where s.enabled and s.account_id is not null and s.organization_id is not null
      and s.mode = p_runtime_mode and c.selected
  )
  select jsonb_build_object(
    'token',encode(sha256(convert_to(jsonb_build_array(p_article_id,p_requires_approval,p_runtime_mode,
      coalesce(s.enabled,false),coalesce(s.generation,0),coalesce(s.mode,'draft'),
      s.account_id,s.organization_id,d.channels)::text,'UTF8')),'hex'),
    'accountId',s.account_id,'organizationId',s.organization_id,'generation',s.generation,'mode',s.mode,
    'channels',d.channels)
  from destinations d left join settings s on true;
$$;

-- Fence leases from the old automatic flow before they can arm a request.
-- Leave already armed requests and provider receipts exactly as they are.
alter table public.buffer_destinations disable trigger buffer_destination_immutable;
update public.buffer_destinations
  set requires_approval = true,
      status = case when status = 'ready' then 'awaiting_approval' else status end,
      attempts = case when status = 'ready' then 0 else attempts end,
      lease_token = null, lease_started_at = null, lease_until = null
  where not requires_approval and armed_at is null and provider_post_id is null
    and status in ('pending','generating','ready','error');
alter table public.buffer_destinations enable trigger buffer_destination_immutable;

commit;
