import Link from 'next/link';
import { notFound } from 'next/navigation';
import { archiveHref, archiveParams } from '@/features/blog/archive-params';
import { ArchivePagination, ArchiveRows } from '@/features/blog/archive-list';
import { isLocale, publicSectionPath, sectionMetadata } from '@/features/blog/metadata';
import { PublicShell, SectionIntro } from '@/features/blog/public-shell';
import { readBlogArchive } from '@/features/blog/queries';

type Props = { params: Promise<{ locale: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };
export const dynamic = 'force-dynamic';

export async function generateMetadata({ params }: Props) {
  const { locale } = await params;
  return isLocale(locale) ? sectionMetadata(locale, 'blog') : {};
}

export default async function Blog({ params, searchParams }: Props) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  const filters = archiveParams(await searchParams);
  const result = await readBlogArchive(locale, 'blog', filters, { topics: true });
  const base = publicSectionPath(locale, 'blog');
  const pt = locale === 'pt';
  const topics = new Set(result.ok ? result.topics : []);
  if (filters.tag) topics.add(filters.tag);

  return <PublicShell locale={locale} section="blog">
    <SectionIntro locale={locale} section="blog" />
    <form className="portfolio-filter" action={base} method="get" role="search" aria-label={pt ? 'Buscar artigos' : 'Find articles'}>
      <label>{pt ? 'Buscar artigos' : 'Search articles'}
        <input name="q" type="search" defaultValue={filters.query} maxLength={100} />
      </label>
      <label>{pt ? 'Assunto' : 'Topic'}
        <select name="tag" defaultValue={filters.tag}>
          <option value="">{pt ? 'Todos os assuntos' : 'All topics'}</option>
          {[...topics].map((topic) => <option key={topic} value={topic}>{topic}</option>)}
        </select>
      </label>
      <button>{pt ? 'Buscar' : 'Search'}</button>
    </form>
    {!result.ok ? <div className="portfolio-notice">
      <p>{pt ? 'Os artigos estão temporariamente indisponíveis.' : 'Articles are temporarily unavailable.'}</p>
      <a href={archiveHref(locale, 'blog', filters)}>{pt ? 'Tentar novamente' : 'Retry'}</a>
    </div> : <>
      {result.items.length ? <ArchiveRows locale={locale} items={result.items} grouped />
        : <div className="portfolio-notice">
          {filters.page > 1 ? <><p>{pt ? 'Não há artigos nesta página.' : 'There are no articles on this page.'}</p>
            <Link href={archiveHref(locale, 'blog', { ...filters, page: 1 })}>{pt ? 'Primeira página' : 'First page'}</Link></>
            : filters.query || filters.tag
              ? <><p>{pt ? 'Nenhum artigo corresponde aos filtros.' : 'No articles match these filters.'}</p>
                <Link href={base}>{pt ? 'Limpar filtros' : 'Clear filters'}</Link></>
              : <><p>{pt ? 'Ainda não há artigos publicados.' : 'No articles have been published yet.'}</p>
                <Link href={publicSectionPath(locale, 'projects')}>{pt ? 'Ver projetos' : 'Browse projects'}</Link></>}
        </div>}
      <ArchivePagination locale={locale} kind="blog" params={filters} hasMore={result.hasMore} />
    </>}
  </PublicShell>;
}
