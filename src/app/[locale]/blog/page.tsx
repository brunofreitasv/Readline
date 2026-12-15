import Link from 'next/link';
import { archiveHref, archiveParams } from '@/features/blog/archive-params';
import { ArchiveFilters, ArchivePagination, ArchiveRows } from '@/features/blog/archive-list';
import { publicSectionPath, sectionMetadata } from '@/features/blog/metadata';
import { PublicShell, SectionIntro } from '@/features/blog/public-shell';
import { readBlogArchive } from '@/features/blog/queries';
import { requireCanonicalSection, type PublicSectionProps } from '@/features/blog/section-route';

export const dynamic = 'force-dynamic';

export async function generateMetadata({ params }: PublicSectionProps) {
  return (await params).locale === 'pt' ? sectionMetadata('blog') : {};
}

export default async function Blog({ params, searchParams }: PublicSectionProps) {
  const input = await searchParams;
  requireCanonicalSection((await params).locale, 'blog', input);
  const filters = archiveParams(input);
  const result = await readBlogArchive('blog', filters, { topics: true });

  return <PublicShell section="blog">
    <SectionIntro section="blog" />
    <ArchiveFilters kind="blog" filters={filters} topics={result.ok ? result.topics : []} />
    {!result.ok ? <div className="portfolio-notice">
      <p>Os artigos estão temporariamente indisponíveis.</p>
      <a href={archiveHref('blog', filters)}>Tentar novamente</a>
    </div> : <>
      {result.items.length ? <ArchiveRows items={result.items} grouped />
        : <div className="portfolio-notice">
          {filters.page > 1 ? <><p>Não há artigos nesta página.</p>
            <Link href={archiveHref('blog', { ...filters, page: 1 })}>Primeira página</Link></>
            : filters.query || filters.tag
              ? <><p>Nenhum artigo corresponde aos filtros.</p>
                <Link href={publicSectionPath('blog')}>Limpar filtros</Link></>
              : <><p>Ainda não há artigos publicados.</p>
                <Link href={publicSectionPath('projects')}>Ver projetos</Link></>}
        </div>}
      <ArchivePagination kind="blog" params={filters} hasMore={result.hasMore} />
    </>}
  </PublicShell>;
}
