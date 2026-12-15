-- Keep the lock, backfill, old RPC retirement and new RPC creation in one
-- explicit transaction even when the CLI executes individual statements.
begin;

-- Preserve both legacy draft payloads and the frozen public pair. Carry a
-- separate flag so readers can distinguish a real bilingual snapshot from
-- a canonical release; a new release never includes the private alternate.
lock table public.resume_draft in access exclusive mode;
alter table public.resume_release add column canonical_only boolean not null default false;
alter table public.resume_draft alter column source_locale set default 'en';

-- Migrate a genuinely empty starting draft to English. Never select an empty
-- English draft over existing Portuguese text (or the reverse).
update public.resume_draft d
set source_locale = case
  when d.content->'pt' <> public.empty_resume()->'pt' then 'pt'
  else 'en'
end
where d.content->d.source_locale = public.empty_resume()->d.source_locale
  and (d.content <> public.empty_resume() or not exists (select 1 from public.resume_release where singleton));

revoke all on function public.change_resume(text,integer,jsonb),
  public.change_resume_v2(text,integer,jsonb,text,uuid,boolean) from public, anon, authenticated, service_role;

-- Use the existing cancellation boundary: only retired résumé jobs lose
-- leases, and an in-flight reservation stays accounted for as uncertain.
do $$
declare v_owner uuid;
begin
  for v_owner in select distinct owner_id from public.content_translation_requests where subject='resume' and invalidated_at is null
  loop
    perform public.invalidate_content_translation(v_owner, 'resume');
  end loop;
end;
$$;
-- Keep importing older archives possible. Fence runtime request creation
-- at the trusted entry point instead of rejecting historical rows on COPY.
alter function public.create_content_translation_request(uuid,text,text,integer,integer,jsonb)
  rename to create_content_translation_request_legacy;
revoke execute on function public.create_content_translation_request_legacy(uuid,text,text,integer,integer,jsonb)
  from public, anon, authenticated, service_role;
