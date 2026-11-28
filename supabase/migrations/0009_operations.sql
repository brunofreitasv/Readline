-- A published snapshot is the public boundary. Withdrawals update the snapshot.
create unique index one_site_owner on public.owners ((true));
alter table public.article_revisions add constraint article_valid_slug
  check (length(slug) <= 200 and slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$');
drop policy "public reads published snapshots" on public.publications;
drop policy "owner reads publications" on public.publications;
create policy "read active public snapshots" on public.publications for select to anon, authenticated
  using (withdrawn_at is null);

-- Staged articles must not be deleted while their snapshots remain public.
create function public.prevent_deleting_published_article()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.deleted_at is not null and old.deleted_at is null and exists (
    select 1 from public.publications where article_id = new.id and withdrawn_at is null
  ) then
    raise exception using errcode = '23514', message = 'WITHDRAW_ARTICLE_FIRST';
  end if;
  return new;
end;
$$;
revoke all on function public.prevent_deleting_published_article() from public, anon, authenticated;
create trigger protect_publication before update of deleted_at on public.articles
  for each row execute function public.prevent_deleting_published_article();

create table public.site_settings (
  singleton boolean primary key default true check (singleton),
  title_pt text not null check (length(title_pt) between 1 and 100),
  title_en text not null check (length(title_en) between 1 and 100),
  bio_pt text not null default '' check (length(bio_pt) <= 3000),
  bio_en text not null default '' check (length(bio_en) <= 3000)
);
alter table public.site_settings enable row level security;
revoke all on public.site_settings from public, anon, authenticated;
grant select on public.site_settings to anon, authenticated;
grant insert, update on public.site_settings to authenticated;
create policy "public reads profile" on public.site_settings for select to anon, authenticated using (true);
create policy "owner inserts profile" on public.site_settings for insert to authenticated
  with check (exists (select 1 from public.owners where user_id = auth.uid()));
create policy "owner updates profile" on public.site_settings for update to authenticated
  using (exists (select 1 from public.owners where user_id = auth.uid()))
  with check (exists (select 1 from public.owners where user_id = auth.uid()));
