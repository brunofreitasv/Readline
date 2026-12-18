import Link from 'next/link';
import { getInterfaceLocale } from '@/features/interface-language/service';
import { publicCopy } from '@/features/blog/interface-copy';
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
  const [locale, result] = await Promise.all([getInterfaceLocale(), readBlogArchive('blog', filters, { topics: true })]);
  const copy = publicCopy[locale].archive;
  const labels = copy.blog;

  return <PublicShell section="blog" locale={locale}>
    <SectionIntro section="blog" locale={locale} />
    <ArchiveFilters kind="blog" locale={locale} filters={filters} topics={result.ok ? result.topics : []} />
    {!result.ok ? <div className="portfolio-notice">
      <p>{labels.failed}</p>
      <a href={archiveHref('blog', filters)}>{copy.retry}</a>
    </div> : <>
      {result.items.length ? <ArchiveRows items={result.items} locale={locale} grouped />
        : <div className="portfolio-notice">
          {filters.page > 1 ? <><p>{labels.outOfRange}</p>
            <Link href={archiveHref('blog', { ...filters, page: 1 })}>{copy.first}</Link></>
            : filters.query || filters.tag
              ? <><p>{labels.noMatches}</p>
                <Link href={publicSectionPath('blog')}>{copy.clear}</Link></>
              : <><p>{labels.empty}</p>
                <Link href={publicSectionPath('projects')}>{labels.other}</Link></>}
        </div>}
      <ArchivePagination kind="blog" locale={locale} params={filters} hasMore={result.hasMore} />
    </>}
  </PublicShell>;
}
