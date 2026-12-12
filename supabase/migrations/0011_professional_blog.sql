-- The archive reads the same active publication snapshots as article routes.
alter table public.publications add column summary text generated always as (
  left(trim(regexp_replace(regexp_replace(
    regexp_replace(body, '!\[[^]]*\]\([^)]+\)', '', 'g'),
    '\[([^]]+)\]\([^)]+\)', '\1', 'g'),
    '[[:space:]#*~_>]+', ' ', 'g')), 220)
) stored;

create index publications_archive_order_idx on public.publications (locale, published_at desc, id desc)
  where withdrawn_at is null;
create index publications_archive_tags_idx on public.publications using gin (tags)
  where withdrawn_at is null;

create function public.has_blog_project_tag(p_tags text[])
returns boolean language sql immutable strict set search_path = '' as $$
  select exists (
    select 1 from unnest(p_tags) tag
    where lower(btrim(tag)) in ('projeto','projetos','project','projects','portfolio')
  );
$$;
revoke all on function public.has_blog_project_tag(text[]) from public;
grant execute on function public.has_blog_project_tag(text[]) to anon, authenticated, service_role;

create index publications_project_article_idx on public.publications (article_id)
  where withdrawn_at is null and public.has_blog_project_tag(tags);

create function public.read_blog_archive(
  p_locale text, p_kind text, p_query text, p_tag text,
  p_offset integer, p_limit integer, p_topics boolean
) returns jsonb
language sql stable security invoker set search_path = '' as $$
  with archive as not materialized (
    select p.id, p.title, p.slug, p.published_at, p.tags, p.summary
    from public.publications p
    where p.locale = p_locale and p.withdrawn_at is null
      and p_kind in ('blog', 'projects')
      and (p_kind = 'projects') = exists (
        select 1 from public.publications tagged
        where tagged.article_id = p.article_id and tagged.withdrawn_at is null
          and public.has_blog_project_tag(tagged.tags)
      )
  ), page_window as (
    select *
    from archive a
    where (coalesce(p_tag, '') = '' or a.tags @> array[p_tag])
      and (coalesce(p_query, '') = ''
        or strpos(lower(a.title), lower(left(p_query, 100))) > 0
        or strpos(lower(a.summary), lower(left(p_query, 100))) > 0)
    order by a.published_at desc, a.id desc
    offset greatest(0, p_offset)
    limit least(greatest(1, p_limit), 24) + 1
  ), page as (
    select * from page_window
    order by published_at desc, id desc
    limit least(greatest(1, p_limit), 24)
  )
  select jsonb_build_object(
    'items', coalesce((select jsonb_agg(to_jsonb(page) order by published_at desc, id desc) from page), '[]'::jsonb),
    'hasMore', (select count(*) > least(greatest(1, p_limit), 24) from page_window),
    'topics', case when p_topics then coalesce((
      select jsonb_agg(topic order by topic)
      from (select distinct tag as topic from archive cross join lateral unnest(tags) tag where tag <> '') topics
    ), '[]'::jsonb) else '[]'::jsonb end
  );
$$;
revoke all on function public.read_blog_archive(text,text,text,text,integer,integer,boolean) from public;
grant execute on function public.read_blog_archive(text,text,text,text,integer,integer,boolean) to anon, authenticated;


-- Draft and public release each hold both languages so transitions are atomic.
create function public.empty_resume()
returns jsonb language sql immutable set search_path = '' as $$
  select jsonb_build_object(
    'pt', '{"summary":"","experience":[],"education":[],"skills":[]}'::jsonb,
    'en', '{"summary":"","experience":[],"education":[],"skills":[]}'::jsonb
  );
$$;

create table public.resume_draft (
  singleton boolean primary key default true check (singleton),
  content jsonb not null default public.empty_resume(),
  revision integer not null default 0,
  portuguese_revision integer not null default 0,
  reviewed_revision integer,
  reviewed_portuguese_revision integer,
  updated_at timestamptz not null default now()
);

create table public.resume_release (
  singleton boolean primary key default true check (singleton),
  content jsonb not null,
  source_revision integer not null,
  portuguese_revision integer not null,
  published_at timestamptz not null,
  withdrawn_at timestamptz
);
insert into public.resume_draft default values;

