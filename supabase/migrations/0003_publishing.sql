create table public.review_findings (
  id uuid primary key default gen_random_uuid(),
  revision_id uuid not null references public.article_revisions(id) on delete cascade,
  status text not null check (status in ('supported','contradicted','inconclusive')),
  created_at timestamptz not null default now()
);

create table public.publication_approvals (
  id uuid primary key default gen_random_uuid(),
  article_id uuid not null references public.articles(id) on delete cascade,
  revision_id uuid not null references public.article_revisions(id) on delete cascade,
  locale text not null check (locale in ('pt','en')),
  revision_hash text not null check (revision_hash ~ '^[0-9a-f]{64}$'),
  acknowledged_finding_ids uuid[] not null default '{}',
  approved_by uuid not null references public.owners(user_id),
  approved_at timestamptz not null default now(),
  unique (revision_id, locale)
);

create table public.publications (
  id uuid primary key default gen_random_uuid(),
  article_id uuid not null references public.articles(id) on delete cascade,
  revision_id uuid not null references public.article_revisions(id),
  locale text not null check (locale in ('pt','en')),
  title text not null,
  slug text not null,
  body text not null,
  tags text[] not null default '{}',
  hash text not null check (hash ~ '^[0-9a-f]{64}$'),
  source_pt_revision_id uuid references public.article_revisions(id),
  published_at timestamptz not null default now(),
  withdrawn_at timestamptz,
  unique (article_id, locale),
  unique (revision_id, locale)
);

create index review_findings_revision_id_idx on public.review_findings(revision_id);
create unique index publications_active_locale_slug_idx on public.publications(locale, slug) where withdrawn_at is null;

alter table public.review_findings enable row level security;
alter table public.publication_approvals enable row level security;
alter table public.publications enable row level security;

create policy "owner reads review findings" on public.review_findings for select to authenticated
  using (exists (select 1 from public.article_revisions r join public.articles a on a.id = r.article_id where r.id = revision_id and a.owner_id = auth.uid()));
create policy "owner may add own review findings" on public.review_findings for insert to authenticated
  with check (exists (select 1 from public.article_revisions r join public.articles a on a.id = r.article_id where r.id = revision_id and a.owner_id = auth.uid()));
create policy "owner reads publication approvals" on public.publication_approvals for select to authenticated
  using (exists (select 1 from public.articles a where a.id = article_id and a.owner_id = auth.uid()));
create policy "owner reads publications" on public.publications for select to authenticated
  using (withdrawn_at is null and exists (select 1 from public.articles a where a.id = article_id and a.owner_id = auth.uid()));
create policy "public reads published snapshots" on public.publications for select to anon, authenticated
  using (withdrawn_at is null and exists (
    select 1 from public.articles a where a.id = article_id and a.deleted_at is null
  ));

revoke all on public.review_findings, public.publication_approvals from anon, authenticated;
grant select on public.review_findings, public.publication_approvals to authenticated;
grant insert on public.review_findings to authenticated;
grant select on public.publications to anon, authenticated;
grant all on public.review_findings, public.publication_approvals, public.publications to service_role;

create or replace function public.approve_and_publish(
  p_revision_id uuid,
  p_expected_hash text,
  p_acknowledged_finding_ids uuid[] default '{}'
) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_owner uuid := auth.uid();
  v_revision public.article_revisions%rowtype;
  v_publication_id uuid;
  v_expected_count integer;
  v_given_count integer;
begin
  if v_owner is null or not exists (select 1 from public.owners where user_id = v_owner) then
    raise exception using errcode = '42501', message = 'UNAUTHORIZED';
  end if;
  select r.* into v_revision
    from public.article_revisions r join public.articles a on a.id = r.article_id
    where r.id = p_revision_id and a.owner_id = v_owner and a.deleted_at is null for update of a;
  if not found then raise exception using errcode = 'P0002', message = 'NOT_FOUND'; end if;
  perform 1 from public.article_heads h where h.article_id = v_revision.article_id
    and h.locale = v_revision.locale and h.revision_id = v_revision.id;
  if not found or p_expected_hash is distinct from v_revision.hash then
    raise exception using errcode = '40001', message = 'STALE';
  end if;
  if v_revision.locale = 'en' and not exists (
    select 1 from public.article_heads h join public.article_revisions pt on pt.id = h.revision_id
    where h.article_id = v_revision.article_id and h.locale = 'pt'
      and pt.id = v_revision.source_pt_revision_id
  ) then
    raise exception using errcode = '40001', message = 'STALE';
  end if;

  select count(*) into v_expected_count from public.review_findings f where f.revision_id = v_revision.id;
  select count(distinct acknowledged.id) into v_given_count
    from unnest(coalesce(p_acknowledged_finding_ids, '{}')) as acknowledged(id);
  if v_expected_count <> v_given_count or exists (
    select 1 from public.review_findings f where f.revision_id = v_revision.id
      and not (f.id = any(coalesce(p_acknowledged_finding_ids, '{}')))
  ) or exists (
    select 1 from unnest(coalesce(p_acknowledged_finding_ids, '{}')) as acknowledged(id)
      where not exists (select 1 from public.review_findings f where f.id = acknowledged.id and f.revision_id = v_revision.id)
  ) then
    raise exception using errcode = '22023', message = 'FINDINGS_UNACKNOWLEDGED';
  end if;

  insert into public.publication_approvals(article_id, revision_id, locale, revision_hash, acknowledged_finding_ids, approved_by)
    values (v_revision.article_id, v_revision.id, v_revision.locale, v_revision.hash,
      coalesce(p_acknowledged_finding_ids, '{}'), v_owner)
    on conflict (revision_id, locale) do nothing;

  insert into public.publications(article_id, revision_id, locale, title, slug, body, tags, hash, source_pt_revision_id, published_at, withdrawn_at)
    values (v_revision.article_id, v_revision.id, v_revision.locale, v_revision.title, v_revision.slug,
      v_revision.body, v_revision.tags, v_revision.hash, v_revision.source_pt_revision_id, now(), null)
    on conflict (article_id, locale) do update set
      revision_id = excluded.revision_id, title = excluded.title, slug = excluded.slug,
      body = excluded.body, tags = excluded.tags, hash = excluded.hash,
      source_pt_revision_id = excluded.source_pt_revision_id,
      published_at = case when publications.revision_id = excluded.revision_id and publications.withdrawn_at is null
        then publications.published_at else excluded.published_at end, withdrawn_at = null
    returning id into v_publication_id;
  return v_publication_id;
end;
$$;

create or replace function public.unpublish_article(p_article_id uuid, p_locale text)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if auth.uid() is null or not exists (select 1 from public.owners where user_id = auth.uid()) then
    raise exception using errcode = '42501', message = 'UNAUTHORIZED';
  end if;
  if p_locale not in ('pt','en') then raise exception using errcode = '22023', message = 'INVALID_LOCALE'; end if;
  perform 1 from public.articles where id = p_article_id and owner_id = auth.uid() for update;
  update public.publications p set withdrawn_at = now()
    from public.articles a where p.article_id = a.id and a.id = p_article_id
      and a.owner_id = auth.uid() and p.locale = p_locale and p.withdrawn_at is null;
end;
$$;

revoke all on function public.approve_and_publish(uuid,text,uuid[]) from public, anon;
revoke all on function public.unpublish_article(uuid,text) from public, anon;
grant execute on function public.approve_and_publish(uuid,text,uuid[]) to authenticated;
grant execute on function public.unpublish_article(uuid,text) to authenticated;