create function public.create_content_translation_request(p_owner_id uuid,p_subject text,p_source_locale text,
  p_source_version integer,p_expected_revision integer,p_source jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
begin
  if p_subject='resume' then
    raise exception using errcode='22023', message='RESUME_TRANSLATION_RETIRED';
  end if;
  return public.create_content_translation_request_legacy(
    p_owner_id,p_subject,p_source_locale,p_source_version,p_expected_revision,p_source);
end;
$$;
revoke all on function public.create_content_translation_request(uuid,text,text,integer,integer,jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.create_content_translation_request(uuid,text,text,integer,integer,jsonb) to service_role;
update public.resume_draft set active_request_id=null where active_request_id is not null;

create function public.change_resume_v3(p_action text,p_revision integer default null,
  p_content jsonb default null,p_locale text default null,p_release_published_at timestamptz default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  d public.resume_draft;
  r public.resume_release;
  v_owner uuid := auth.uid();
  v_empty jsonb := public.empty_resume()->'en';
  v_direction text;
  v_content jsonb;
  v_alternate text;
begin
  if v_owner is null or not exists (select 1 from public.owners where user_id=v_owner) then
    raise exception using errcode='42501', message='UNAUTHORIZED';
  end if;
  if p_action is null or p_action not in ('status','save','publish','discard','withdraw','choose_language') then
    raise exception using errcode='22023', message='INVALID_ACTION';
  end if;
  if (p_action <> 'status' and (p_revision is null or p_revision < 0))
    or (p_action in ('save','choose_language') and (p_locale is null or p_locale not in ('pt','en')))
    or (p_action not in ('save','choose_language') and p_locale is not null)
    or (p_action <> 'save' and p_content is not null)
    or ((p_action='withdraw') is distinct from (p_release_published_at is not null)) then
    raise exception using errcode='22023', message='INVALID_RESUME';
  end if;

  if p_action='status' then
    select * into strict d from public.resume_draft where singleton;
  else
    select * into strict d from public.resume_draft where singleton for update;
  end if;
  select * into r from public.resume_release where singleton;
  v_direction := d.source_locale;
  v_content := d.content;

  if p_action='withdraw' then
    if r.source_revision is null or r.source_revision is distinct from p_revision
      or r.published_at is distinct from p_release_published_at then
      raise exception using errcode='PT409', message='STALE';
    end if;
    if r.withdrawn_at is null then
      update public.resume_release set withdrawn_at=greatest(clock_timestamp(),r.published_at)
        where singleton returning * into r;
    end if;
  elsif p_action <> 'status' then
    if d.revision is distinct from p_revision then
      raise exception using errcode='PT409', message='STALE';
    end if;
    if p_action='save' then
      if p_locale is distinct from d.source_locale or not public.content_translation_source_valid('resume',p_content) then
        raise exception using errcode='22023', message='INVALID_RESUME';
      end if;
      v_content := jsonb_set(d.content,array[d.source_locale],p_content);
    elsif p_action='choose_language' then
      v_direction := p_locale;
      if not public.content_translation_source_valid('resume',d.content->p_locale) then
        -- A legacy malformed alternate is not a valid editing buffer. Keep
        -- rejection explicit rather than modify or silently drop its text.
        raise exception using errcode='22023', message='INVALID_RESUME';
      end if;
    elsif p_action='discard' then
      v_content := jsonb_set(d.content,array[d.source_locale],v_empty);
    elsif p_action='publish' then
      if r.source_revision=d.revision and r.withdrawn_at is not null then
        raise exception using errcode='22023', message='WITHDRAWN';
      end if;
      if not public.resume_valid(jsonb_build_object('pt',d.content->d.source_locale,'en',d.content->d.source_locale),true) then
        raise exception using errcode='22023', message='INVALID_RESUME';
      end if;
      if r.source_revision is distinct from d.revision or not coalesce(r.canonical_only,false) then
        -- Keep the displaced public text independently of the mutable draft.
        insert into public.resume_translation_history(owner_id,locale,content,created_at)
          select v_owner, item.key, item.value, r.published_at
          from jsonb_each(r.content) item where item.key in ('pt','en') and item.value <> v_empty;
        insert into public.resume_release(singleton,content,source_revision,portuguese_revision,source_locale,
          source_version,published_at,withdrawn_at,canonical_only)
        -- Publishing over a legacy pair can keep the draft revision. Make
        -- the new release token advance even if timestamps would overlap.
        values (true,jsonb_build_object(d.source_locale,d.content->d.source_locale),d.revision,d.portuguese_revision,
          d.source_locale,d.source_version,
          greatest(clock_timestamp(),r.published_at+interval '1 microsecond'),null,true)
        on conflict (singleton) do update set content=excluded.content,source_revision=excluded.source_revision,
          portuguese_revision=excluded.portuguese_revision,source_locale=excluded.source_locale,
          source_version=excluded.source_version,published_at=excluded.published_at,withdrawn_at=null,canonical_only=true
        returning * into r;
      end if;
    end if;

    if v_content is distinct from d.content or v_direction is distinct from d.source_locale
        or (p_action='save' and r.source_revision=d.revision and r.withdrawn_at is not null) then
      if p_action in ('discard','choose_language') and d.content->d.source_locale <> v_empty then
        insert into public.resume_translation_history(owner_id,locale,content)
          values (v_owner,d.source_locale,d.content->d.source_locale);
      end if;
      update public.resume_draft set content=v_content,source_locale=v_direction,source_version=source_version+1,
        revision=revision+1,updated_at=now(),
        portuguese_revision=portuguese_revision+case when content->'pt' is distinct from v_content->'pt' then 1 else 0 end,
        reviewed_revision=null,reviewed_portuguese_revision=null,reviewed_source_version=null,translation_source_version=null
        where singleton returning * into d;
    end if;
  end if;

  v_alternate := case d.source_locale when 'pt' then 'en' else 'pt' end;
  return jsonb_build_object('content',d.content->d.source_locale,'revision',d.revision,'sourceLocale',d.source_locale,
    'alternate',case when d.content->v_alternate <> v_empty then
      jsonb_build_object('locale',v_alternate,'content',d.content->v_alternate) else null end,
    'history',(select coalesce(jsonb_agg(jsonb_build_object('id',h.id,'locale',h.locale,'content',h.content,
      'createdAt',h.created_at) order by h.created_at desc,h.id desc),'[]'::jsonb)
      from public.resume_translation_history h where h.owner_id=v_owner),
    'release',case when r.source_revision is not null then jsonb_build_object('revision',r.source_revision,
      'sourceLocale',r.source_locale,'canonicalOnly',r.canonical_only,
      'publishedAt',r.published_at,'withdrawnAt',r.withdrawn_at,'content',r.content) else null end);
end;
$$;
revoke all on function public.change_resume_v3(text,integer,jsonb,text,timestamptz) from public, anon, authenticated, service_role;
grant execute on function public.change_resume_v3(text,integer,jsonb,text,timestamptz) to authenticated;

commit;
