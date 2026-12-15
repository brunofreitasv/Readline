import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { getPublicSiteProfile } from '@/features/settings/service';
import { legacyArchiveHref } from '@/features/blog/archive-params';
import { ArchiveRows, PublicationDate } from '@/features/blog/archive-list';
import { isLocale, languageTag, localePath, publicSectionPath, sectionMetadata } from '@/features/blog/metadata';
import { homepageOriginal } from '@/features/blog/section-language';
import { PublicShell, SocialLinks } from '@/features/blog/public-shell';
import { getPublished, readBlogArchive } from '@/features/blog/queries';

type Props = { params: Promise<{ locale: string }>; searchParams: Promise<{ tag?: string | string[] }> };
export const dynamic = 'force-dynamic';

const copy = {
  pt: {
    eyebrow: 'Engenharia de software / Inteligência artificial',
    headline: 'Engenharia na fronteira.',
    description: 'Como os sistemas inteligentes estão mudando a maneira de criar software.',
    featured: 'Ensaio em destaque', read: 'Ler ensaio', duration: 'min de leitura',
    latest: 'Publicações recentes', all: 'Todos os artigos',
    failed: 'Artigos temporariamente indisponíveis.', empty: 'Ainda não há artigos publicados.',
  },
  en: {
    eyebrow: 'Software engineering / Artificial intelligence',
    headline: 'Engineering at the frontier.',
    description: 'Exploring how intelligent systems are changing the way we build software.',
    featured: 'Featured essay', read: 'Read essay', duration: 'min read',
    latest: 'Latest writing', all: 'All articles',
    failed: 'Articles are temporarily unavailable.', empty: 'No articles have been published yet.',
  },
} as const;

function featuredExcerpt(summary: string, locale: keyof typeof copy) {
  const [first] = new Intl.Segmenter(locale, { granularity: 'sentence' }).segment(summary);
  const sentence = first?.segment.trim() ?? '';
  const limit = 160;
  if (sentence.length <= limit) return sentence;

  const excerpt = sentence.slice(0, limit).replace(/\s+\S*$/, '');
  return excerpt + '…';
}

export async function generateMetadata({ params }: Props) {
  const { locale } = await params;
  return isLocale(locale) ? { ...(await sectionMetadata(locale, 'home')), description: copy[locale].description } : {};
}

export default async function Home({ params, searchParams }: Props) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  const { tag } = await searchParams;
  if (typeof tag === 'string' && tag.trim()) redirect(legacyArchiveHref(locale, tag));

  const [profile, posts] = await Promise.all([
    getPublicSiteProfile(),
    readBlogArchive(locale, 'blog', { query: '', tag: '', page: 1 }, { limit: 5 }),
  ]);
  const labels = copy[locale];
  const slogan = homepageOriginal(profile, locale);
  const items = posts.ok ? posts.items : [];
  const candidate = items[0];
  const essay = candidate ? await getPublished(locale, candidate.slug) : null;
  const featured = essay ? candidate : undefined;
  const description = featured ? featuredExcerpt(featured.summary, locale) : '';
  const latest = featured ? items.slice(1) : items.slice(0, 4);
  const readingMinutes = essay ? Math.max(1, Math.ceil((essay.body.match(/[\p{L}\p{N}]+/gu)?.length ?? 0) / 220)) : 0;

  return <PublicShell locale={locale} section="home">
    <section className="portfolio-hero">
      <p className="portfolio-label">{labels.eyebrow}</p>
      <h1 lang={languageTag(slogan.locale)}>{slogan.slogan}</h1>
      <p className="portfolio-hero-description">{labels.description}</p>
      <SocialLinks locale={locale} profile={profile} includeRss />
    </section>
    {featured && <article className="portfolio-feature" aria-labelledby="featured-title">
      <p className="portfolio-label">{labels.featured}</p>
      <h2 id="featured-title">{featured.title}</h2>
      {description && <p className="portfolio-feature-summary">{description}</p>}
      <div className="portfolio-feature-meta">
        <PublicationDate locale={locale} item={featured} />
        <span aria-hidden="true">·</span>
        <span>{readingMinutes} {labels.duration}</span>
      </div>
      <Link className="portfolio-editorial-link" href={localePath(locale, featured.slug)}>
        {labels.read} <span aria-hidden="true">→</span>
      </Link>
    </article>}
    <section className="portfolio-panel" aria-labelledby="latest-heading">
      <div className="portfolio-section-head">
        <h2 id="latest-heading">{labels.latest}</h2>
        <Link className="portfolio-editorial-link" href={publicSectionPath(locale, 'blog')}>
          {labels.all} <span aria-hidden="true">→</span>
        </Link>
      </div>
      {!posts.ok ? <p className="portfolio-muted">{labels.failed}</p>
        : latest.length ? <ArchiveRows locale={locale} items={latest} />
          : !featured && <p className="portfolio-muted">{labels.empty}</p>}
    </section>
  </PublicShell>;
}
