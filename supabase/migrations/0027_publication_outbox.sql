begin;

-- Only the explicit owner publish RPC below can insert events. Snapshot fields
-- are deliberately retained independently of mutable publication rows.
create table public.publication_outbox (
  event_id uuid primary key,
  article_id uuid not null,
  publication_id uuid not null,
  revision_id uuid not null,
  publication_version bigint not null check (publication_version > 0),
  published_at timestamptz not null,
  slug text not null,
  snapshot jsonb not null,
  canonical_url text,
  status text not null default 'pending' check (status in ('pending','delivering','accepted','failed')),
  attempts integer not null default 0 check (attempts between 0 and 5),
  available_at timestamptz not null default clock_timestamp(),
  lease_token uuid,
  lease_until timestamptz,
  accepted_at timestamptz,
  invalidated_at timestamptz,
  error_code text check (error_code in ('WEBHOOK_UNCERTAIN','INVALID_PUBLICATION_EVENT')),
  unique (article_id, publication_version),
  check ((status = 'delivering' and lease_token is not null and lease_until is not null)
    or (status <> 'delivering' and lease_token is null and lease_until is null)),
  check ((status = 'accepted') = (accepted_at is not null))
);
alter table public.publication_outbox enable row level security;
revoke all on public.publication_outbox from public, anon, authenticated, service_role;

create index publication_outbox_pending_idx on public.publication_outbox (available_at, published_at, event_id)
  where status = 'pending' and invalidated_at is null;
create index publication_outbox_lease_idx on public.publication_outbox (lease_until, published_at, event_id)
  where status = 'delivering' and invalidated_at is null;

create function public.guard_publication_outbox() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    raise exception using errcode = '23000', message = 'IMMUTABLE_PUBLICATION_EVENT';
  end if;
  if (new.event_id, new.article_id, new.publication_id, new.revision_id,
      new.publication_version, new.published_at, new.slug, new.snapshot)
    is distinct from (old.event_id, old.article_id, old.publication_id, old.revision_id,
      old.publication_version, old.published_at, old.slug, old.snapshot)
    or (old.canonical_url is not null and new.canonical_url is distinct from old.canonical_url)
    or (old.invalidated_at is not null and new.invalidated_at is distinct from old.invalidated_at)
  then
    raise exception using errcode = '23000', message = 'IMMUTABLE_PUBLICATION_EVENT';
  end if;
  return new;
end;
$$;
create trigger publication_outbox_immutable before update or delete on public.publication_outbox
  for each row execute function public.guard_publication_outbox();

-- Invalidation only; INSERT/COPY/restore can never enqueue an event. Keep the
-- old receipt, if any. Permanently invalidate on an actual public replacement
-- or withdrawal, including admin-side snapshot replacement.
create function public.invalidate_publication_event() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'DELETE' or (old.id, old.article_id, old.revision_id, old.published_at, old.withdrawn_at,
      old.locale, old.source_revision_id, old.edition_kind, old.hash, old.title, old.slug, old.body, old.tags)
    is distinct from (new.id, new.article_id, new.revision_id, new.published_at, new.withdrawn_at,
      new.locale, new.source_revision_id, new.edition_kind, new.hash, new.title, new.slug, new.body, new.tags)
  then
    update public.publication_outbox set invalidated_at = clock_timestamp()
      where article_id = old.article_id and publication_id = old.id and invalidated_at is null;
  end if;
  return null;
end;
$$;
create trigger publication_outbox_invalidation after update or delete on public.publications
  for each row execute function public.invalidate_publication_event();

create function public.publication_event_is_current(p_event_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.publication_outbox o
    join public.publications p on p.id = o.publication_id and p.article_id = o.article_id
    join public.articles a on a.id = o.article_id
    where o.event_id = p_event_id and o.invalidated_at is null and a.deleted_at is null
      and p.withdrawn_at is null and p.source_revision_id is null and p.edition_kind = 'legacy'
      and p.revision_id = o.revision_id and p.published_at = o.published_at
      and p.hash = o.snapshot->>'contentHash'
      and not exists (select 1 from public.publication_outbox newer
        where newer.article_id = o.article_id and newer.publication_version > o.publication_version)
  );
$$;

create function public.publication_outbox_due() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.publication_outbox o where o.invalidated_at is null and
      ((o.status = 'pending' and o.available_at <= now())
        or (o.status = 'delivering' and o.lease_until <= now()))
  );
$$;

create function public.claim_publication_event() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_now timestamptz := clock_timestamp();
  v_claim public.publication_outbox;
