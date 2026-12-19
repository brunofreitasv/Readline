begin;

alter table public.publication_approvals add column release_request_token text;

-- Both owner preview and service confirmation use the same authorized review snapshot.
create function public.review_attempts_snapshot(p_revision_id uuid,p_owner_id uuid)
returns jsonb language plpgsql stable set search_path = '' as $$
declare
  v_editorial public.jobs;
  v_factual public.jobs;
begin
  select j.* into v_editorial from public.jobs j where j.revision_id = p_revision_id and j.owner_id = p_owner_id
    and j.kind = 'review' and j.review_scope in ('full','editorial') order by j.review_generation desc limit 1;
  select j.* into v_factual from public.jobs j where j.revision_id = p_revision_id and j.owner_id = p_owner_id
    and j.kind = 'review' and j.review_scope in ('full','factual') order by j.review_generation desc limit 1;

  return jsonb_build_object(
    'editorial', case when v_editorial.id is not null then jsonb_build_object(
      'jobId',v_editorial.id,'status',public.review_phase_status(v_editorial,'editorial'),'generation',v_editorial.review_generation) end,
    'factual', case when v_factual.id is not null then jsonb_build_object(
      'jobId',v_factual.id,'status',public.review_phase_status(v_factual,'factual'),'generation',v_factual.review_generation) end,
    'observedSearch', case when jsonb_typeof(v_factual.checkpoint->'calls') = 'array' then exists (
      select 1 from jsonb_array_elements(v_factual.checkpoint->'calls') as c(call)
        where jsonb_typeof(c.call#>'{usage,searchRequests}') = 'number'
          and (c.call#>'{usage,searchRequests}') <> '0'::jsonb
    ) else false end,
    'results', jsonb_build_object(
      'editorial', public.review_phase_origin(p_revision_id,'editorial'),
      'factual', public.review_phase_origin(p_revision_id,'factual'),
      'legacy', public.review_phase_origin(p_revision_id,'legacy')));
end;
$$;

create or replace function public.owner_review_attempts(p_revision_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_owner uuid := auth.uid();
begin
  if v_owner is null or not exists (select 1 from public.owners where user_id = v_owner) then
    raise exception using errcode = '42501', message = 'UNAUTHORIZED';
  end if;
  if not exists (select 1 from public.article_revisions r join public.articles a on a.id = r.article_id
    join public.article_heads h on h.article_id = a.id and h.locale = a.source_locale and h.revision_id = r.id
    where r.id = p_revision_id and a.owner_id = v_owner and a.deleted_at is null
      and r.locale = a.source_locale and r.source_revision_id is null) then
    raise exception using errcode = '40001', message = 'STALE';
  end if;

  return public.review_attempts_snapshot(p_revision_id,v_owner);
end;
$$;

create or replace function public.publication_requirements_snapshot(
  p_revision public.article_revisions, p_owner uuid, p_lifecycle_token text
) returns jsonb language plpgsql stable set search_path = '' as $$
declare
  v_attempts jsonb := public.review_attempts_snapshot(p_revision.id,p_owner);
  v_factual_job uuid := (v_attempts#>>'{results,factual}')::uuid;
  v_coverage jsonb := public.review_coverage_state(p_revision.id);
  v_latest public.jobs%rowtype;
  v_ids uuid[];
  v_failed_claims uuid[];
  v_gap boolean;
begin
  select j.* into v_latest from public.jobs j where j.revision_id = p_revision.id
    and j.owner_id = p_owner and j.kind = 'review' order by j.review_generation desc limit 1;
  -- A linked claim is rechecked on the revision that accepted its correction.
  -- Keep each failed attempt until that claim or a newer general check completes.
  with scoped as (
    select distinct on (j.review_finding_id) j.id, j.revision_id, j.review_generation,
      r.created_at as revision_created_at,
      j.status = 'succeeded' and public.review_phase_status(j, 'factual') = 'completed' as completed
    from public.jobs j
    join public.article_revisions r on r.id = j.revision_id
    where j.owner_id = p_owner and j.kind = 'review' and j.review_scope = 'claim'
      and j.status not in ('queued', 'running')
      and r.article_id = p_revision.article_id and r.locale = p_revision.locale and r.source_revision_id is null
      and (r.id = p_revision.id or public.review_same_visible(r.id, p_revision.id)
        or public.review_claim_anchor_matches(r.id, p_revision.id, j.payload->>'claimQuote'))
    order by j.review_finding_id, j.review_generation desc
  ), general as (
    select j.*, r.created_at as revision_created_at
    from public.review_coverage_jobs(p_revision.id) coverage
    join public.jobs j on j.id = coverage.general_id
    join public.article_revisions r on r.id = j.revision_id
    where public.review_phase_status(j, 'factual') = 'completed'
  )
  select coalesce(array_agg(scoped.id order by scoped.id), '{}') into v_failed_claims
  from scoped
  where not scoped.completed
    and not exists (
      select 1 from general where
        (general.revision_id = scoped.revision_id and general.review_generation > scoped.review_generation)
        or (general.revision_id <> scoped.revision_id and
          (general.revision_id = p_revision.id or general.revision_created_at > scoped.revision_created_at))
    );
  v_gap := (v_coverage->>'gap')::boolean or cardinality(v_failed_claims) > 0;

  select coalesce(array_agg(expected.id order by expected.id), '{}') into v_ids from (
    select f.id from public.review_findings f
      where f.revision_id = p_revision.id and f.job_id = v_factual_job and f.phase = 'factual'
        and f.outcome in ('challenged', 'mixed', 'insufficient')
        and not exists (
          select 1 from public.review_superseded_factual_findings(p_revision.id, p_owner) superseded(id)
            where superseded.id = f.id
        )
    union
    select (c.finding->>'id')::uuid from public.review_continuity_rows(p_revision.id, p_owner, v_factual_job) c
      where c.finding->>'outcome' in ('challenged', 'mixed', 'insufficient')
  ) expected;

  return jsonb_build_object('ids', v_ids, 'gap', v_gap,
    'token', encode(sha256(convert_to(jsonb_build_array(p_revision.id, p_revision.hash, p_lifecycle_token,
      v_latest.id, v_latest.status, v_latest.review_generation, v_attempts, v_coverage, v_failed_claims, v_gap, v_ids)::text, 'UTF8')), 'hex'));
end;
$$;

-- The worker can consume only destinations in its current runtime mode.
-- Capture the selected targets once and use that same result for the confirmation and event.
create function public.publication_effects_snapshot(p_owner_id uuid,p_article_id uuid,
  p_requires_approval boolean,p_runtime_mode text) returns jsonb
language sql stable set search_path = '' as $$
  with settings as (
    select * from public.buffer_settings where owner_id = p_owner_id
  ), destinations as (
    select coalesce(jsonb_agg(jsonb_build_object('channelId',c.channel_id,'name',c.name,'service',c.service,
      'effect',case when p_requires_approval then 'approve' when s.mode = 'live' then 'queue' else 'draft' end)
      order by c.channel_id), '[]'::jsonb) as channels
    from settings s join public.buffer_channels c on c.owner_id = s.owner_id
    where s.enabled and s.account_id is not null and s.organization_id is not null
      and s.mode = p_runtime_mode and c.selected
  )
  select jsonb_build_object(
    'token',encode(sha256(convert_to(jsonb_build_array(p_article_id,p_requires_approval,p_runtime_mode,
      coalesce(s.enabled,false),coalesce(s.generation,0),coalesce(s.mode,'draft'),
      s.account_id,s.organization_id,d.channels)::text,'UTF8')),'hex'),
    'accountId',s.account_id,'organizationId',s.organization_id,'generation',s.generation,'mode',s.mode,
    'channels',d.channels)
  from destinations d left join settings s on true;
$$;

create function public.owner_publication_effects(p_owner_id uuid,p_article_id uuid,p_runtime_mode text) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_source_locale text;
  v_lifecycle jsonb;
begin
  if not exists (select 1 from public.owners where user_id = p_owner_id) then
    raise exception using errcode = '42501', message = 'UNAUTHORIZED';
  end if;
  select source_locale into v_source_locale from public.articles
    where id = p_article_id and owner_id = p_owner_id and deleted_at is null;
  if not found then raise exception using errcode = 'P0002', message = 'NOT_FOUND'; end if;
  v_lifecycle := public.publication_lifecycle_snapshot(p_article_id,v_source_locale);
  return public.publication_effects_snapshot(p_owner_id,p_article_id,
    (v_lifecycle->>'wasPublished')::boolean,p_runtime_mode) - array['accountId','organizationId','generation','mode'];
end;
$$;

create function public.approve_and_publish_review_v5(
  p_owner_id uuid,
  p_revision_id uuid,
  p_expected_hash text,
  p_acknowledged_finding_ids uuid[],
  p_expected_review_job_id uuid,
  p_expected_review_status text,
  p_expected_lifecycle_token text,
  p_acknowledged_gap boolean,
  p_expected_requirements_token text,
  p_expected_effects_token text,
  p_runtime_mode text
) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_revision public.article_revisions%rowtype;
  v_publication_id uuid;
  v_source_locale text;
  v_review_job_id uuid;
  v_review_status text;
  v_requirements jsonb;
  v_expected_ids uuid[];
  v_publication public.publications%rowtype;
  v_event_id uuid;
  v_version bigint;
  v_lifecycle jsonb;
  v_effects jsonb;
  v_request_token text;
begin
  if p_owner_id is null or not exists (select 1 from public.owners where user_id = p_owner_id) then
    raise exception using errcode = '42501', message = 'UNAUTHORIZED';
  end if;
  select r.* into v_revision
    from public.article_revisions r join public.articles a on a.id = r.article_id
    where r.id = p_revision_id and a.owner_id = p_owner_id and a.deleted_at is null for update of a;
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

  -- Retry the original request while that exact release is still live.
  -- Runtime mode is read anew by the server and only matters for a new event.
  v_request_token := encode(sha256(convert_to(jsonb_build_array(v_revision.id, p_expected_hash,
    p_expected_review_job_id, p_expected_review_status, p_expected_lifecycle_token, p_acknowledged_gap,
    p_expected_requirements_token, p_expected_effects_token,
    case when p_acknowledged_finding_ids is not null then
      array(select id from unnest(p_acknowledged_finding_ids) as given(id) order by id)
    end)::text,'UTF8')), 'hex');
  select p.id into v_publication_id from public.publications p
    join public.publication_approvals ack on ack.revision_id = p.revision_id and ack.locale = p.locale
    where p.article_id = v_revision.article_id and p.locale = v_revision.locale and p.revision_id = v_revision.id
      and p.hash = p_expected_hash and p.withdrawn_at is null and ack.approved_by = p_owner_id
      and ack.release_request_token = v_request_token;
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
  if public.editorial_review_active(v_revision.id) then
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
  v_requirements := public.publication_requirements_snapshot(v_revision, p_owner_id, v_lifecycle->>'lifecycleToken');
  if p_expected_requirements_token is distinct from v_requirements->>'token' then
    raise exception using errcode = '40001', message = 'REVIEW_STALE';
  end if;
  v_expected_ids := array(select id::uuid from jsonb_array_elements_text(v_requirements->'ids') as required(id) order by id::uuid);
  if p_acknowledged_gap is distinct from (v_requirements->>'gap')::boolean
    or p_acknowledged_finding_ids is null
    or v_expected_ids <> array(select id from unnest(p_acknowledged_finding_ids) as given(id) order by id) then
    raise exception using errcode = '22023', message = 'FINDINGS_UNACKNOWLEDGED';
  end if;

  -- A fresh read of an already live revision has no release side effects.
  select id into v_publication_id from public.publications where article_id = v_revision.article_id
    and locale = v_revision.locale and revision_id = v_revision.id
    and hash = p_expected_hash and withdrawn_at is null;
  if found then return v_publication_id; end if;

  -- Settings writers lock this same row before changing the binding or channel selection.
  insert into public.buffer_settings(owner_id) values (p_owner_id) on conflict do nothing;
  perform 1 from public.buffer_settings where owner_id = p_owner_id for update;
  v_effects := public.publication_effects_snapshot(p_owner_id, v_revision.article_id,
    (v_lifecycle->>'wasPublished')::boolean, p_runtime_mode);
  if p_expected_effects_token is distinct from v_effects->>'token' then
    raise exception using errcode = '40001', message = 'EFFECTS_STALE';
  end if;

  insert into public.publication_approvals(article_id, revision_id, locale, revision_hash,
      acknowledged_finding_ids, acknowledged_gap, requirements_token, release_request_token, approved_by)
    values (v_revision.article_id, v_revision.id, v_revision.locale, v_revision.hash,
      v_expected_ids, p_acknowledged_gap, p_expected_requirements_token, v_request_token, p_owner_id)
    on conflict (revision_id, locale) do update set
      acknowledged_finding_ids = excluded.acknowledged_finding_ids,
      acknowledged_gap = excluded.acknowledged_gap,
      requirements_token = excluded.requirements_token,
      release_request_token = excluded.release_request_token,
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
  insert into public.buffer_destinations(event_id,owner_id,account_id,organization_id,channel_id,service,
    channel_name,generation,mode,requires_approval)
    select v_event_id,p_owner_id,v_effects->>'accountId',v_effects->>'organizationId',c."channelId",c.service,
      c.name,(v_effects->>'generation')::int,v_effects->>'mode',c.effect = 'approve'
    from jsonb_to_recordset(v_effects->'channels') as c("channelId" text,service text,name text,effect text);
  if found then
    insert into public.jobs(owner_id,revision_id,kind,publication_event_id)
      values(p_owner_id,v_revision.id,'distribution_preview',v_event_id);
  end if;
  return v_publication.id;
end;
$$;
revoke all on function public.review_attempts_snapshot(uuid,uuid),
  public.publication_effects_snapshot(uuid,uuid,boolean,text),
  public.owner_publication_effects(uuid,uuid,text),
  public.approve_and_publish_review_v4(uuid,text,uuid[],uuid,text,text,boolean,text),
  public.approve_and_publish_review_v5(uuid,uuid,text,uuid[],uuid,text,text,boolean,text,text,text)
  from public, anon, authenticated, service_role;
-- Only the Studio server can attest the runtime mode. The explicit owner is
-- verified by the server action and scoped again by each SQL entry point.
grant execute on function public.owner_publication_effects(uuid,uuid,text),
  public.approve_and_publish_review_v5(uuid,uuid,text,uuid[],uuid,text,text,boolean,text,text,text) to service_role;

commit;
