-- The singleton remains the public release; neither migration nor status writes it.
revoke insert, update, delete, truncate on public.site_settings from public, anon, authenticated;
drop policy "owner inserts profile" on public.site_settings;
drop policy "owner updates profile" on public.site_settings;

create table public.settings_drafts (
  owner_id uuid not null references public.owners(user_id) on delete cascade,
  section text not null check (section in ('profile','identity')),
  revision integer not null default 0 check (revision >= 0),
  -- Requests bind the localized pair, not unrelated contact/branding edits.
  localized_revision integer not null default 0 check (localized_revision >= 0),
  applied_from_revision integer,
  source_locale text not null default 'pt' check (source_locale in ('pt','en')),
  source_version integer not null default 0 check (source_version >= 0),
  translation_source_version integer default 0,
  reviewed_revision integer,
  localized jsonb not null,
  shared jsonb not null,
  published_localized jsonb not null,
  published_shared jsonb not null,
  published_source_version integer not null default 0,
  active_request_id uuid,
  primary key(owner_id,section),
  foreign key (active_request_id,owner_id) references public.content_translation_requests(id,owner_id)
    on delete set null (active_request_id)
);
create table public.settings_translation_history (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null,
  section text not null,
  locale text not null check (locale in ('pt','en')),
  content jsonb not null,
  created_at timestamptz not null default now(),
  foreign key (owner_id,section) references public.settings_drafts(owner_id,section) on delete cascade
);
create index settings_translation_history_owner_section
  on public.settings_translation_history(owner_id,section,created_at desc,id desc);
alter table public.settings_drafts enable row level security;
alter table public.settings_translation_history enable row level security;
revoke all on public.settings_drafts,public.settings_translation_history from public,anon,authenticated,service_role;
grant select on public.settings_drafts to authenticated;
create policy "owner reads own settings draft" on public.settings_drafts for select to authenticated
  using (owner_id=auth.uid() and exists(select 1 from public.owners where user_id=auth.uid()));

-- Preserve exact historical strings on reads; normalize only newly submitted values.
create function public.settings_public_section(p_section text)
returns jsonb language sql stable set search_path = '' as $$
  select case p_section when 'profile' then jsonb_build_object(
    'localized',jsonb_build_object(
      'pt',jsonb_build_object('title',coalesce(s.title_pt,'Caderno técnico'),'bio',coalesce(s.bio_pt,'')),
      'en',jsonb_build_object('title',coalesce(s.title_en,'Technical notebook'),'bio',coalesce(s.bio_en,''))),
    'shared',jsonb_build_object('github_url',coalesce(s.github_url,''),'linkedin_url',coalesce(s.linkedin_url,'')))
  else jsonb_build_object(
    'localized',jsonb_build_object('pt',jsonb_build_object('slogan',coalesce(s.slogan_pt,'Engenharia na fronteira.')),
      'en',jsonb_build_object('slogan',coalesce(s.slogan_en,'Engineering at the frontier.'))),
    'shared',jsonb_build_object('site_title',coalesce(s.site_title,'readline'),'browser_title',coalesce(s.browser_title,'Readline')))
  end from (select true as singleton) seed left join public.site_settings s using (singleton);
$$;
create function public.settings_clean(p_section text,p_value jsonb,p_shared boolean)
returns jsonb language plpgsql immutable set search_path = '' as $$
declare
  v_fields text[];
  v_field text;
  v_text text;
  v_limit integer;
  v_clean jsonb := '{}';
begin
  v_fields := case
    when p_section='profile' and p_shared then array['github_url','linkedin_url']
    when p_section='profile' then array['title','bio']
    when p_shared then array['site_title','browser_title']
    else array['slogan'] end;
  if jsonb_typeof(p_value) is distinct from 'object' or p_value - v_fields <> '{}' then
    raise exception using errcode='22023', message='INVALID_SETTINGS';
  end if;
  foreach v_field in array v_fields loop
    if jsonb_typeof(p_value->v_field) is distinct from 'string' then
      raise exception using errcode='22023', message='INVALID_SETTINGS';
    end if;
    v_text := regexp_replace(p_value->>v_field,'^[[:space:]]+|[[:space:]]+$','','g');
    if v_field='site_title' then
      v_text := regexp_replace(regexp_replace(v_text,'[.]$',''),'[[:space:]]+$','');
    end if;
    v_limit := case v_field when 'title' then 100 when 'bio' then 3000 when 'slogan' then 160
      when 'site_title' then 64 when 'browser_title' then 64 else 200 end;
    if length(v_text)>v_limit
      or (v_field in ('title','slogan','site_title','browser_title') and v_text='')
      or (v_field in ('slogan','site_title','browser_title') and v_text ~ '[\r\n]')
      or (v_field='github_url' and v_text<>'' and v_text !~ '^https://github[.]com/[A-Za-z0-9-]+/?$')
      or (v_field='linkedin_url' and v_text<>'' and v_text !~ '^https://(www[.])?linkedin[.]com/in/[A-Za-z0-9_%.-]+/?$') then
      raise exception using errcode='22023', message='INVALID_SETTINGS';
    end if;
    v_clean := v_clean || jsonb_build_object(v_field,v_text);
  end loop;
  return v_clean;
