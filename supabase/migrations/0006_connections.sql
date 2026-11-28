create table public.linkedin_oauth_states (
  owner_id uuid primary key references public.owners(user_id) on delete cascade,
  state_digest text not null check (state_digest ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz not null,
  claimed_at timestamptz
);

create table public.linkedin_connections (
  owner_id uuid primary key references public.owners(user_id) on delete cascade,
  member_urn text not null check (member_urn ~ '^urn:li:person:[A-Za-z0-9_-]{1,128}$'),
  encrypted_token text not null,
  expires_at timestamptz not null,
  scopes text[] not null check ('w_member_social' = any(scopes)),
  connected_at timestamptz not null default now()
);

alter table public.linkedin_oauth_states enable row level security;
alter table public.linkedin_connections enable row level security;
revoke all on public.linkedin_oauth_states, public.linkedin_connections from public, anon, authenticated;
grant all on public.linkedin_oauth_states, public.linkedin_connections to service_role;

create function public.claim_linkedin_oauth_state(p_owner_id uuid, p_state_digest text)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  update public.linkedin_oauth_states set claimed_at = clock_timestamp()
    where owner_id = p_owner_id and state_digest = p_state_digest
      and claimed_at is null and expires_at > clock_timestamp();
  return found;
end;
$$;

create function public.save_linkedin_connection(
  p_owner_id uuid, p_state_digest text, p_member_urn text, p_encrypted_token text, p_expires_at timestamptz, p_scopes text[]
) returns void language plpgsql security definer set search_path = '' as $$
begin
  perform 1 from public.owners where user_id = p_owner_id for no key update;
  delete from public.linkedin_oauth_states where owner_id = p_owner_id and state_digest = p_state_digest
    and claimed_at is not null and expires_at > clock_timestamp();
  if not found then raise exception using errcode = '40001', message = 'LINKEDIN_INVALID_STATE'; end if;
  insert into public.linkedin_connections (owner_id, member_urn, encrypted_token, expires_at, scopes)
    values (p_owner_id, p_member_urn, p_encrypted_token, p_expires_at, p_scopes)
    on conflict (owner_id) do update set member_urn = excluded.member_urn, encrypted_token = excluded.encrypted_token,
      expires_at = excluded.expires_at, scopes = excluded.scopes, connected_at = now();
end;
$$;

create function public.disconnect_linkedin(p_owner_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform 1 from public.owners where user_id = p_owner_id for no key update;
  delete from public.linkedin_oauth_states where owner_id = p_owner_id;
  delete from public.linkedin_connections where owner_id = p_owner_id;
end;
$$;

revoke all on function public.claim_linkedin_oauth_state(uuid, text),
  public.save_linkedin_connection(uuid, text, text, text, timestamptz, text[]), public.disconnect_linkedin(uuid)
  from public, anon, authenticated;
grant execute on function public.claim_linkedin_oauth_state(uuid, text),
  public.save_linkedin_connection(uuid, text, text, text, timestamptz, text[]), public.disconnect_linkedin(uuid)
  to service_role;
