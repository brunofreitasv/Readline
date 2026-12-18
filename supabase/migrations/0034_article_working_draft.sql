begin;

create table public.article_working_drafts (
  article_id uuid primary key references public.articles(id) on delete cascade,
  token uuid not null,
  base_revision_id uuid references public.article_revisions(id),
  title text not null,
  slug text not null,
  body text not null,
  tags text[] not null
);

alter table public.article_working_drafts enable row level security;
revoke all on table public.article_working_drafts from public, anon, authenticated, service_role;
grant select on public.article_working_drafts to authenticated;
create policy owner_reads_working_article on public.article_working_drafts for select to authenticated
  using (exists (
    select 1 from public.articles a where a.id = article_id and a.owner_id = (select auth.uid()) and a.deleted_at is null
  ));

create function public.save_working_article(
  p_article_id uuid, p_locale text, p_title text, p_slug text, p_body text, p_tags text[], p_hash text,
  p_expected_head_id uuid, p_expected_token uuid, p_checkpoint boolean
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_owner uuid := auth.uid();
  v_article public.articles%rowtype;
  v_head public.article_revisions%rowtype;
  v_draft public.article_working_drafts%rowtype;
  v_token uuid;
  v_revision_id uuid;
begin
  if v_owner is null or not exists (select 1 from public.owners where user_id = v_owner) then
    raise exception using errcode = '42501', message = 'UNAUTHORIZED';
  end if;
  if p_article_id is null or p_locale is null or p_locale not in ('pt', 'en')
    or p_title is null or length(p_title) > 1000 or p_slug is null or length(p_slug) > 200
    or p_body is null or length(p_body) > 100000 or p_tags is null or cardinality(p_tags) > 100
    or exists (select 1 from unnest(p_tags) as t(tag) where t.tag is null or length(t.tag) > 200)
    or p_hash is null or p_hash !~ '^[0-9a-f]{64}$' or p_checkpoint is null
    or (p_checkpoint and (length(trim(p_title)) = 0 or length(trim(p_slug)) = 0)) then
    raise exception using errcode = '22023', message = 'INVALID_DRAFT';
  end if;

  if p_expected_head_id is null and p_expected_token is null then
    insert into public.articles (id, owner_id, source_locale) values (p_article_id, v_owner, p_locale)
      on conflict (id) do nothing;
  end if;
  -- Share the same row lock as immutable revision and publication commands.
  select * into v_article from public.articles where id = p_article_id
    and owner_id = v_owner and deleted_at is null for update;
  if not found then raise exception using errcode = 'P0002', message = 'NOT_FOUND'; end if;
  if v_article.source_locale <> p_locale then
    raise exception using errcode = '22023', message = 'ORIGINAL_ONLY';
  end if;
  select r.* into v_head from public.article_heads h join public.article_revisions r on r.id = h.revision_id
    where h.article_id = p_article_id and h.locale = p_locale;
  select * into v_draft from public.article_working_drafts where article_id = p_article_id;
  if v_head.id is distinct from p_expected_head_id or v_draft.token is distinct from p_expected_token then
    raise exception using errcode = '40001', message = 'CONFLICT';
  end if;

  if (v_head.title, v_head.slug, v_head.body, v_head.tags) is not distinct from (p_title, p_slug, p_body, p_tags) then
    -- Undoing a working edit back to the exact head leaves no pending copy.
    delete from public.article_working_drafts where article_id = p_article_id;
    v_revision_id := v_head.id;
  elsif p_checkpoint then
    v_revision_id := public.append_article_revision(p_article_id, p_locale, p_title, p_slug, p_body, p_tags, p_hash, null);
    delete from public.article_working_drafts where article_id = p_article_id;
  else
    if (v_draft.title, v_draft.slug, v_draft.body, v_draft.tags, v_draft.base_revision_id)
      is not distinct from (p_title, p_slug, p_body, p_tags, v_head.id) then
      v_token := v_draft.token;
    else
      v_token := gen_random_uuid();
      insert into public.article_working_drafts(article_id, token, base_revision_id, title, slug, body, tags)
      values (p_article_id, v_token, v_head.id, p_title, p_slug, p_body, p_tags)
      on conflict (article_id) do update set
        token = excluded.token, base_revision_id = excluded.base_revision_id, title = excluded.title,
        slug = excluded.slug, body = excluded.body, tags = excluded.tags;
      update public.articles set updated_at = now() where id = p_article_id;
    end if;
  end if;
  return jsonb_build_object('token', v_token, 'revisionId', v_revision_id);
end;
$$;

revoke all on function public.save_working_article(uuid,text,text,text,text,text[],text,uuid,uuid,boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.save_working_article(uuid,text,text,text,text,text[],text,uuid,uuid,boolean) to authenticated;

commit;
