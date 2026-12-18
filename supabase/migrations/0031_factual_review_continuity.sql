begin;

-- Reuse is deliberately conservative: the original title, uniquely matched
-- quote, surrounding block, previous block and heading must all match.
create function public.review_quote_context(p_title text, p_body text, p_quote text)
returns text[] language plpgsql immutable strict set search_path = '' as $$
declare
  v_start integer := strpos(p_body, p_quote);
  v_block text;
  v_previous text := '';
  v_prefix text := '';
  v_heading text := '';
  v_line text;
  v_prior_line text := '';
  v_block_start integer;
  v_cursor integer := 1;
begin
  if p_quote = '' or v_start = 0 or strpos(substr(p_body, v_start + 1), p_quote) > 0 then return null; end if;
  -- Retain the exact delimiter lengths when identifying the quote's block.
  for v_block in select regexp_split_to_table(p_body, E'\\r?\\n[ \\t]*\\r?\\n(?:[ \\t]*\\r?\\n)*') loop
    if v_block = '' then continue; end if;
    v_block_start := v_cursor - 1 + strpos(substr(p_body, v_cursor), v_block);
    if v_start >= v_block_start and v_start + length(p_quote) <= v_block_start + length(v_block) then
      v_prefix := substr(p_body, 1, v_start - 1);
      for v_line in select regexp_split_to_table(v_prefix, E'\\r?\\n') loop
        if v_line ~ '^[ ]{0,3}#{1,6}([[:blank:]]|$)' then v_heading := v_line;
        elsif v_line ~ '^[ ]{0,3}(=+|-+)[[:blank:]]*$' and btrim(v_prior_line) <> '' then
          v_heading := v_prior_line || E'\n' || v_line;
        end if;
        v_prior_line := v_line;
      end loop;
      return array[p_title,v_heading,v_previous,v_block];
    end if;
    v_cursor := v_block_start + length(v_block);
    v_previous := v_block;
  end loop;
  return null;
end;
$$;

-- One useful prior result per literal quote. New material evidence for the
-- current context supersedes prior evidence; an insufficient fresh check
-- must not erase a prior material contradiction or qualification.
create function public.review_continuity_rows(p_revision_id uuid, p_owner uuid, p_current_job uuid)
returns table(finding jsonb, reuse_material boolean) language sql stable set search_path = '' as $$
  with target as (
    select r.* from public.article_revisions r
    join public.articles a on a.id = r.article_id and a.owner_id = p_owner and a.deleted_at is null and a.source_locale = r.locale
    join public.article_heads h on h.revision_id = r.id and h.article_id = a.id and h.locale = r.locale
    where r.id = p_revision_id and r.source_revision_id is null
  ), prior as materialized (
    select f.*, old.created_at as revision_created_at, j.review_generation, j.status as job_status,
      coalesce(public.review_quote_context(old.title,old.body,f.quote) = public.review_quote_context(t.title,t.body,f.quote),false) as same_context,
      f.outcome in ('supported','challenged','mixed') and f.evidence <> '[]'::jsonb as material
    from target t
    join public.article_revisions old on old.article_id = t.article_id and old.locale = t.locale and old.source_revision_id is null
    join public.review_findings f on f.revision_id = old.id and f.phase = 'factual'
    join public.jobs j on j.id = f.job_id and j.revision_id = old.id and j.owner_id = p_owner and j.kind = 'review'
    where (old.id <> t.id or j.id is distinct from p_current_job)
      and f.quote <> '' and strpos(t.body,f.quote) > 0
      and not exists (
        select 1 from public.review_findings now_f
        where now_f.revision_id = t.id and now_f.job_id = p_current_job and now_f.phase = 'factual'
          and now_f.quote = f.quote and (now_f.outcome in ('supported','challenged','mixed') and now_f.evidence <> '[]'::jsonb
            and public.review_quote_context(t.title,t.body,f.quote) is not null
            or f.outcome = 'insufficient')
      )
  ), relevant as (
    select distinct on (p.quote) p.*
    from prior p
    -- Findings are committed between assessments while the older job is still
    -- queued/running. Never hide those warnings. Active prior support cannot
    -- supersede a warning or be used to skip a new assessment.
    where p.outcome in ('challenged','mixed','insufficient')
      or (p.same_context and p.material and p.job_status not in ('queued','running'))
    order by p.quote, (p.outcome = 'insufficient'), p.revision_created_at desc, p.revision_id desc,
      p.review_generation desc, p.created_at desc, p.id desc
  )
  select jsonb_build_object('id',r.id,'quote',r.quote,'category',r.category,'status',r.status,'explanation',r.explanation,
    'suggestion',case when r.same_context then r.suggestion else null end,'evidence',r.evidence,'decision',r.decision,
    'phase',r.phase,'editorialCategory',r.editorial_category,'outcome',r.outcome,'jobId',r.job_id,
    'sourceRevisionId',r.revision_id,'contextChanged',not r.same_context), r.same_context and r.material and r.job_status not in ('queued','running')
  from relevant r;
