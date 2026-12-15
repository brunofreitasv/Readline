-- Do not derive the public original from articles.source_locale: changing a
-- private draft can never change which frozen publication is the original.
create index publications_active_original_article_idx on public.publications (article_id)
  where withdrawn_at is null and source_revision_id is null and edition_kind = 'legacy';

create function public.read_unified_public_archive(
  p_kind text, p_query text, p_tag text, p_offset integer, p_limit integer, p_topics boolean
) returns jsonb language sql stable security invoker set search_path = '' as $$
  with archive as not materialized (
    select p.id, p.locale, p.title, p.slug, p.published_at, p.tags, p.summary
    from public.publications p
    where p.withdrawn_at is null and p.source_revision_id is null and p.edition_kind = 'legacy'
      -- Two independently published originals have no safe winner. Leave
      -- their exact URLs intact, exclude both here, and report for review.
      and not exists (
        select 1 from public.publications conflict
        where conflict.article_id = p.article_id and conflict.id <> p.id
          and conflict.withdrawn_at is null and conflict.source_revision_id is null and conflict.edition_kind = 'legacy'
      )
      -- Preserve existing project membership when the tag was set only on
      -- an active historical edition. Display and filter only the original.
      and (p_kind = 'all' or (p_kind in ('blog', 'projects')
        and (p_kind = 'projects') = exists (
          select 1 from public.publications tagged
          where tagged.article_id = p.article_id and tagged.withdrawn_at is null
            and public.has_blog_project_tag(tagged.tags)
        )))
  ), page_size as (
    select least(greatest(1, p_limit), case when p_kind = 'all' then 500 else 24 end) as size
  ), page_window as (
    select * from archive a
    where (coalesce(p_tag, '') = '' or a.tags @> array[p_tag])
      and (coalesce(p_query, '') = ''
        or strpos(lower(a.title), lower(left(p_query, 100))) > 0
        or strpos(lower(a.summary), lower(left(p_query, 100))) > 0)
    order by a.published_at desc, a.id desc
    offset greatest(0, p_offset)
    limit (select size + 1 from page_size)
  ), page as (
    select * from page_window
    order by published_at desc, id desc
    limit (select size from page_size)
  )
  select jsonb_build_object(
    'items', coalesce((select jsonb_agg(to_jsonb(page) order by published_at desc, id desc) from page), '[]'::jsonb),
    'hasMore', (select count(*) > (select size from page_size) from page_window),
    'topics', case when p_topics then coalesce((
      select jsonb_agg(topic order by topic)
      from (select distinct tag as topic from archive cross join lateral unnest(tags) tag where tag <> '') topics
    ), '[]'::jsonb) else '[]'::jsonb end
  );
$$;
revoke all on function public.read_unified_public_archive(text,text,text,integer,integer,boolean) from public, anon, authenticated;
grant execute on function public.read_unified_public_archive(text,text,text,integer,integer,boolean) to anon, authenticated, service_role;

-- Operational report containing only identifiers/locales of active ambiguous
-- publications, not any unpublished content. No automatic rewrites.
create function public.audit_unified_public_archive()
returns table(article_id uuid, locales text[])
language sql stable security invoker set search_path = '' as $$
  select p.article_id, array_agg(p.locale order by p.locale)
  from public.publications p
  where p.withdrawn_at is null and p.source_revision_id is null and p.edition_kind = 'legacy'
  group by p.article_id having count(*) > 1
  order by p.article_id;
$$;
revoke all on function public.audit_unified_public_archive() from public, anon, authenticated;
grant execute on function public.audit_unified_public_archive() to service_role;