begin
  select o.* into v_claim from public.publication_outbox o
    where o.invalidated_at is null and
      ((o.status = 'pending' and o.available_at <= v_now) or (o.status = 'delivering' and o.lease_until <= v_now))
    order by case when o.status = 'pending' then o.available_at else o.lease_until end, o.published_at, o.event_id
    limit 1 for update skip locked;
  if not found then return null; end if;
  if not public.publication_event_is_current(v_claim.event_id) then
    update public.publication_outbox set invalidated_at = v_now where event_id = v_claim.event_id;
    return null;
  end if;
  if v_claim.attempts >= 5 then
    update public.publication_outbox set status = 'failed', error_code = 'WEBHOOK_UNCERTAIN',
      lease_token = null, lease_until = null where event_id = v_claim.event_id;
    return null;
  end if;
  update public.publication_outbox set
    status = 'delivering', attempts = attempts + 1, lease_token = gen_random_uuid(),
    lease_until = v_now + interval '30 seconds' where event_id = v_claim.event_id
    returning * into v_claim;
  return jsonb_build_object('event', v_claim.snapshot, 'leaseToken', v_claim.lease_token, 'slug', v_claim.slug);
end;
$$;

-- Persist the canonical URL before the first network attempt. Only this CAS
-- can set it, and neither later configuration nor replay can change it.
create function public.prepare_publication_event(p_event_id uuid, p_lease_token uuid, p_canonical_url text) returns jsonb
language sql security definer set search_path = '' as $$
  update public.publication_outbox o set canonical_url = coalesce(o.canonical_url, p_canonical_url)
    where o.event_id = p_event_id and o.lease_token = p_lease_token and o.status = 'delivering'
      and o.lease_until > clock_timestamp() and p_canonical_url is not null
      and o.invalidated_at is null and public.publication_event_is_current(o.event_id)
    returning o.snapshot || jsonb_build_object('canonicalUrl', o.canonical_url);
$$;

create function public.finish_publication_event(p_event_id uuid, p_lease_token uuid, p_outcome text) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  if p_outcome is null or p_outcome not in ('accepted','WEBHOOK_UNCERTAIN','INVALID_PUBLICATION_EVENT') then
    raise exception using errcode = '22023', message = 'INVALID_DELIVERY_OUTCOME';
  end if;
  update public.publication_outbox o set
    status = case when p_outcome = 'accepted' then 'accepted'
      when p_outcome = 'INVALID_PUBLICATION_EVENT' or attempts >= 5 then 'failed' else 'pending' end,
    available_at = clock_timestamp() + (30 * (1 << (attempts - 1))) * interval '1 second',
    accepted_at = case when p_outcome = 'accepted' then clock_timestamp() else null end,
    lease_token = null, lease_until = null,
    error_code = nullif(p_outcome, 'accepted')
  where o.event_id = p_event_id and o.lease_token = p_lease_token and o.status = 'delivering'
    and o.lease_until > clock_timestamp() and o.invalidated_at is null
    and public.publication_event_is_current(o.event_id);
  return found;
end;
$$;

