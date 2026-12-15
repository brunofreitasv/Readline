import Link from 'next/link';
import { archiveHref, archiveParams } from '@/features/blog/archive-params';
import { ArchiveFilters, ArchivePagination, ProjectCards } from '@/features/blog/archive-list';
import { publicSectionPath, sectionMetadata } from '@/features/blog/metadata';
import { PublicShell, SectionIntro } from '@/features/blog/public-shell';
import { readBlogArchive } from '@/features/blog/queries';
import { requireCanonicalSection, type PublicSectionProps } from '@/features/blog/section-route';

export const dynamic = 'force-dynamic';

export async function generateMetadata({ params }: PublicSectionProps) {
  return (await params).locale === 'pt' ? sectionMetadata('projects') : {};
}

export default async function Projects({ params, searchParams }: PublicSectionProps) {
  const input = await searchParams;
  requireCanonicalSection((await params).locale, 'projects', input);
  const filters = archiveParams(input);
  const result = await readBlogArchive('projects', filters, { topics: true });
  return <PublicShell section="projects">
    <SectionIntro section="projects" />
    <ArchiveFilters kind="projects" filters={filters} topics={result.ok ? result.topics : []} />
    {!result.ok ? <div className="portfolio-notice">
      <p>Os projetos estão temporariamente indisponíveis.</p>
      <a href={archiveHref('projects', filters)}>Tentar novamente</a>
    </div> : <>
      {result.items.length ? <ProjectCards items={result.items} />
        : <div className="portfolio-notice">
          {filters.page > 1 ? <><p>Não há projetos nesta página.</p>
            <Link href={archiveHref('projects', { ...filters, page: 1 })}>Primeira página</Link></>
            : filters.query || filters.tag
              ? <><p>Nenhum projeto corresponde aos filtros.</p>
                <Link href={publicSectionPath('projects')}>Limpar filtros</Link></>
              : <><p>Ainda não há projetos publicados.</p>
                <Link href={publicSectionPath('blog')}>Ver artigos</Link></>}
        </div>}
      <ArchivePagination kind="projects" params={filters} hasMore={result.hasMore} />
    </>}
  </PublicShell>;
}
