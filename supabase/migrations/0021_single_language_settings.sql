-- An explicit v3 save adds one public original; all old locale columns and
-- private draft payloads stay in place. Each section has its own public CAS.
alter table public.site_settings
  add column profile_source_locale text check (profile_source_locale in ('pt','en')),
  add column profile_canonical jsonb,
  add column profile_revision integer not null default 0,
  add column identity_source_locale text check (identity_source_locale in ('pt','en')),
  add column identity_canonical jsonb,
  add column identity_revision integer not null default 0,
  add check ((profile_source_locale is null) = (profile_canonical is null)),
  add check ((identity_source_locale is null) = (identity_canonical is null));
alter table public.settings_translation_history add column snapshot jsonb;

revoke execute on function public.change_settings_draft(text,text,integer,jsonb,text,uuid,boolean)
  from public, anon, authenticated, service_role;
create or replace function public.create_content_translation_request(p_owner_id uuid,p_subject text,p_source_locale text,
  p_source_version integer,p_expected_revision integer,p_source jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
begin
  if p_subject='resume' then
    raise exception using errcode='22023', message='RESUME_TRANSLATION_RETIRED';
  elsif p_subject in ('profile','identity') then
    raise exception using errcode='22023', message='SETTINGS_TRANSLATION_RETIRED';
  end if;
  return public.create_content_translation_request_legacy(
    p_owner_id,p_subject,p_source_locale,p_source_version,p_expected_revision,p_source);
end;
$$;

do $$
declare r record;
begin
  for r in select distinct owner_id,subject from public.content_translation_requests
    where subject in ('profile','identity') and invalidated_at is null order by owner_id,subject
  loop
    perform public.invalidate_content_translation(r.owner_id,r.subject);
  end loop;
end;
$$;

create function public.read_settings_section_v3(p_section text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_owner uuid := auth.uid();
  d public.settings_drafts;
  s public.site_settings;
  v_public jsonb;
  v_locale text;
  v_alternate text;
  v_original jsonb;
  v_old_original jsonb;
  v_revision integer;
  v_localized jsonb;
  v_shared jsonb;
begin
  if v_owner is null or not exists(select 1 from public.owners where user_id=v_owner) then
    raise exception using errcode='42501', message='UNAUTHORIZED';
  end if;
  if p_section is null or p_section not in ('profile','identity') then
    raise exception using errcode='22023', message='INVALID_SETTINGS';
  end if;
  select * into s from public.site_settings where singleton;
  select * into d from public.settings_drafts where owner_id=v_owner and section=p_section;
  v_public := public.settings_public_section(p_section);
  if p_section='profile' then
    v_locale := s.profile_source_locale;
    v_original := s.profile_canonical;
    v_revision := s.profile_revision;
  else
    v_locale := s.identity_source_locale;
    v_original := s.identity_canonical;
    v_revision := s.identity_revision;
  end if;

  v_localized := coalesce(d.localized,v_public->'localized');
  if v_locale is null then
    v_locale := coalesce(d.source_locale,'pt');
    -- Keep the recorded original unless it is empty and the alternate has
    -- a meaningful value; do not substitute a stock translation for a draft.
    v_alternate := case v_locale when 'pt' then 'en' else 'pt' end;
    if coalesce(btrim(v_localized->v_locale->>(case p_section when 'profile' then 'title' else 'slogan' end)),'')=''
      and coalesce(btrim(v_localized->v_locale->>'bio'),'')=''
      and coalesce(btrim(v_localized->v_alternate->>(case p_section when 'profile' then 'title' else 'slogan' end)),'')<>'' then
      v_locale := v_alternate;
    end if;
    v_shared := coalesce(d.shared,v_public->'shared');
  else
    v_alternate := case v_locale when 'pt' then 'en' else 'pt' end;
    select h.content into v_old_original from public.settings_translation_history h
      where h.owner_id=v_owner and h.section=p_section and h.locale=v_alternate and h.snapshot->>'sourceLocale'=v_alternate
      order by h.created_at desc,h.id desc limit 1;
    v_localized := jsonb_set(v_localized,array[v_locale],v_original);
    if v_old_original is not null then
      v_localized := jsonb_set(v_localized,array[v_alternate],v_old_original);
    end if;
    v_shared := v_public->'shared';
  end if;
  return jsonb_build_object('section',p_section,'revision',coalesce(v_revision,0),'sourceLocale',v_locale,
    'localized',v_localized,'shared',v_shared,'isPublished',v_original is not null);
end;
$$;

create function public.save_settings_section_v3(p_section text,p_expected_revision integer,
  p_locale text,p_localized jsonb,p_shared jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_owner uuid := auth.uid();
  v_state jsonb;
  v_public jsonb;
  v_snapshot jsonb;
  v_before text;
  v_original jsonb;
  v_shared jsonb;
  v_revision integer;
  v_replay boolean;
  v_published boolean;
begin
  if v_owner is null or not exists(select 1 from public.owners where user_id=v_owner) then
    raise exception using errcode='42501', message='UNAUTHORIZED';
  end if;
  if p_section is null or p_section not in ('profile','identity') or p_locale is null or p_locale not in ('pt','en')
    or p_expected_revision is null or p_expected_revision < 0 then
    raise exception using errcode='22023', message='INVALID_SETTINGS';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('readline:settings:'||p_section,0));
  v_state := public.read_settings_section_v3(p_section);
  v_revision := (v_state->>'revision')::integer;
  v_before := v_state->>'sourceLocale';
  v_published := (v_state->>'isPublished')::boolean;
  v_replay := v_revision is distinct from p_expected_revision;
  -- Only the immediately preceding token can replay a committed save, and
  -- only while its exact normalized publication is still current.
  if v_replay and (p_expected_revision <> v_revision-1 or not v_published or p_locale <> v_before) then
    raise exception using errcode='PT409', message='STALE';
  end if;

  v_public := public.settings_public_section(p_section);
  begin
    v_original := public.settings_clean(p_section,p_localized,false);
    -- Legacy links/branding unchanged from the public snapshot can survive a
    -- localized edit, but unpublished or actually changed values are validated.
    v_shared := case when p_shared=v_public->'shared' then p_shared else public.settings_clean(p_section,p_shared,true) end;
  exception when sqlstate '22023' then
    if v_replay then raise exception using errcode='PT409', message='STALE'; end if;
    raise;
  end;

  if v_published then
    if v_before=p_locale and v_state->'localized'->p_locale=v_original and v_state->'shared'=v_shared then
      return v_state;
    end if;
    if v_replay then raise exception using errcode='PT409', message='STALE'; end if;
    v_snapshot := jsonb_build_object('sourceLocale',v_before,'content',v_state->'localized'->v_before,'shared',v_state->'shared');
  else
    v_snapshot := v_public;
  end if;

  -- History already has a private owner/section FK and is part of the
  -- supported backup format. Seed only a genuinely missing legacy draft.
  insert into public.settings_drafts(owner_id,section,localized,shared,published_localized,published_shared)
    values(v_owner,p_section,v_public->'localized',v_public->'shared',v_public->'localized',v_public->'shared')
    on conflict(owner_id,section) do nothing;
  insert into public.settings_translation_history(owner_id,section,locale,content,snapshot,created_at)
    values(v_owner,p_section,v_before,v_state->'localized'->v_before,v_snapshot,clock_timestamp());

  if p_section='profile' then
    insert into public.site_settings(singleton,github_url,linkedin_url,profile_source_locale,profile_canonical,profile_revision)
      values(true,v_shared->>'github_url',v_shared->>'linkedin_url',p_locale,v_original,v_revision+1)
      on conflict(singleton) do update set github_url=excluded.github_url,linkedin_url=excluded.linkedin_url,
        profile_source_locale=excluded.profile_source_locale,profile_canonical=excluded.profile_canonical,profile_revision=excluded.profile_revision;
  else
    insert into public.site_settings(singleton,site_title,browser_title,identity_source_locale,identity_canonical,identity_revision)
      values(true,v_shared->>'site_title',v_shared->>'browser_title',p_locale,v_original,v_revision+1)
      on conflict(singleton) do update set site_title=excluded.site_title,browser_title=excluded.browser_title,
        identity_source_locale=excluded.identity_source_locale,identity_canonical=excluded.identity_canonical,identity_revision=excluded.identity_revision;
  end if;
  return public.read_settings_section_v3(p_section);
end;
$$;

-- Secondary private recovery API; not part of the normal Studio editor.
create function public.read_settings_history_v3(p_section text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_owner uuid := auth.uid();
begin
  if v_owner is null or not exists(select 1 from public.owners where user_id=v_owner) then
    raise exception using errcode='42501', message='UNAUTHORIZED';
  end if;
  if p_section is null or p_section not in ('profile','identity') then
    raise exception using errcode='22023', message='INVALID_SETTINGS';
  end if;
  return jsonb_build_object(
    'legacyDraft',(select to_jsonb(d) from public.settings_drafts d where owner_id=v_owner and section=p_section),
    'history',(select coalesce(jsonb_agg(to_jsonb(h) order by h.created_at desc,h.id desc),'[]'::jsonb)
      from public.settings_translation_history h where h.owner_id=v_owner and h.section=p_section),
    'requests',(select coalesce(jsonb_agg(to_jsonb(r) order by r.created_at desc,r.id desc),'[]'::jsonb)
      from public.content_translation_requests r where r.owner_id=v_owner and r.subject=p_section));
end;
$$;

revoke all on function public.read_settings_section_v3(text),public.save_settings_section_v3(text,integer,text,jsonb,jsonb),
  public.read_settings_history_v3(text) from public,anon,authenticated,service_role;
grant execute on function public.read_settings_section_v3(text),public.save_settings_section_v3(text,integer,text,jsonb,jsonb),
  public.read_settings_history_v3(text) to authenticated;