create function public.owner_publication_outbox_status(p_article_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_result jsonb;
begin
  if auth.uid() is null or not exists (select 1 from public.owners where user_id = auth.uid()) then
    raise exception using errcode = '42501', message = 'UNAUTHORIZED';
  end if;
  select jsonb_build_object('eventId', o.event_id, 'revisionId', o.revision_id,
    'status', case when o.status = 'delivering' then 'pending' else o.status end)
    into v_result from public.publication_outbox o
    join public.articles a on a.id = o.article_id
    where o.article_id = p_article_id and a.owner_id = auth.uid()
      and public.publication_event_is_current(o.event_id)
    order by o.publication_version desc limit 1;
  return v_result;
end;
$$;

create function public.retry_publication_event(p_event_id uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null or not exists (select 1 from public.owners where user_id = auth.uid()) then
    raise exception using errcode = '42501', message = 'UNAUTHORIZED';
  end if;
  -- Same article-first order as explicit publish and withdrawal.
  perform 1 from public.publication_outbox o join public.articles a on a.id = o.article_id
    where o.event_id = p_event_id and a.owner_id = auth.uid() for update of a;
  if not found then return false; end if;
  update public.publication_outbox o set
    status = 'pending', attempts = 0, available_at = clock_timestamp(), error_code = null
    where o.event_id = p_event_id and o.status = 'failed' and public.publication_event_is_current(o.event_id);
  return found;
end;
$$;

revoke all on function public.guard_publication_outbox(), public.invalidate_publication_event(),
  public.publication_event_is_current(uuid), public.publication_outbox_due(), public.claim_publication_event(),
  public.prepare_publication_event(uuid,uuid,text), public.finish_publication_event(uuid,uuid,text),
  public.owner_publication_outbox_status(uuid), public.retry_publication_event(uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.publication_event_is_current(uuid), public.publication_outbox_due(),
  public.claim_publication_event(), public.prepare_publication_event(uuid,uuid,text),
  public.finish_publication_event(uuid,uuid,text) to service_role;
grant execute on function public.owner_publication_outbox_status(uuid), public.retry_publication_event(uuid) to authenticated;

-- Private, single-snapshot projection shared by the owner preview and publish.
-- Delivery status/retries do not change the approval token.
create function public.publication_lifecycle_snapshot(p_article_id uuid, p_source_locale text)
returns jsonb language sql stable set search_path = '' as $$
  with history as (
    select * from public.publications where article_id = p_article_id
  ), live_original as (
    select revision_id, slug from history
    where withdrawn_at is null and source_revision_id is null and locale = p_source_locale
  ), outbox_version as (
    select coalesce(max(publication_version), 0) as version from public.publication_outbox where article_id = p_article_id
  )
  select jsonb_build_object(
    'lifecycleToken', encode(sha256(convert_to(jsonb_build_array(p_article_id, p_source_locale,
      (select version from outbox_version), (select jsonb_agg(jsonb_build_array(
        id, revision_id, locale, source_revision_id, hash,
        extract(epoch from published_at), extract(epoch from withdrawn_at)
      ) order by locale) from history))::text, 'UTF8')), 'hex'),
    'publishedRevisionId', (select revision_id from live_original),
    'publishedSlug', (select slug from live_original),
    'wasPublished', (select version > 0 from outbox_version) or exists (
      select 1 from history where source_revision_id is null),
    'hasHistoricalPublication', exists (select 1 from history where withdrawn_at is null
      and (locale <> p_source_locale or source_revision_id is not null)),
    'publicationSourceConflict', exists (select 1 from history where withdrawn_at is null
      and ((locale <> p_source_locale and source_revision_id is null)
        or (locale = p_source_locale and source_revision_id is not null)))
  );
$$;
revoke all on function public.publication_lifecycle_snapshot(uuid,text) from public, anon, authenticated, service_role;

create function public.owner_publication_lifecycle(p_article_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_source_locale text;
begin
  select a.source_locale into v_source_locale from public.articles a
    where a.id = p_article_id and a.owner_id = auth.uid() and a.deleted_at is null
      and exists (select 1 from public.owners o where o.user_id = auth.uid());
  if not found then raise exception using errcode = '42501', message = 'UNAUTHORIZED'; end if;
  return public.publication_lifecycle_snapshot(p_article_id, v_source_locale);
end;
$$;
revoke all on function public.owner_publication_lifecycle(uuid) from public, anon, authenticated, service_role;
grant execute on function public.owner_publication_lifecycle(uuid) to authenticated;

create function public.approve_and_publish_review_v3(
  p_revision_id uuid,
  p_expected_hash text,
  p_acknowledged_finding_ids uuid[],
  p_expected_review_job_id uuid,
  p_expected_review_status text,
  p_expected_lifecycle_token text
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_owner uuid := auth.uid();
  v_revision public.article_revisions%rowtype;
  v_publication_id uuid;
  v_source_locale text;
  v_review_job_id uuid;
  v_review_status text;
  v_expected_count integer;
  v_given_count integer;
  v_publication public.publications%rowtype;
  v_event_id uuid;
  v_version bigint;
  v_lifecycle jsonb;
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

  -- The article lock serializes against whole-article withdrawal and
  -- other original publications. A pre-0018 promotion may have left a
  -- different original live or a historical translation in this locale.
  -- Never overwrite either as a side effect of the ordinary publish action.
  v_lifecycle := public.publication_lifecycle_snapshot(v_revision.article_id, v_source_locale);
  if (v_lifecycle->>'publicationSourceConflict')::boolean then
    raise exception using errcode = '40001', message = 'PUBLICATION_SOURCE_CONFLICT';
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
  if p_expected_lifecycle_token is distinct from v_lifecycle->>'lifecycleToken' then
    raise exception using errcode = '40001', message = 'PUBLICATION_STALE';
  end if;
  select j.id, j.status into v_review_job_id, v_review_status
    from public.jobs j where j.revision_id = v_revision.id and j.kind = 'review'
    order by j.review_generation desc limit 1;
  if v_review_status in ('queued', 'running') then
    raise exception using errcode = '40001', message = 'REVIEW_ACTIVE';
  end if;
  if v_review_job_id is distinct from p_expected_review_job_id
    or v_review_status is distinct from p_expected_review_status then
    raise exception using errcode = '40001', message = 'REVIEW_STALE';
  end if;
  -- Read findings after taking the fence, while the locked article still
  -- guarantees this is the intended current head. Under READ COMMITTED the
  -- check sees any findings committed by an earlier holder of the fence.
  perform pg_catalog.pg_advisory_xact_lock(public.editorial_finding_lock_key(v_revision.id));
  select count(*) into v_expected_count from public.review_findings f where f.revision_id = v_revision.id and f.job_id = v_review_job_id;
  select count(distinct acknowledged.id) into v_given_count
    from unnest(coalesce(p_acknowledged_finding_ids, '{}')) as acknowledged(id);
  if v_expected_count <> v_given_count or v_given_count <> coalesce(cardinality(p_acknowledged_finding_ids), 0) or exists (
    select 1 from public.review_findings f where f.revision_id = v_revision.id and f.job_id = v_review_job_id
      and not (f.id = any(coalesce(p_acknowledged_finding_ids, '{}')))
  ) or exists (
    select 1 from unnest(coalesce(p_acknowledged_finding_ids, '{}')) as acknowledged(id)
      where not exists (select 1 from public.review_findings f where f.id = acknowledged.id and f.revision_id = v_revision.id and f.job_id = v_review_job_id)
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

  -- Explicit withdrawal makes the former translated URL unavailable.
  -- Preserve the exact withdrawn snapshot privately before reusing the
  -- locale's publication row for a new original.
  insert into public.article_edition_archive(article_id, snapshot)
    select p.article_id, to_jsonb(p) from public.publications p
    where p.article_id = v_revision.article_id and p.locale = v_source_locale
      and p.withdrawn_at is not null and p.source_revision_id is not null;

  -- Allocation and historical classification run under the locked article.
  select coalesce(max(publication_version), 0) + 1 into v_version
    from public.publication_outbox where article_id = v_revision.article_id;
  v_event_id := gen_random_uuid();

  insert into public.publications(article_id, revision_id, locale, title, slug, body, tags, hash, source_revision_id, source_pt_revision_id, published_at, withdrawn_at)
    values (v_revision.article_id, v_revision.id, v_revision.locale, v_revision.title, v_revision.slug,
      v_revision.body, v_revision.tags, v_revision.hash, v_revision.source_revision_id, v_revision.source_pt_revision_id, now(), null)
    on conflict (article_id, locale) do update set
      revision_id = excluded.revision_id, title = excluded.title, slug = excluded.slug,
      body = excluded.body, tags = excluded.tags, hash = excluded.hash,
      source_revision_id = excluded.source_revision_id, source_pt_revision_id = excluded.source_pt_revision_id,
      published_at = case when public.publications.revision_id = excluded.revision_id and public.publications.withdrawn_at is null
        then public.publications.published_at else excluded.published_at end, withdrawn_at = null
    returning * into v_publication;

  -- An unusual legacy array can still be published and copied faithfully.
  -- Dispatch validates the contract and fails only the delivery if invalid.
  insert into public.publication_outbox(event_id,article_id,publication_id,revision_id,publication_version,published_at,slug,snapshot)
    values (v_event_id,v_publication.article_id,v_publication.id,v_publication.revision_id,v_version,
      v_publication.published_at,v_publication.slug,
      jsonb_build_object('schemaVersion',1,'eventId',v_event_id,
        'eventType',case when not (v_lifecycle->>'wasPublished')::boolean then 'article.published' else 'article.updated' end,
        'articleId',v_publication.article_id,'publicationId',v_publication.id,'revisionId',v_publication.revision_id,
        'publicationVersion',v_version,'publishedAt',v_publication.published_at,'contentHash',v_publication.hash,
        'locale',v_publication.locale,'title',v_publication.title,'bodyMarkdown',v_publication.body,
        'tags',to_jsonb(v_publication.tags),'imageUrl',null));
  return v_publication.id;
end;
$$;

revoke all on function public.approve_and_publish_review_v2(uuid,text,uuid[],uuid,text) from public, anon, authenticated, service_role;
revoke all on function public.approve_and_publish_review_v3(uuid,text,uuid[],uuid,text,text) from public, anon, authenticated, service_role;
grant execute on function public.approve_and_publish_review_v3(uuid,text,uuid[],uuid,text,text) to authenticated;

commit;