$$;

create function public.owner_review_continuity(p_revision_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_owner uuid := auth.uid(); v_job uuid;
begin
  if v_owner is null or not exists (select 1 from public.owners where user_id=v_owner) then
    raise exception using errcode='42501', message='UNAUTHORIZED';
  end if;
  if not exists (select 1 from public.article_revisions r join public.articles a on a.id=r.article_id
      where r.id=p_revision_id and a.owner_id=v_owner and a.deleted_at is null) then
    raise exception using errcode='P0002', message='NOT_FOUND';
  end if;
  if not exists (select 1 from public.article_revisions r join public.articles a on a.id=r.article_id
    join public.article_heads h on h.article_id=a.id and h.locale=a.source_locale and h.revision_id=r.id
    where r.id=p_revision_id and r.locale=a.source_locale and r.source_revision_id is null) then
    raise exception using errcode='40001', message='STALE';
  end if;
  select id into v_job from public.jobs where revision_id=p_revision_id and owner_id=v_owner and kind='review'
    order by review_generation desc limit 1;
  return coalesce((select jsonb_agg(c.finding order by c.finding->>'quote')
    from public.review_continuity_rows(p_revision_id,v_owner,v_job) c),'[]'::jsonb);
end;
$$;

create function public.review_prior_claims(p_job_id uuid, p_lease_token uuid)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare v_job public.jobs%rowtype;
begin
  select * into v_job from public.jobs where id=p_job_id and kind='review' and status='running'
    and lease_token=p_lease_token and lease_until>clock_timestamp();
  if not found then raise exception using errcode='40001', message='STALE_LEASE'; end if;
  if not exists (select 1 from public.article_revisions r join public.articles a on a.id=r.article_id
    join public.article_heads h on h.article_id=a.id and h.locale=a.source_locale and h.revision_id=r.id
    where r.id=v_job.revision_id and r.locale=a.source_locale and r.source_revision_id is null
      and a.owner_id=v_job.owner_id and a.deleted_at is null) then
    raise exception using errcode='40001', message='STALE_REVISION';
  end if;
  return coalesce((select jsonb_agg(jsonb_build_object('quote',c.finding->'quote','outcome',c.finding->'outcome',
    'sourceRevisionId',c.finding->'sourceRevisionId')) from public.review_continuity_rows(v_job.revision_id,v_job.owner_id,v_job.id) c
    where c.reuse_material),'[]'::jsonb);
end;
$$;

revoke all on function public.review_quote_context(text,text,text), public.review_continuity_rows(uuid,uuid,uuid),
  public.owner_review_continuity(uuid), public.review_prior_claims(uuid,uuid) from public, anon, authenticated, service_role;
grant execute on function public.owner_review_continuity(uuid) to authenticated;
grant execute on function public.review_prior_claims(uuid,uuid) to service_role;

create or replace function public.approve_and_publish_review_v3(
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
  v_expected_ids uuid[];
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
  select coalesce(array_agg(expected.id order by expected.id), '{}') into v_expected_ids from (
    select f.id from public.review_findings f where f.revision_id = v_revision.id and f.job_id = v_review_job_id
    union
    select (c.finding->>'id')::uuid from public.review_continuity_rows(v_revision.id,v_owner,v_review_job_id) c
      where c.finding->>'outcome' in ('challenged','mixed','insufficient')
  ) expected;
  select count(distinct acknowledged.id) into v_given_count
    from unnest(coalesce(p_acknowledged_finding_ids, '{}')) as acknowledged(id);
  if cardinality(v_expected_ids) <> v_given_count
    or v_given_count <> coalesce(cardinality(p_acknowledged_finding_ids), 0)
    or not (v_expected_ids <@ coalesce(p_acknowledged_finding_ids, '{}')) then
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
  insert into public.publication_outbox(event_id,article_id,publication_id,revision_id,publication_version,published_at,slug,snapshot,distribution_legacy)
    values (v_event_id,v_publication.article_id,v_publication.id,v_publication.revision_id,v_version,
      v_publication.published_at,v_publication.slug,
      jsonb_build_object('schemaVersion',1,'eventId',v_event_id,
        'eventType',case when not (v_lifecycle->>'wasPublished')::boolean then 'article.published' else 'article.updated' end,
        'articleId',v_publication.article_id,'publicationId',v_publication.id,'revisionId',v_publication.revision_id,
        'publicationVersion',v_version,'publishedAt',v_publication.published_at,'contentHash',v_publication.hash,
        'locale',v_publication.locale,'title',v_publication.title,'bodyMarkdown',v_publication.body,
        'tags',to_jsonb(v_publication.tags),'imageUrl',null),false);
  perform public.snapshot_buffer_distribution(v_event_id,v_owner,v_revision.id,(v_lifecycle->>'wasPublished')::boolean);
  return v_publication.id;
end;
$$;

commit;