end;
$$;

create function public.change_settings_draft(p_section text,p_action text,p_revision integer,
  p_content jsonb default null,p_source_locale text default null,p_request_id uuid default null,
  p_replace_target boolean default false)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  d public.settings_drafts;
  req public.content_translation_requests;
  v_owner uuid := auth.uid();
  v_public jsonb;
  v_target text;
  v_localized jsonb;
  v_shared jsonb;
  v_direction text;
  v_version integer;
  v_translation integer;
  v_ready boolean;
  v_status text;
  v_job_status text;
  v_error text;
  v_candidate jsonb;
  v_active_id uuid;
  v_localized_changed boolean;
begin
  if v_owner is null or not exists(select 1 from public.owners where user_id=v_owner) then
    raise exception using errcode='42501', message='UNAUTHORIZED';
  end if;
  if p_section is null or p_section not in ('profile','identity') or p_action is null or p_action not in
    ('status','save_source','promote','prepare','apply_candidate','save_target','review','publish','save_shared') then
    raise exception using errcode='22023', message='INVALID_ACTION';
  end if;

  if p_action='status' then
    select * into d from public.settings_drafts where owner_id=v_owner and section=p_section;
    if not found then
      v_public := public.settings_public_section(p_section);
      d.revision := 0;
      d.localized_revision := 0;
      d.source_locale := 'pt';
      d.source_version := 0;
      d.translation_source_version := 0;
      d.published_source_version := 0;
      d.localized := v_public->'localized';
      d.shared := v_public->'shared';
      d.published_localized := d.localized;
      d.published_shared := d.shared;
    end if;
  else
    select * into d from public.settings_drafts where owner_id=v_owner and section=p_section for update;
    if not found then
      if p_revision is distinct from 0 then raise exception using errcode='PT409', message='STALE'; end if;
      v_public := public.settings_public_section(p_section);
      insert into public.settings_drafts(owner_id,section,localized,shared,published_localized,published_shared)
        values(v_owner,p_section,v_public->'localized',v_public->'shared',v_public->'localized',v_public->'shared')
        on conflict(owner_id,section) do nothing;
      select * into strict d from public.settings_drafts where owner_id=v_owner and section=p_section for update;
    end if;
  end if;

  v_target := case d.source_locale when 'pt' then 'en' else 'pt' end;
  v_ready := d.translation_source_version is not distinct from d.source_version;
  if p_action<>'status' and d.active_request_id is not null then
    select * into req from public.content_translation_requests where id=d.active_request_id and owner_id=v_owner
      and subject=p_section and invalidated_at is null and source_locale=d.source_locale
      and source_version=d.source_version and source=d.localized->d.source_locale for update;
  end if;

  if p_action='status' then
    null;
  elsif p_action='apply_candidate' and req.id=p_request_id and v_ready
    and d.localized_revision=req.expected_draft_revision+1
    and d.revision=d.applied_from_revision+1 and p_revision in (d.applied_from_revision,d.revision)
    and req.result is not null and public.settings_clean(p_section,req.result,false)=d.localized->v_target then
    -- Exact replay of an already applied candidate: no extra archive, review, or write.
    null;
  else
    if d.revision is distinct from p_revision then raise exception using errcode='PT409', message='STALE'; end if;
    v_localized := d.localized;
    v_shared := d.shared;
    v_direction := d.source_locale;
    v_version := d.source_version;
    v_translation := d.translation_source_version;
    if p_action='save_source' then
      if p_source_locale is distinct from d.source_locale or jsonb_typeof(p_content) is distinct from 'object'
        or p_content - array['localized','shared'] <> '{}' then
        raise exception using errcode='22023', message='INVALID_SETTINGS';
      end if;
      if p_content->'localized' is distinct from d.localized->d.source_locale then
        v_localized := jsonb_set(d.localized,array[d.source_locale],public.settings_clean(p_section,p_content->'localized',false));
      end if;
      if p_content ? 'shared' then
        -- Existing legacy shared values may survive unrelated localized saves.
        if p_content->'shared' is distinct from d.shared then
          v_shared := public.settings_clean(p_section,p_content->'shared',true);
        end if;
      end if;
      if v_localized is distinct from d.localized then
        v_version := v_version+1;
        v_translation := null;
      end if;
    elsif p_action='promote' then
      if p_source_locale is distinct from v_target then
        raise exception using errcode='22023', message='INVALID_SETTINGS';
      end if;
      v_direction := v_target;
      v_version := v_version+1;
      v_translation := null;
    elsif p_action='save_target' then
      if p_source_locale is distinct from v_target then raise exception using errcode='22023', message='INVALID_SETTINGS'; end if;
      v_localized := jsonb_set(d.localized,array[v_target],public.settings_clean(p_section,p_content,false));
      v_translation := d.source_version;
    elsif p_action='prepare' then
      if p_request_id is not null and p_request_id is distinct from req.id then
        raise exception using errcode='PT409', message='STALE';
      end if;
      if not v_ready then
        perform public.settings_clean(p_section,d.localized->d.source_locale,false);
        -- Settings always start from a real published/default opposite edition.
        if req.id is null and p_replace_target is true then
          d.active_request_id := public.create_content_translation_request(v_owner,p_section,d.source_locale,
            d.source_version,d.localized_revision,d.localized->d.source_locale);
          perform public.enqueue_content_translation(d.active_request_id);
          update public.settings_drafts set active_request_id=d.active_request_id where owner_id=v_owner and section=p_section;
        elsif req.id is not null and p_request_id=req.id and req.expected_draft_revision=d.localized_revision then
          perform public.enqueue_content_translation(req.id);
        end if;
      end if;
    elsif p_action='apply_candidate' then
      if req.id is null or p_request_id is distinct from req.id or req.expected_draft_revision is distinct from d.localized_revision
        or req.result is null then
        raise exception using errcode='PT409', message='STALE';
      end if;
      v_localized := jsonb_set(d.localized,array[v_target],public.settings_clean(p_section,req.result,false));
      v_translation := d.source_version;
    elsif p_action in ('review','publish','save_shared') then
      if p_action='save_shared' then
        v_shared := public.settings_clean(p_section,p_content,true);
        if d.localized is distinct from d.published_localized or d.source_version is distinct from d.published_source_version
          or not v_ready then
          raise exception using errcode='22023', message='REVIEW_REQUIRED';
        end if;
      elsif not v_ready or (p_action='publish' and d.reviewed_revision is distinct from d.revision) then
        raise exception using errcode='22023', message='REVIEW_REQUIRED';
      end if;
      if p_action='review' then
        perform public.settings_clean(p_section,d.localized->'pt',false);
        perform public.settings_clean(p_section,d.localized->'en',false);
        update public.settings_drafts set reviewed_revision=revision where owner_id=v_owner and section=p_section returning * into d;
      else
        -- Section-level fencing also serializes different provisioned owners
        -- for this section. The singleton upsert only writes this section's
        -- columns, so competing profile and identity releases never clobber.
        perform pg_advisory_xact_lock(hashtextextended('readline:settings:'||p_section,0));
        v_public := public.settings_public_section(p_section);
        if v_public->'localized' is distinct from d.published_localized
          or v_public->'shared' is distinct from d.published_shared then
          raise exception using errcode='PT409', message='STALE';
        end if;
        if p_action='save_shared' then
          if p_section='profile' then
            insert into public.site_settings(singleton,github_url,linkedin_url)
              values(true,v_shared->>'github_url',v_shared->>'linkedin_url')
              on conflict(singleton) do update set github_url=excluded.github_url,linkedin_url=excluded.linkedin_url;
          else
            insert into public.site_settings(singleton,site_title,browser_title)
              values(true,v_shared->>'site_title',v_shared->>'browser_title')
              on conflict(singleton) do update set site_title=excluded.site_title,browser_title=excluded.browser_title;
          end if;
          update public.settings_drafts set shared=v_shared,published_shared=v_shared,
            revision=revision+case when shared is distinct from v_shared then 1 else 0 end,
            reviewed_revision=case when shared is distinct from v_shared then null else reviewed_revision end,
            applied_from_revision=case when shared is distinct from v_shared then null else applied_from_revision end
            where owner_id=v_owner and section=p_section returning * into d;
        else
          if p_section='profile' then
            insert into public.site_settings(singleton,title_pt,title_en,bio_pt,bio_en,github_url,linkedin_url)
              values(true,d.localized->'pt'->>'title',d.localized->'en'->>'title',d.localized->'pt'->>'bio',
                d.localized->'en'->>'bio',d.shared->>'github_url',d.shared->>'linkedin_url')
              on conflict(singleton) do update set title_pt=excluded.title_pt,title_en=excluded.title_en,
                bio_pt=excluded.bio_pt,bio_en=excluded.bio_en,github_url=excluded.github_url,linkedin_url=excluded.linkedin_url;
          else
            insert into public.site_settings(singleton,slogan_pt,slogan_en,site_title,browser_title)
              values(true,d.localized->'pt'->>'slogan',d.localized->'en'->>'slogan',d.shared->>'site_title',d.shared->>'browser_title')
              on conflict(singleton) do update set slogan_pt=excluded.slogan_pt,slogan_en=excluded.slogan_en,
                site_title=excluded.site_title,browser_title=excluded.browser_title;
          end if;
          update public.settings_drafts set published_localized=localized,published_shared=shared,published_source_version=source_version
            where owner_id=v_owner and section=p_section returning * into d;
        end if;
      end if;
    end if;

    v_localized_changed := v_localized is distinct from d.localized or v_direction is distinct from d.source_locale
      or v_version is distinct from d.source_version or v_translation is distinct from d.translation_source_version
      or p_action='apply_candidate';
    if p_action in ('save_source','save_target','promote','apply_candidate')
      and (v_localized_changed or v_shared is distinct from d.shared) then
      if p_action in ('save_target','apply_candidate') and (d.localized->v_target) is distinct from (v_localized->v_target) then
        insert into public.settings_translation_history(owner_id,section,locale,content)
          values(v_owner,p_section,v_target,d.localized->v_target);
      end if;
      if v_localized_changed and p_action<>'apply_candidate' then
        perform public.invalidate_content_translation(v_owner,p_section);
        d.active_request_id := null;
      end if;
      update public.settings_drafts set localized=v_localized,shared=v_shared,source_locale=v_direction,
        source_version=v_version,translation_source_version=v_translation,active_request_id=d.active_request_id,
        localized_revision=localized_revision+case when v_localized_changed then 1 else 0 end,
        applied_from_revision=case when p_action='apply_candidate' then revision else null end,
        revision=revision+1,reviewed_revision=null
        where owner_id=v_owner and section=p_section returning * into d;
    end if;
  end if;

  v_ready := d.translation_source_version is not distinct from d.source_version;
  -- Take the request/result and latest worker state in one MVCC snapshot.
  -- A polling call cannot mix the request before finish with the job after it.
  select tr.id,tr.result,j.status,j.error_code into v_active_id,v_candidate,v_job_status,v_error
  from public.content_translation_requests tr
  left join lateral (
    select status,error_code from public.jobs
    where content_request_id=tr.id and owner_id=tr.owner_id
    order by (status in ('queued','running')) desc,created_at desc,id desc limit 1
  ) j on true
  where tr.id=d.active_request_id and tr.owner_id=v_owner and tr.subject=p_section and tr.invalidated_at is null
    and tr.source_locale=d.source_locale and tr.source_version=d.source_version and tr.source=d.localized->d.source_locale
    and (tr.expected_draft_revision=d.localized_revision
      or (v_ready and tr.expected_draft_revision+1=d.localized_revision));
  if v_ready then
    v_status := 'ready';
    v_candidate := null;
  elsif v_active_id is not null then
    v_status := case when v_candidate is not null then 'ready'
      when v_job_status in ('queued','running') then v_job_status else 'failed' end;
  else
    v_status := 'needs_confirmation';
  end if;
  return jsonb_build_object('section',p_section,'revision',d.revision,'sourceLocale',d.source_locale,
    'sourceVersion',d.source_version,'translationSourceVersion',d.translation_source_version,
    'localized',d.localized,'shared',d.shared,'activeRequestId',v_active_id,
    'preparationStatus',v_status,'preparedCandidate',v_candidate,
    'preparationError',case when v_error in ('AI_DISABLED','BUDGET_EXCEEDED','AI_TEMPORARY','AI_TRANSLATION_FAILED') then v_error else null end,
    'reviewed',v_ready and d.reviewed_revision is not distinct from d.revision,
    'localizedIsPublic',d.localized=d.published_localized and d.source_version=d.published_source_version and v_ready,
    'isPublished',d.localized=d.published_localized and d.shared=d.published_shared
      and d.source_version=d.published_source_version and v_ready,
    'history',(select coalesce(jsonb_agg(jsonb_build_object('id',h.id,'locale',h.locale,'content',h.content,
      'createdAt',h.created_at) order by h.created_at desc,h.id desc),'[]'::jsonb)
      from public.settings_translation_history h where h.owner_id=v_owner and h.section=p_section));
end;
$$;
revoke all on function public.settings_public_section(text),public.settings_clean(text,jsonb,boolean),
  public.change_settings_draft(text,text,integer,jsonb,text,uuid,boolean) from public,anon,authenticated,service_role;
grant execute on function public.change_settings_draft(text,text,integer,jsonb,text,uuid,boolean) to authenticated;
