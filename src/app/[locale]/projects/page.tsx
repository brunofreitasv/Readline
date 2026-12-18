import Link from 'next/link';
import { getInterfaceLocale } from '@/features/interface-language/service';
import { publicCopy } from '@/features/blog/interface-copy';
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
  const [locale, result] = await Promise.all([getInterfaceLocale(), readBlogArchive('projects', filters, { topics: true })]);
  const copy = publicCopy[locale].archive;
  const labels = copy.projects;
  return <PublicShell section="projects" locale={locale}>
    <SectionIntro section="projects" locale={locale} />
    <ArchiveFilters kind="projects" locale={locale} filters={filters} topics={result.ok ? result.topics : []} />
    {!result.ok ? <div className="portfolio-notice">
      <p>{labels.failed}</p>
      <a href={archiveHref('projects', filters)}>{copy.retry}</a>
    </div> : <>
      {result.items.length ? <ProjectCards items={result.items} locale={locale} />
        : <div className="portfolio-notice">
          {filters.page > 1 ? <><p>{labels.outOfRange}</p>
            <Link href={archiveHref('projects', { ...filters, page: 1 })}>{copy.first}</Link></>
            : filters.query || filters.tag
              ? <><p>{labels.noMatches}</p>
                <Link href={publicSectionPath('projects')}>{copy.clear}</Link></>
              : <><p>{labels.empty}</p>
                <Link href={publicSectionPath('blog')}>{labels.other}</Link></>}
        </div>}
      <ArchivePagination kind="projects" locale={locale} params={filters} hasMore={result.hasMore} />
    </>}
  </PublicShell>;
}
