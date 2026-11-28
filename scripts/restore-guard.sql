lock table public.articles, public.article_revisions, public.article_heads,
  public.publication_approvals, public.publications, public.site_settings, public.jobs in access exclusive mode;

do $restore$
begin
  if exists (select 1 from public.articles) or exists (select 1 from public.site_settings)
      or exists (select 1 from public.jobs) then
    raise exception 'Restore needs an empty target';
  end if;
end;
$restore$;
