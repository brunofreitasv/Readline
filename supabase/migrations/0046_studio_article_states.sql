begin;

create or replace function public.owner_studio_article_index()
returns table (
  id uuid, updated_at timestamptz, source_locale text, title text,
  working boolean, head_id uuid, live_id uuid, active_review_id uuid
)
language plpgsql security definer set search_path = '' as $$
declare v_owner uuid := auth.uid();
begin
  if v_owner is null or not exists (select 1 from public.owners o where o.user_id = v_owner) then
    raise exception using errcode = '42501', message = 'UNAUTHORIZED';
  end if;
  return query
  select a.id, a.updated_at, a.source_locale,
    coalesce(nullif(w.title,''), r.title),
    (w.article_id is not null and (w.base_revision_id is distinct from h.revision_id
      or (r.id is not null and (w.title,w.slug,w.body,w.tags) is distinct from (r.title,r.slug,r.body,r.tags)))),
    h.revision_id, p.revision_id, j.revision_id
  from public.articles a
  left join public.article_heads h on h.article_id=a.id and h.locale=a.source_locale
  left join public.article_revisions r on r.id=h.revision_id
  left join public.article_working_drafts w on w.article_id=a.id
  left join public.publications p on p.article_id=a.id and p.locale=a.source_locale and p.withdrawn_at is null
  left join lateral (
    select job.revision_id from public.jobs job
    where job.owner_id=v_owner and job.kind='review' and job.status in ('queued','running')
      and job.revision_id=h.revision_id order by job.created_at desc limit 1
  ) j on true
  where a.owner_id=v_owner and a.deleted_at is null
  order by a.updated_at desc;
end;
$$;
revoke all on function public.owner_studio_article_index() from public, anon, authenticated, service_role;
grant execute on function public.owner_studio_article_index() to authenticated;

commit;
