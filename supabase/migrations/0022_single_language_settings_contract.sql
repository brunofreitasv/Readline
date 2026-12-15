-- Keep legacy public and private values available as history; only the
-- canonical singleton fields are active. Do not create a singleton or publish
-- a private draft during migration. Serialize with old and new section saves.
begin;
select pg_advisory_xact_lock(hashtextextended('readline:settings:identity',0));
select pg_advisory_xact_lock(hashtextextended('readline:settings:profile',0));
lock table public.site_settings in share row exclusive mode;

-- Used by forward migration and privileged restore of pre-v4 backups.
create function public.promote_legacy_settings_v4()
returns void language sql set search_path = '' as $$
  update public.site_settings s
  set profile_source_locale = coalesce(s.profile_source_locale, choice.profile),
      profile_canonical = coalesce(s.profile_canonical, choice.profile_content),
      identity_source_locale = coalesce(s.identity_source_locale, choice.identity),
      identity_canonical = coalesce(s.identity_canonical, choice.identity_content)
  from (
    select case when old.profile = 'pt'
        then jsonb_build_object('title',old.title_pt,'bio',old.bio_pt)
        else jsonb_build_object('title',old.title_en,'bio',old.bio_en) end as profile_content,
      case when old.identity = 'pt'
        then jsonb_build_object('slogan',case when old.trimmed_slogan_pt=''
          then 'Engenharia na fronteira.' else old.slogan_pt end)
        else jsonb_build_object('slogan',old.slogan_en) end as identity_content,
      old.profile, old.identity
    from (
      -- A stock value from the non-null legacy schema is a placeholder,
      -- not a competing original. Match public section fallback/JS trim.
      select published.*, trimmed.slogan_pt as trimmed_slogan_pt,
        case when trimmed.bio_pt='' and trimmed.title_pt in ('','Caderno técnico')
          and (trimmed.bio_en<>'' or trimmed.title_en not in ('','Technical notebook'))
          then 'en' else 'pt' end as profile,
        case when trimmed.slogan_pt in ('','Engenharia na fronteira.')
          and trimmed.slogan_en not in ('','Engineering at the frontier.')
          then 'en' else 'pt' end as identity
      from public.site_settings published
      cross join (values (U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF')) ws(chars)
      cross join lateral (
        select btrim(published.title_pt,ws.chars) as title_pt,btrim(published.title_en,ws.chars) as title_en,
          btrim(published.bio_pt,ws.chars) as bio_pt,btrim(published.bio_en,ws.chars) as bio_en,
          btrim(published.slogan_pt,ws.chars) as slogan_pt,btrim(published.slogan_en,ws.chars) as slogan_en
      ) trimmed
      where published.singleton
    ) old
  ) choice
  where s.singleton and (s.profile_canonical is null or s.identity_canonical is null);
$$;
revoke all on function public.promote_legacy_settings_v4() from public, anon, authenticated, service_role;
select public.promote_legacy_settings_v4();

revoke all on function public.read_settings_section_v3(text),
  public.save_settings_section_v3(text,integer,text,jsonb,jsonb),
  public.read_settings_history_v3(text) from public, anon, authenticated, service_role;

create function public.read_settings_section_v4(p_section text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_owner uuid := auth.uid();
  s public.site_settings;
  v_public jsonb;
  v_locale text;
  v_content jsonb;
  v_revision integer;
begin
  if v_owner is null or not exists(select 1 from public.owners where user_id=v_owner) then
    raise exception using errcode='42501', message='UNAUTHORIZED';
  end if;
  if p_section is null or p_section not in ('profile','identity') then
    raise exception using errcode='22023', message='INVALID_SETTINGS';
  end if;

  select * into s from public.site_settings where singleton;
  v_public := public.settings_public_section(p_section);
  if p_section='profile' then
    v_locale := s.profile_source_locale;
    v_content := s.profile_canonical;
    v_revision := s.profile_revision;
  else
    v_locale := s.identity_source_locale;
    v_content := s.identity_canonical;
    v_revision := s.identity_revision;
  end if;
  return jsonb_build_object('section',p_section,'revision',coalesce(v_revision,0),
    'sourceLocale',coalesce(v_locale,'pt'),'content',coalesce(v_content,v_public->'localized'->'pt'),
    'shared',v_public->'shared','isPublished',v_content is not null);
end;
$$;

create function public.save_settings_section_v4(p_section text,p_expected_revision integer,p_content jsonb,p_shared jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_owner uuid := auth.uid();
  v_state jsonb;
  v_public jsonb;
  v_snapshot jsonb;
  v_locale text;
  v_content jsonb;
  v_shared jsonb;
  v_revision integer;
  v_replay boolean;
  v_published boolean;
begin
  if v_owner is null or not exists(select 1 from public.owners where user_id=v_owner) then
    raise exception using errcode='42501', message='UNAUTHORIZED';
  end if;
  if p_section is null or p_section not in ('profile','identity')
    or p_expected_revision is null or p_expected_revision < 0 then
    raise exception using errcode='22023', message='INVALID_SETTINGS';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('readline:settings:'||p_section,0));
  v_state := public.read_settings_section_v4(p_section);
  v_revision := (v_state->>'revision')::integer;
  v_locale := v_state->>'sourceLocale';
  v_published := (v_state->>'isPublished')::boolean;
  v_replay := p_expected_revision <> v_revision;
  -- A lost response may replay only the immediately preceding exact save.
  if v_replay and (p_expected_revision <> v_revision-1 or not v_published) then
    raise exception using errcode='PT409', message='STALE';
  end if;

  v_public := public.settings_public_section(p_section);
  begin
    v_content := public.settings_clean(p_section,p_content,false);
    -- Preserve unchanged legacy shared fields exactly.
    v_shared := case when p_shared=v_state->'shared' then p_shared else public.settings_clean(p_section,p_shared,true) end;
  exception when sqlstate '22023' then
    if v_replay then raise exception using errcode='PT409', message='STALE'; end if;
    raise;
  end;

  if v_published and v_state->'content'=v_content and v_state->'shared'=v_shared then
    return v_state;
  end if;
  if v_replay then raise exception using errcode='PT409', message='STALE'; end if;

  v_snapshot := jsonb_build_object('sourceLocale',v_locale,'content',v_state->'content','shared',v_state->'shared');
  -- Existing historical inputs remain immutable. Seed a missing parent row
  -- only to hold private snapshots of previously active publications.
  if v_published then
    insert into public.settings_drafts(owner_id,section,localized,shared,published_localized,published_shared)
      values(v_owner,p_section,v_public->'localized',v_public->'shared',v_public->'localized',v_public->'shared')
      on conflict(owner_id,section) do nothing;
    insert into public.settings_translation_history(owner_id,section,locale,content,snapshot,created_at)
      values(v_owner,p_section,v_locale,v_state->'content',v_snapshot,clock_timestamp());
  end if;

  if p_section='profile' then
    insert into public.site_settings(singleton,github_url,linkedin_url,profile_source_locale,profile_canonical,profile_revision)
      values(true,v_shared->>'github_url',v_shared->>'linkedin_url',v_locale,v_content,v_revision+1)
      on conflict(singleton) do update set github_url=excluded.github_url,linkedin_url=excluded.linkedin_url,
        profile_source_locale=excluded.profile_source_locale,profile_canonical=excluded.profile_canonical,profile_revision=excluded.profile_revision;
  else
    insert into public.site_settings(singleton,site_title,browser_title,identity_source_locale,identity_canonical,identity_revision)
      values(true,v_shared->>'site_title',v_shared->>'browser_title',v_locale,v_content,v_revision+1)
      on conflict(singleton) do update set site_title=excluded.site_title,browser_title=excluded.browser_title,
        identity_source_locale=excluded.identity_source_locale,identity_canonical=excluded.identity_canonical,identity_revision=excluded.identity_revision;
  end if;
  return public.read_settings_section_v4(p_section);
end;
$$;

-- Separate, owner-only recovery. The active read/save RPCs have no legacy
-- payload at all. The private recovery API cannot select or republish a version.
create function public.read_settings_recovery_v4(p_section text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_owner uuid := auth.uid();
begin
  if v_owner is null or not exists(select 1 from public.owners where user_id=v_owner) then
    raise exception using errcode='42501', message='UNAUTHORIZED';
  end if;
  if p_section is null or p_section not in ('profile','identity') then
    raise exception using errcode='22023', message='INVALID_SETTINGS';
  end if;
  return jsonb_build_object(
    'legacyPublished', case when exists(select 1 from public.site_settings where singleton)
      then public.settings_public_section(p_section)->'localized' else null end,
    'legacyDraft',(select jsonb_build_object('localized',d.localized,'shared',d.shared,
        'sourceLocale',d.source_locale) from public.settings_drafts d where d.owner_id=v_owner and d.section=p_section),
    'history',(select coalesce(jsonb_agg(jsonb_build_object('locale',h.locale,'content',h.content,
        'snapshot',h.snapshot,'savedAt',h.created_at) order by h.created_at desc,h.id desc),'[]'::jsonb)
      from public.settings_translation_history h where h.owner_id=v_owner and h.section=p_section));
end;
$$;

revoke all on function public.read_settings_section_v4(text), public.save_settings_section_v4(text,integer,jsonb,jsonb),
  public.read_settings_recovery_v4(text) from public, anon, authenticated, service_role;
grant execute on function public.read_settings_section_v4(text), public.save_settings_section_v4(text,integer,jsonb,jsonb),
  public.read_settings_recovery_v4(text) to authenticated;
commit;
