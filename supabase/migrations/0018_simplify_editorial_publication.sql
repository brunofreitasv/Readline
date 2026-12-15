-- The owner saves and publishes one canonical original. Existing revisions,
-- snapshots, pair records, worker state and accounting are not rewritten.
create or replace function public.save_article_revision_v2(
  p_article_id uuid, p_locale text, p_title text, p_slug text, p_body text, p_tags text[],
  p_hash text, p_source_revision_id uuid, p_expected_head_id uuid
) returns uuid language plpgsql security definer set search_path = '' as $$
declare
  v_owner uuid := auth.uid();
  v_article public.articles%rowtype;
begin
  if v_owner is null or not exists (select 1 from public.owners where user_id = v_owner) then
    raise exception using errcode = '42501', message = 'UNAUTHORIZED';
  end if;
  if p_locale is null or p_locale not in ('pt','en') then
    raise exception using errcode = '22023', message = 'INVALID_LOCALE';
  end if;
  if p_article_id is null then
    insert into public.articles(owner_id,source_locale) values (v_owner,p_locale) returning * into v_article;
  else
    select * into v_article from public.articles
      where id = p_article_id and owner_id = v_owner and deleted_at is null for update;
    if not found then raise exception using errcode = 'P0002', message = 'NOT_FOUND'; end if;
  end if;
  if p_locale <> v_article.source_locale or p_source_revision_id is not null then
    raise exception using errcode = '22023', message = 'ORIGINAL_ONLY';
  end if;
  if (select revision_id from public.article_heads where article_id = v_article.id and locale = p_locale)
    is distinct from p_expected_head_id then
    raise exception using errcode = '40001', message = 'CONFLICT';
  end if;
  return public.append_article_revision(v_article.id, p_locale, p_title, p_slug, p_body, p_tags, p_hash, p_source_revision_id);
end;
$$;

-- Review completion holds a job lock, so it must not request the article
-- lock (enqueue can lock an article before a job). Share a revision-scoped,
-- transaction-lifetime lock instead. This uses the bigint advisory keyspace,
-- separate from existing two-int queue locks.
create function public.editorial_finding_lock_key(p_revision_id uuid)
returns bigint language sql immutable strict set search_path = '' as $$
  select pg_catalog.hashtextextended(p_revision_id::text, 180018);
$$;

create function public.fence_new_editorial_findings()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_key bigint;
begin
  -- Runs after insert authorization, but no inserted findings can commit
  -- until this fence is held. Sorting also gives bulk inserts a stable order.
  for v_key in select distinct public.editorial_finding_lock_key(revision_id)
    from inserted_findings order by 1
  loop
    perform pg_catalog.pg_advisory_xact_lock(v_key);
  end loop;
  return null;
end;
$$;
revoke all on function public.editorial_finding_lock_key(uuid), public.fence_new_editorial_findings()
  from public, anon, authenticated, service_role;

create trigger fence_new_editorial_findings
  after insert on public.review_findings
  referencing new table as inserted_findings
  for each statement execute function public.fence_new_editorial_findings();

create or replace function public.approve_and_publish(
  p_revision_id uuid,
  p_expected_hash text,
  p_acknowledged_finding_ids uuid[] default '{}'
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_owner uuid := auth.uid();
  v_revision public.article_revisions%rowtype;
  v_publication_id uuid;
  v_source_locale text;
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
  select source_locale into v_source_locale from public.articles where id = v_revision.article_id;
  if v_revision.locale <> v_source_locale or v_revision.source_revision_id is not null then
    raise exception using errcode = '22023', message = 'ORIGINAL_ONLY';
  end if;

  -- Retry an exact active snapshot without touching its publication timestamp.
  select id into v_publication_id from public.publications where article_id = v_revision.article_id
    and locale = v_revision.locale and revision_id = v_revision.id
    and hash = p_expected_hash and withdrawn_at is null;
  if found then return v_publication_id; end if;
  perform 1 from public.article_heads h where h.article_id = v_revision.article_id
    and h.locale = v_revision.locale and h.revision_id = v_revision.id;
  if not found or p_expected_hash is distinct from v_revision.hash then
    raise exception using errcode = '40001', message = 'STALE';
  end if;
  -- Read findings after taking the fence, while the locked article still
  -- guarantees this is the intended current head. Under READ COMMITTED the
  -- check sees any findings committed by an earlier holder of the fence.
  perform pg_catalog.pg_advisory_xact_lock(public.editorial_finding_lock_key(v_revision.id));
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
    -- A release after withdrawal is a new owner approval of this snapshot.
    -- The already-live no-effect retry above never reaches this write.
    on conflict (revision_id, locale) do update set
      acknowledged_finding_ids = excluded.acknowledged_finding_ids,
      approved_by = excluded.approved_by,
      approved_at = excluded.approved_at;

  insert into public.publications(article_id, revision_id, locale, title, slug, body, tags, hash, source_revision_id, source_pt_revision_id, published_at, withdrawn_at)
    values (v_revision.article_id, v_revision.id, v_revision.locale, v_revision.title, v_revision.slug,
      v_revision.body, v_revision.tags, v_revision.hash, v_revision.source_revision_id, v_revision.source_pt_revision_id, now(), null)
    on conflict (article_id, locale) do update set
      revision_id = excluded.revision_id, title = excluded.title, slug = excluded.slug,
      body = excluded.body, tags = excluded.tags, hash = excluded.hash,
      source_revision_id = excluded.source_revision_id, source_pt_revision_id = excluded.source_pt_revision_id,
      published_at = case when public.publications.revision_id = excluded.revision_id and public.publications.withdrawn_at is null
        then public.publications.published_at else excluded.published_at end, withdrawn_at = null
    returning id into v_publication_id;
  return v_publication_id;
end;
$$;

-- Retire owner access to the paired authoring workflow. The new optional
-- edition flow will use a separate authorization on the live source snapshot.
revoke all on function public.promote_article_source(uuid,text,uuid,uuid,text),
  public.save_article_explicit_target_slug(uuid,text,text,text,text,text[],text,uuid,uuid),
  public.read_article_target_publication_slug(uuid,text),
  public.read_article_preparation(uuid,uuid),
  public.prepare_article_translation(uuid,uuid,boolean),
  public.confirm_article_pair(uuid,uuid,uuid,text,text)
  from public, anon, authenticated, service_role;
