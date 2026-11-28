create table if not exists public.owners (
  user_id uuid primary key,
  created_at timestamptz not null default now()
);

alter table public.owners enable row level security;
revoke all on table public.owners from anon, authenticated;
grant select on table public.owners to authenticated;

create policy "owner can read own provisioned identity"
  on public.owners for select to authenticated
  using (auth.uid() = user_id);

-- Provision exactly one verified Auth UUID explicitly during bootstrap.
do $$
declare configured_owner text := current_setting('app.owner_user_id', true);
begin
  if configured_owner is not null and configured_owner <> '' then
    insert into public.owners(user_id) values (configured_owner::uuid)
    on conflict (user_id) do nothing;
  end if;
end $$;