alter table public.resume_draft enable row level security;
alter table public.resume_release enable row level security;
revoke all on public.resume_draft, public.resume_release from public, anon, authenticated;
grant select on public.resume_draft to authenticated;
grant select on public.resume_release to anon, authenticated;

create policy "owner reads résumé draft" on public.resume_draft for select to authenticated
  using (exists (select 1 from public.owners where user_id = auth.uid()));
create policy "public reads active résumé" on public.resume_release for select to anon, authenticated
  using (withdrawn_at is null);

create function public.resume_text_valid(p_value jsonb, p_max integer, p_required boolean)
returns boolean language sql immutable set search_path = '' as $$
  select coalesce(jsonb_typeof(p_value) = 'string'
    and char_length(p_value #>> '{}') <= p_max
    and (not p_required or (p_value #>> '{}') ~ '[^[:space:]]'), false);
$$;

create function public.resume_entries_valid(p_values jsonb, p_max integer, p_chars integer)
returns boolean language plpgsql immutable set search_path = '' as $$
begin
  if jsonb_typeof(p_values) is distinct from 'array' then return false; end if;
  return jsonb_array_length(p_values) <= p_max and not exists (
    select 1 from jsonb_array_elements(p_values) entry
    where not public.resume_text_valid(entry, p_chars, true)
  );
end;
$$;

create function public.resume_dates_valid(p_entry jsonb, p_required boolean)
returns boolean language sql immutable set search_path = '' as $$
  select (case when p_entry ? 'start' then coalesce(jsonb_typeof(p_entry->'start') = 'string'
      and (p_entry->>'start' ~ '^[1-9][0-9]{3}-(0[1-9]|1[0-2])$' or (not p_required and p_entry->>'start' = '')), false)
      else not p_required end)
    and (case when p_entry ? 'end' then coalesce(jsonb_typeof(p_entry->'end') = 'string'
      and p_entry->>'end' ~ '^[1-9][0-9]{3}-(0[1-9]|1[0-2])$', false)
      else true end)
    and (not (p_entry ? 'start' and p_entry ? 'end') or p_entry->>'start' <= p_entry->>'end');
$$;

create function public.resume_valid(p_content jsonb, p_ready boolean)
returns boolean language plpgsql immutable set search_path = '' as $$
declare
  v_locale text;
  v_body jsonb;
  v_entry jsonb;
begin
  if jsonb_typeof(p_content) is distinct from 'object' then return false; end if;
  if p_content - array['pt','en'] <> '{}' then return false; end if;
  foreach v_locale in array array['pt','en'] loop
    v_body := p_content->v_locale;
    if jsonb_typeof(v_body) is distinct from 'object' then return false; end if;
    if v_body - array['summary','experience','education','skills'] <> '{}'
      or not public.resume_text_valid(v_body->'summary', 1200, p_ready)
      or jsonb_typeof(v_body->'experience') is distinct from 'array'
      or jsonb_typeof(v_body->'education') is distinct from 'array'
      or jsonb_typeof(v_body->'skills') is distinct from 'array' then return false; end if;
    if jsonb_array_length(v_body->'experience') > 30
      or jsonb_array_length(v_body->'education') > 20
      or jsonb_array_length(v_body->'skills') > 15 then return false; end if;
    for v_entry in select * from jsonb_array_elements(v_body->'experience') loop
      if jsonb_typeof(v_entry) is distinct from 'object' then return false; end if;
      if v_entry - array['role','organization','start','end','highlights'] <> '{}'
        or not public.resume_text_valid(v_entry->'role',160,p_ready)
        or not public.resume_text_valid(v_entry->'organization',160,p_ready)
        or not public.resume_dates_valid(v_entry,p_ready)
        or not public.resume_entries_valid(v_entry->'highlights',12,300) then return false; end if;
    end loop;
    for v_entry in select * from jsonb_array_elements(v_body->'education') loop
      if jsonb_typeof(v_entry) is distinct from 'object' then return false; end if;
      if v_entry - array['qualification','institution','start','end'] <> '{}'
        or not public.resume_text_valid(v_entry->'qualification',160,p_ready)
        or not public.resume_text_valid(v_entry->'institution',160,p_ready)
        or not public.resume_dates_valid(v_entry,false) then return false; end if;
    end loop;
    for v_entry in select * from jsonb_array_elements(v_body->'skills') loop
      if jsonb_typeof(v_entry) is distinct from 'object' then return false; end if;
      if v_entry - array['label','skills'] <> '{}'
        or not public.resume_text_valid(v_entry->'label',160,p_ready)
        or not public.resume_entries_valid(v_entry->'skills',12,160)
        or (p_ready and jsonb_array_length(v_entry->'skills') = 0) then return false; end if;
    end loop;
  end loop;
  return true;
end;
$$;

create function public.change_resume(p_action text, p_revision integer, p_content jsonb default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_draft public.resume_draft;
  v_release public.resume_release;
  v_content jsonb;
begin
  if auth.uid() is null or not exists (select 1 from public.owners where user_id = auth.uid()) then
    raise exception using errcode = '42501', message = 'UNAUTHORIZED';
  end if;
  -- Serialize all mutations, including withdrawal and the first publish.
  select * into strict v_draft from public.resume_draft where singleton for update;
  select * into v_release from public.resume_release where singleton;

  if p_action = 'withdraw' then
    if v_release.source_revision is null or v_release.source_revision is distinct from p_revision then
      raise exception using errcode = 'PT409', message = 'STALE';
    end if;
    update public.resume_release set withdrawn_at = now()
      where singleton and withdrawn_at is null returning * into v_release;
    if not found then select * into v_release from public.resume_release where singleton; end if;
  elsif p_action = 'publish' and v_release.source_revision = p_revision then
    if v_release.withdrawn_at is not null then
      raise exception using errcode = '22023', message = 'WITHDRAWN';
    end if;
    -- A retry of the active release does not replace it or change its timestamp.
    null;
  elsif p_action = 'status' then
    null;
  else
    if v_draft.revision is distinct from p_revision then
      raise exception using errcode = 'PT409', message = 'STALE';
    end if;
    case p_action
      when 'save', 'discard' then
        v_content := case when p_action = 'discard' then public.empty_resume() else p_content end;
        if not public.resume_valid(v_content,false) then
          raise exception using errcode = '22023', message = 'INVALID_RESUME';
        end if;
        update public.resume_draft
        set content = v_content, revision = revision + 1, updated_at = now(),
          portuguese_revision = portuguese_revision + case when content->'pt' is distinct from v_content->'pt' then 1 else 0 end,
          reviewed_revision = null, reviewed_portuguese_revision = null
        where singleton returning * into v_draft;
      when 'review', 'publish' then
        if not public.resume_valid(v_draft.content,true) then
          raise exception using errcode = '22023', message = 'INVALID_RESUME';
        end if;
        if p_action = 'review' then
          update public.resume_draft set reviewed_revision = revision, reviewed_portuguese_revision = portuguese_revision
            where singleton returning * into v_draft;
        else
          if v_draft.reviewed_revision is distinct from v_draft.revision
            or v_draft.reviewed_portuguese_revision is distinct from v_draft.portuguese_revision then
            raise exception using errcode = '22023', message = 'REVIEW_REQUIRED';
          end if;
          insert into public.resume_release (singleton,content,source_revision,portuguese_revision,published_at,withdrawn_at)
          values (true,v_draft.content,v_draft.revision,v_draft.portuguese_revision,now(),null)
          on conflict (singleton) do update set content = excluded.content,
            source_revision = excluded.source_revision, portuguese_revision = excluded.portuguese_revision,
            published_at = excluded.published_at, withdrawn_at = null
          returning * into v_release;
        end if;
      else
        raise exception using errcode = '22023', message = 'INVALID_ACTION';
    end case;
  end if;

  return jsonb_build_object('content', v_draft.content, 'revision', v_draft.revision,
    'reviewed', coalesce(v_draft.reviewed_revision = v_draft.revision
      and v_draft.reviewed_portuguese_revision = v_draft.portuguese_revision, false),
    'release', case when v_release.source_revision is not null then
      jsonb_build_object('revision',v_release.source_revision,'publishedAt',v_release.published_at,'withdrawnAt',v_release.withdrawn_at)
      else null end);
end;
$$;

revoke all on function public.empty_resume(), public.resume_text_valid(jsonb,integer,boolean),
  public.resume_dates_valid(jsonb,boolean), public.resume_entries_valid(jsonb,integer,integer),
  public.resume_valid(jsonb,boolean), public.change_resume(text,integer,jsonb) from public, anon, authenticated;
grant execute on function public.change_resume(text,integer,jsonb) to authenticated;
