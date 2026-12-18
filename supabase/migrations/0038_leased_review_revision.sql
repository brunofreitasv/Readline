-- The worker does not need SELECT on the private article tables. Resolve
-- the immutable revision through its live review lease instead.
create function public.read_leased_review_revision(p_job_id uuid, p_lease_token uuid)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_job public.jobs%rowtype;
  v_revision jsonb;
begin
  select * into v_job from public.jobs
    where id = p_job_id and kind = 'review' and status = 'running'
      and lease_token = p_lease_token and lease_until > clock_timestamp();
  if not found then raise exception using errcode = '40001', message = 'STALE_LEASE'; end if;

  select jsonb_build_object(
    'id', r.id, 'article_id', r.article_id, 'locale', r.locale, 'title', r.title,
    'slug', r.slug, 'body', r.body, 'tags', r.tags, 'hash', r.hash,
    'source_revision_id', r.source_revision_id, 'created_at', r.created_at,
    'explicit_target_slug', r.explicit_target_slug
  ) into v_revision
    from public.article_revisions r join public.articles a on a.id = r.article_id
    join public.article_heads h on h.article_id = a.id and h.locale = a.source_locale and h.revision_id = r.id
    where r.id = v_job.revision_id and r.locale = a.source_locale and r.source_revision_id is null
      and a.owner_id = v_job.owner_id and a.deleted_at is null;
  if not found then raise exception using errcode = '40001', message = 'STALE_REVISION'; end if;
  return v_revision;
end;
$$;

revoke all on function public.read_leased_review_revision(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.read_leased_review_revision(uuid,uuid) to service_role;
