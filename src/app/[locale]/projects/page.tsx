import Link from 'next/link';
import { notFound } from 'next/navigation';
import { archiveHref, archiveParams } from '@/features/blog/archive-params';
import { ArchivePagination, ProjectCards } from '@/features/blog/archive-list';
import { isLocale, publicSectionPath, sectionMetadata } from '@/features/blog/metadata';
import { PublicShell, SectionIntro } from '@/features/blog/public-shell';
import { readBlogArchive } from '@/features/blog/queries';

type Props = { params: Promise<{ locale: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };
export const dynamic = 'force-dynamic';

export async function generateMetadata({ params }: Props) {
  const { locale } = await params;
  return isLocale(locale) ? sectionMetadata(locale, 'projects') : {};
}

export default async function Projects({ params, searchParams }: Props) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  const { page } = archiveParams(await searchParams);
  const filters = { page, query: '', tag: '' };
  const result = await readBlogArchive(locale, 'projects', filters);
  const pt = locale === 'pt';
  return <PublicShell locale={locale} section="projects">
    <SectionIntro locale={locale} section="projects" />
    {!result.ok ? <div className="portfolio-notice">
      <p>{pt ? 'Os projetos estão temporariamente indisponíveis.' : 'Projects are temporarily unavailable.'}</p>
      <a href={archiveHref(locale, 'projects', filters)}>{pt ? 'Tentar novamente' : 'Retry'}</a>
    </div> : <>
      {result.items.length ? <ProjectCards locale={locale} items={result.items} />
        : <div className="portfolio-notice">
          <p>{page === 1 ? (pt ? 'Ainda não há projetos publicados.' : 'No projects have been published yet.')
            : (pt ? 'Não há projetos nesta página.' : 'There are no projects on this page.')}</p>
          <Link href={publicSectionPath(locale, page === 1 ? 'blog' : 'projects')}>
            {page === 1 ? (pt ? 'Ver artigos' : 'Browse articles') : (pt ? 'Primeira página' : 'First page')}
          </Link>
        </div>}
      <ArchivePagination locale={locale} kind="projects" params={filters} hasMore={result.hasMore} />
    </>}
  </PublicShell>;
}
