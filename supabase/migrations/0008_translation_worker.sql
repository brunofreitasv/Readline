create function public.finish_translation_job(
  p_job_id uuid, p_lease_token uuid, p_title text, p_slug text, p_body text, p_tags text[], p_hash text
) returns void language plpgsql security definer set search_path = '' as $$
declare
  v_job public.jobs%rowtype;
  v_source public.article_revisions%rowtype;
  v_revision_id uuid;
  v_expected_en uuid;
begin
  select * into v_job from public.jobs where id = p_job_id and kind = 'translation'
    and status = 'running' and lease_token = p_lease_token for update;
  if not found or v_job.lease_until <= clock_timestamp() then
    raise exception using errcode = '40001', message = 'STALE_LEASE';
  end if;
  if p_title is null or length(trim(p_title)) = 0 or length(p_title) > 1000
    or length(p_slug) > 200 or length(p_body) > 100000 or cardinality(p_tags) > 100
    or p_hash !~ '^[0-9a-f]{64}$' then
    raise exception using errcode = '22023', message = 'INVALID_TRANSLATION';
  end if;
  select r.* into v_source from public.article_revisions r
    join public.articles a on a.id = r.article_id
    where r.id = v_job.revision_id and r.locale = 'pt' and a.owner_id = v_job.owner_id and a.deleted_at is null;
  if not found then raise exception using errcode = 'P0002', message = 'NOT_FOUND'; end if;
  perform 1 from public.articles where id = v_source.article_id for update;
  if not exists (select 1 from public.article_heads where article_id = v_source.article_id
    and locale = 'pt' and revision_id = v_source.id) then
    raise exception using errcode = '40001', message = 'STALE_TRANSLATION';
  end if;
  v_expected_en := nullif(v_job.payload->>'expectedEnRevisionId', '')::uuid;
  if (select revision_id from public.article_heads where article_id = v_source.article_id and locale = 'en')
    is distinct from v_expected_en then
    raise exception using errcode = '40001', message = 'CONFLICT';
  end if;
  insert into public.article_revisions(article_id, locale, title, slug, body, tags, hash, source_pt_revision_id)
    values(v_source.article_id, 'en', p_title, p_slug, p_body, p_tags, p_hash, v_source.id)
    returning id into v_revision_id;
  insert into public.article_heads(article_id, locale, revision_id) values(v_source.article_id, 'en', v_revision_id)
    on conflict(article_id, locale) do update set revision_id = excluded.revision_id;
  update public.articles set updated_at = now() where id = v_source.article_id;
  update public.jobs set status = 'succeeded', error_code = null, lease_token = null, lease_until = null,
    checkpoint = jsonb_build_object('translationRevisionId', v_revision_id), updated_at = now()
    where id = v_job.id;
end;
$$;

revoke all on function public.finish_translation_job(uuid, uuid, text, text, text, text[], text) from public, anon, authenticated;
grant execute on function public.finish_translation_job(uuid, uuid, text, text, text, text[], text) to service_role;
