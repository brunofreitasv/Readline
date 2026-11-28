create table public.articles (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.owners(user_id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);

create table public.article_revisions (
  id uuid primary key default gen_random_uuid(),
  article_id uuid not null references public.articles(id) on delete cascade,
  locale text not null check (locale in ('pt','en')),
  title text not null,
  slug text not null,
  body text not null,
  tags text[] not null default '{}',
  hash text not null check (hash ~ '^[0-9a-f]{64}$'),
  source_pt_revision_id uuid references public.article_revisions(id),
  created_at timestamptz not null default now(),
  unique (article_id, locale, id)
);

create table public.article_heads (
  article_id uuid not null references public.articles(id) on delete cascade,
  locale text not null check (locale in ('pt','en')),
  revision_id uuid not null,
  primary key (article_id, locale),
  foreign key (article_id, locale, revision_id) references public.article_revisions(article_id, locale, id)
);

alter table public.articles enable row level security;
alter table public.article_revisions enable row level security;
alter table public.article_heads enable row level security;

revoke all on public.articles, public.article_revisions, public.article_heads from anon, authenticated;

create policy "owner manages articles" on public.articles for all to authenticated
  using (owner_id = auth.uid()) with check (owner_id = auth.uid());
create policy "owner reads revisions" on public.article_revisions for select to authenticated
  using (exists (select 1 from public.articles a where a.id = article_id and a.owner_id = auth.uid()))
;
create policy "owner inserts revisions" on public.article_revisions for insert to authenticated
  with check (exists (select 1 from public.articles a where a.id = article_id and a.owner_id = auth.uid()));
create policy "owner reads heads" on public.article_heads for select to authenticated
  using (exists (select 1 from public.articles a where a.id = article_id and a.owner_id = auth.uid()))
;
create policy "owner inserts heads" on public.article_heads for insert to authenticated
  with check (exists (select 1 from public.articles a where a.id = article_id and a.owner_id = auth.uid()));
create policy "owner updates heads" on public.article_heads for update to authenticated
  using (exists (select 1 from public.articles a where a.id = article_id and a.owner_id = auth.uid()))
  with check (exists (select 1 from public.articles a where a.id = article_id and a.owner_id = auth.uid()));

grant select, insert, update on public.articles, public.article_heads to authenticated;
grant select, insert on public.article_revisions to authenticated;
grant usage, select on all sequences in schema public to authenticated;

create or replace function public.save_article_revision(
  p_article_id uuid, p_locale text, p_title text, p_slug text, p_body text, p_tags text[],
  p_hash text, p_source_pt_revision_id uuid, p_expected_head_id uuid
) returns uuid language plpgsql security invoker set search_path = public as $$
declare v_article_id uuid := p_article_id; v_revision_id uuid;
begin
  if auth.uid() is null or not exists (select 1 from owners where user_id = auth.uid()) then
    raise exception using errcode = '42501', message = 'UNAUTHORIZED';
  end if;
  if length(p_title) > 1000 or length(p_slug) > 200 or length(p_body) > 100000 or cardinality(p_tags) > 100 then
    raise exception using errcode = '22023', message = 'INPUT_TOO_LARGE';
  end if;
  if v_article_id is null then
    insert into articles(owner_id) values (auth.uid()) returning id into v_article_id;
  else
    perform 1 from articles where id = v_article_id and owner_id = auth.uid() and deleted_at is null for update;
    if not found then raise exception using errcode = 'P0002', message = 'NOT_FOUND'; end if;
  end if;
  if p_expected_head_id is null then
    if exists(select 1 from article_heads where article_id = v_article_id and locale = p_locale) then
      raise exception using errcode = '40001', message = 'CONFLICT';
    end if;
  elsif not exists(select 1 from article_heads where article_id = v_article_id and locale = p_locale and revision_id = p_expected_head_id) then
    raise exception using errcode = '40001', message = 'CONFLICT';
  end if;
  insert into article_revisions(article_id,locale,title,slug,body,tags,hash,source_pt_revision_id)
    values(v_article_id,p_locale,p_title,p_slug,p_body,p_tags,p_hash,p_source_pt_revision_id) returning id into v_revision_id;
  insert into article_heads(article_id,locale,revision_id) values(v_article_id,p_locale,v_revision_id)
    on conflict(article_id,locale) do update set revision_id = excluded.revision_id;
  update articles set updated_at = now() where id = v_article_id;
  return v_revision_id;
end $$;
grant execute on function public.save_article_revision(uuid,text,text,text,text,text[],text,uuid,uuid) to authenticated;
