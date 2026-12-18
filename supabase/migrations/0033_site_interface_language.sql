begin;

create table public.site_interface_language (
  singleton boolean primary key default true check (singleton),
  locale text not null default 'pt' check (locale in ('pt', 'en'))
);

alter table public.site_interface_language enable row level security;
revoke all on table public.site_interface_language from public, anon, authenticated, service_role;
grant select on table public.site_interface_language to anon, authenticated;
create policy site_interface_language_public_read on public.site_interface_language
  for select to anon, authenticated using (true);
insert into public.site_interface_language (singleton, locale) values (true, 'pt');

create function public.set_site_interface_locale(p_expected text, p_locale text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_locale text;
begin
  if auth.uid() is null or not exists (select 1 from public.owners where user_id = auth.uid()) then
    raise exception using errcode = '42501', message = 'UNAUTHORIZED';
  end if;
  if p_expected is null or p_expected not in ('pt', 'en')
    or p_locale is null or p_locale not in ('pt', 'en') then
    raise exception using errcode = '22023', message = 'INVALID_LOCALE';
  end if;
  update public.site_interface_language
  set locale = p_locale
  where singleton and locale = p_expected
  returning locale into v_locale;
  if not found then
    raise exception using errcode = 'PT409', message = 'STALE';
  end if;
  return v_locale;
end;
$$;

revoke all on function public.set_site_interface_locale(text,text) from public, anon, authenticated, service_role;
grant execute on function public.set_site_interface_locale(text,text) to authenticated;

commit;
