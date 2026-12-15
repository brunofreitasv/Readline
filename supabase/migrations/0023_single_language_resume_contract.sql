-- Draft-only migration, atomic even when sent one statement at a time.
begin;
lock table public.resume_draft in access exclusive mode;
revoke all on function public.change_resume_v3(text,integer,jsonb,text,timestamptz)
  from public, anon, authenticated, service_role;

-- Keep original content bytes in the existing private column for archival
-- COPY compatibility. Only canonical_content is writable by the new RPC.
alter table public.resume_draft
  add column canonical_content jsonb not null default (public.empty_resume()->'en');
comment on column public.resume_draft.content is 'Frozen legacy PT/EN draft archive. Not editable or public.';
comment on column public.resume_draft.canonical_content is 'The single editable résumé draft payload.';

-- Valid text entered anywhere in the draft matters, including organization,
-- date or skill text when an otherwise incomplete entry cannot yet publish.
-- Empty scaffolds and whitespace alone must not outvote useful text.
create function public.resume_draft_has_meaningful_content(p_content jsonb)
returns boolean language sql immutable set search_path = '' as $$
  select exists (
    select 1 from jsonb_path_query(p_content,'strict $.** ? (@.type() == "string")') as s(value)
    where (s.value #>> '{}') ~ '[^[:space:]]'
  );
$$;
revoke all on function public.resume_draft_has_meaningful_content(jsonb) from public, anon, authenticated, service_role;

-- For transition from a pre-0023 snapshot only. A restore of a newer archive
-- must use the included canonical_content, never rebuild it from legacy data.
-- No release row is read, republished or rewritten here.
create function public.initialize_canonical_resume_draft()
returns void language plpgsql set search_path = '' as $$
declare
  d public.resume_draft;
  v_locale text;
  v_other text;
  v_value jsonb;
  v_changed boolean;
begin
  select * into strict d from public.resume_draft where singleton for update;
  v_other := case d.source_locale when 'pt' then 'en' else 'pt' end;
  v_locale := case
    when public.resume_valid(jsonb_build_object('pt',d.content->d.source_locale,'en',d.content->d.source_locale),false)
      and public.resume_draft_has_meaningful_content(d.content->d.source_locale) then d.source_locale
    when public.resume_valid(jsonb_build_object('pt',d.content->v_other,'en',d.content->v_other),false)
      and public.resume_draft_has_meaningful_content(d.content->v_other) then v_other
    else 'en' end;
  v_value := case
    when public.resume_valid(jsonb_build_object('pt',d.content->v_locale,'en',d.content->v_locale),false)
      and public.resume_draft_has_meaningful_content(d.content->v_locale) then d.content->v_locale
    else public.empty_resume()->'en' end;
  -- The v1 draft API allowed experience rows without a start month. Seed
  -- the current editor's blank date field without editing the archived bytes.
  v_value := jsonb_set(v_value,array['experience'],(
    select coalesce(jsonb_agg(case when e.entry ? 'start' then e.entry
      else e.entry || '{"start":""}'::jsonb end order by e.n),'[]'::jsonb)
    from jsonb_array_elements(v_value->'experience') with ordinality e(entry,n)
  ));
  v_changed := v_locale is distinct from d.source_locale or v_value is distinct from (d.content->d.source_locale);
  update public.resume_draft set canonical_content=v_value, source_locale=v_locale,
    revision=revision+case when v_changed then 1 else 0 end,
    source_version=source_version+case when v_changed then 1 else 0 end,
    portuguese_revision=portuguese_revision+case
      when v_locale='pt' and v_value is distinct from (d.content->'pt') then 1 else 0 end,
    reviewed_revision=case when v_changed then null else reviewed_revision end,
    reviewed_portuguese_revision=case when v_changed then null else reviewed_portuguese_revision end,
    reviewed_source_version=case when v_changed then null else reviewed_source_version end,
    translation_source_version=case when v_changed then null else translation_source_version end
    where singleton;
end;
$$;
revoke all on function public.initialize_canonical_resume_draft() from public, anon, authenticated, service_role;
select public.initialize_canonical_resume_draft();

create function public.change_resume_v4(p_action text,p_revision integer default null,
  p_content jsonb default null,p_release_published_at timestamptz default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  d public.resume_draft;
  r public.resume_release;
  v_owner uuid := auth.uid();
  v_empty jsonb := public.empty_resume()->'en';
  v_content jsonb;
begin
  if v_owner is null or not exists (select 1 from public.owners where user_id=v_owner) then
    raise exception using errcode='42501', message='UNAUTHORIZED';
  end if;
  if p_action is null or p_action not in ('status','save','publish','discard','withdraw') then
    raise exception using errcode='22023', message='INVALID_ACTION';
  end if;
  if ((p_action='status') is distinct from (p_revision is null))
    or p_revision < 0
    or ((p_action='save') is distinct from (p_content is not null))
    or ((p_action='withdraw') is distinct from (p_release_published_at is not null)) then
    raise exception using errcode='22023', message='INVALID_RESUME';
  end if;

  if p_action='status' then
    select * into strict d from public.resume_draft where singleton;
  else
    select * into strict d from public.resume_draft where singleton for update;
  end if;
  select * into r from public.resume_release where singleton;
  v_content := d.canonical_content;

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
      if not public.content_translation_source_valid('resume',p_content) then
        raise exception using errcode='22023', message='INVALID_RESUME';
      end if;
      v_content := p_content;
    elsif p_action='discard' then
      v_content := v_empty;
    elsif p_action='publish' then
      if r.source_revision=d.revision and r.withdrawn_at is not null then
        raise exception using errcode='22023', message='WITHDRAWN';
      end if;
      if not public.resume_valid(jsonb_build_object('pt',d.canonical_content,'en',d.canonical_content),true) then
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
        values (true,jsonb_build_object(d.source_locale,d.canonical_content),d.revision,d.portuguese_revision,
          d.source_locale,d.source_version,
          greatest(clock_timestamp(),r.published_at+interval '1 microsecond'),null,true)
        on conflict (singleton) do update set content=excluded.content,source_revision=excluded.source_revision,
          portuguese_revision=excluded.portuguese_revision,source_locale=excluded.source_locale,
          source_version=excluded.source_version,published_at=excluded.published_at,withdrawn_at=null,canonical_only=true
        returning * into r;
      end if;
    end if;

    if v_content is distinct from d.canonical_content
        or (p_action='save' and r.source_revision=d.revision and r.withdrawn_at is not null) then
      if p_action='discard' and d.canonical_content <> v_empty then
        insert into public.resume_translation_history(owner_id,locale,content)
          values (v_owner,d.source_locale,d.canonical_content);
      end if;
      update public.resume_draft set canonical_content=v_content,source_version=source_version+1,
        revision=revision+1,updated_at=now(),
        portuguese_revision=portuguese_revision+case when d.source_locale='pt' and canonical_content is distinct from v_content then 1 else 0 end,
        reviewed_revision=null,reviewed_portuguese_revision=null,reviewed_source_version=null,translation_source_version=null
        where singleton returning * into d;
    end if;
  end if;

  return jsonb_build_object('content',d.canonical_content,'revision',d.revision,'sourceLocale',d.source_locale,
    'legacyDrafts',d.content,
    'history',(select coalesce(jsonb_agg(jsonb_build_object('id',h.id,'locale',h.locale,'content',h.content,
      'createdAt',h.created_at) order by h.created_at desc,h.id desc),'[]'::jsonb)
      from public.resume_translation_history h where h.owner_id=v_owner),
    'release',case when r.source_revision is not null then jsonb_build_object('revision',r.source_revision,
      'sourceLocale',r.source_locale,'canonicalOnly',r.canonical_only,
      'publishedAt',r.published_at,'withdrawnAt',r.withdrawn_at,'content',r.content) else null end);
end;
$$;
revoke all on function public.change_resume_v4(text,integer,jsonb,timestamptz) from public, anon, authenticated, service_role;
grant execute on function public.change_resume_v4(text,integer,jsonb,timestamptz) to authenticated;

commit;
