-- Keep v4 and v5 compatible with an older Studio during rollout.
-- Existing sites retain the old label; new installations start with none.
begin;

alter table public.site_settings add column theme_line text not null default ''
  check (length(theme_line)<=160 and position(chr(10) in theme_line)=0 and position(chr(13) in theme_line)=0);

update public.site_settings
set theme_line = case when (select locale from public.site_interface_language where singleton) = 'en'
  then 'Software engineering / Artificial intelligence'
  else 'Engenharia de software / Inteligência artificial' end
where singleton;

create function public.read_settings_section_v6(p_section text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_state jsonb := public.read_settings_section_v5(p_section);
  v_theme_line text;
begin
  if p_section <> 'identity' then return v_state; end if;
  select theme_line into v_theme_line from public.site_settings where singleton;
  return jsonb_set(v_state,'{shared,theme_line}',to_jsonb(coalesce(v_theme_line,'')));
end;
$$;

create function public.save_settings_section_v6(p_section text,p_expected_revision integer,p_content jsonb,p_shared jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_owner uuid := auth.uid();
  v_state jsonb;
  v_public jsonb;
  v_snapshot jsonb;
  v_locale text;
  v_content jsonb;
  v_shared jsonb;
  v_footer text;
  v_theme_line text;
  v_revision integer;
  v_replay boolean;
  v_published boolean;
begin
  if v_owner is null or not exists(select 1 from public.owners where user_id=v_owner) then
    raise exception using errcode='42501', message='UNAUTHORIZED';
  end if;
  if p_section = 'profile' then
    return public.save_settings_section_v4(p_section,p_expected_revision,p_content,p_shared);
  end if;
  if p_section is distinct from 'identity' or p_expected_revision is null or p_expected_revision<0 then
    raise exception using errcode='22023', message='INVALID_SETTINGS';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('readline:settings:identity',0));
  v_state := public.read_settings_section_v6(p_section);
  v_revision := (v_state->>'revision')::integer;
  v_locale := v_state->>'sourceLocale';
  v_published := (v_state->>'isPublished')::boolean;
  v_replay := p_expected_revision <> v_revision;
  if v_replay and (p_expected_revision <> v_revision-1 or not v_published) then
    raise exception using errcode='PT409', message='STALE';
  end if;
  v_public := public.settings_public_section(p_section);
  begin
    if jsonb_typeof(p_shared) is distinct from 'object'
      or jsonb_typeof(p_shared->'footer_text') is distinct from 'string'
      or jsonb_typeof(p_shared->'theme_line') is distinct from 'string' then
      raise exception using errcode='22023', message='INVALID_SETTINGS';
    end if;
    v_footer := regexp_replace(p_shared->>'footer_text','^[[:space:]]+|[[:space:]]+$','','g');
    v_theme_line := regexp_replace(p_shared->>'theme_line','^[[:space:]]+|[[:space:]]+$','','g');
    if length(v_theme_line)>160 or position(chr(10) in v_theme_line)>0 or position(chr(13) in v_theme_line)>0
      or length(v_footer)>160 or v_footer ~ E'[\r\n]' then
      raise exception using errcode='22023', message='INVALID_SETTINGS';
    end if;
    v_content := public.settings_clean(p_section,p_content,false);
    v_shared := case when p_shared-'footer_text'-'theme_line'=(v_state->'shared')-'footer_text'-'theme_line'
      then p_shared-'footer_text'-'theme_line' else public.settings_clean(p_section,p_shared-'footer_text'-'theme_line',true) end;
    v_shared := v_shared || jsonb_build_object('footer_text',v_footer,'theme_line',v_theme_line);
  exception when sqlstate '22023' then
    if v_replay then raise exception using errcode='PT409', message='STALE'; end if;
    raise;
  end;
  if v_published and v_state->'content'=v_content and v_state->'shared'=v_shared then
    return v_state;
  end if;
  if v_replay then raise exception using errcode='PT409', message='STALE'; end if;

  if v_published then
    v_snapshot := jsonb_build_object('sourceLocale',v_locale,'content',v_state->'content','shared',v_state->'shared');
    insert into public.settings_drafts(owner_id,section,localized,shared,published_localized,published_shared)
      values(v_owner,p_section,v_public->'localized',v_public->'shared',v_public->'localized',v_public->'shared')
      on conflict(owner_id,section) do nothing;
    insert into public.settings_translation_history(owner_id,section,locale,content,snapshot,created_at)
      values(v_owner,p_section,v_locale,v_state->'content',v_snapshot,clock_timestamp());
  end if;

  insert into public.site_settings(singleton,site_title,browser_title,footer_text,theme_line,identity_source_locale,identity_canonical,identity_revision)
    values(true,v_shared->>'site_title',v_shared->>'browser_title',v_footer,v_theme_line,v_locale,v_content,v_revision+1)
    on conflict(singleton) do update set site_title=excluded.site_title,browser_title=excluded.browser_title,
      footer_text=excluded.footer_text,theme_line=excluded.theme_line,identity_source_locale=excluded.identity_source_locale,
      identity_canonical=excluded.identity_canonical,identity_revision=excluded.identity_revision;
  return public.read_settings_section_v6(p_section);
end;
$$;

revoke all on function public.read_settings_section_v6(text), public.save_settings_section_v6(text,integer,jsonb,jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.read_settings_section_v6(text), public.save_settings_section_v6(text,integer,jsonb,jsonb)
  to authenticated;
commit;
