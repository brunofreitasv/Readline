import Link from 'next/link';
import { getInterfaceLocale } from '@/features/interface-language/service';
import { publicCopy } from '@/features/blog/interface-copy';
import { permanentRedirect, redirect } from 'next/navigation';
import { getPublicSiteProfile } from '@/features/settings/service';
import { legacyArchiveHref } from '@/features/blog/archive-params';
import { ArchiveRows, PublicationDate } from '@/features/blog/archive-list';
import { languageTag, localePath, publicSectionPath, sectionMetadata } from '@/features/blog/metadata';
import { homepageOriginal } from '@/features/blog/section-language';
import { PublicShell, SocialLinks } from '@/features/blog/public-shell';
import { getPublished, readBlogArchive } from '@/features/blog/queries';

import { requireCanonicalSection, type PublicSectionProps } from '@/features/blog/section-route';
import type { Locale } from '@/features/articles/types';
export const dynamic = 'force-dynamic';

function featuredExcerpt(summary: string, locale: Locale) {
  const [first] = new Intl.Segmenter(locale, { granularity: 'sentence' }).segment(summary);
  const sentence = first?.segment.trim() ?? '';
  const limit = 160;
  if (sentence.length <= limit) return sentence;

  const excerpt = sentence.slice(0, limit).replace(/\s+\S*$/, '');
  return excerpt + '…';
}

export async function generateMetadata({ params }: PublicSectionProps) {
  return (await params).locale === 'pt' ? sectionMetadata('home') : {};
}

export default async function Home({ params, searchParams }: PublicSectionProps) {
  const { locale } = await params;
  const { tag, ...rest } = await searchParams;
  if ((locale === 'pt' || locale === 'en') && typeof tag === 'string' && tag.trim()) {
    const target = legacyArchiveHref(tag, rest);
    if (locale === 'en') permanentRedirect(target);
    redirect(target);
  }
  requireCanonicalSection(locale, 'home', { ...rest, tag });

  const [profile, posts, uiLocale] = await Promise.all([
    getPublicSiteProfile(),
    readBlogArchive('blog', { query: '', tag: '', page: 1 }, { limit: 5 }),
    getInterfaceLocale(),
  ]);
  const labels = publicCopy[uiLocale].home;
  const slogan = homepageOriginal(profile);
  const items = posts.ok ? posts.items : [];
  const candidate = items[0];
  const essay = candidate ? await getPublished(candidate.locale, candidate.slug) : null;
  const featured = essay ? candidate : undefined;
  const description = featured ? featuredExcerpt(featured.summary, featured.locale) : '';
  const latest = featured ? items.slice(1) : items.slice(0, 4);
  const readingMinutes = essay ? Math.max(1, Math.ceil((essay.body.match(/[\p{L}\p{N}]+/gu)?.length ?? 0) / 220)) : 0;

  return <PublicShell section="home" locale={uiLocale}>
    <section className="portfolio-hero">
      {profile.theme_line && <p className="portfolio-label" lang={languageTag(slogan.locale)}>{profile.theme_line}</p>}
      <h1 lang={languageTag(slogan.locale)}>{slogan.slogan}</h1>
      <p className="portfolio-hero-description">{labels.description}</p>
      <SocialLinks profile={profile} includeRss locale={uiLocale} />
    </section>
    {featured && <article className="portfolio-feature" aria-labelledby="featured-title">
      <p className="portfolio-label">{labels.featured}</p>
      <h2 id="featured-title" lang={languageTag(featured.locale)}>{featured.title}</h2>
      {description && <p className="portfolio-feature-summary" lang={languageTag(featured.locale)}>{description}</p>}
      <div className="portfolio-feature-meta">
        <PublicationDate item={featured} locale={uiLocale} />
        <span aria-hidden="true">·</span>
        <span>{readingMinutes} {labels.duration}</span>
      </div>
      <Link className="portfolio-editorial-link" href={localePath(featured.locale, featured.slug)}>
        {labels.read} <span aria-hidden="true">→</span>
      </Link>
    </article>}
    <section className="portfolio-panel" aria-labelledby="latest-heading">
      <div className="portfolio-section-head">
        <h2 id="latest-heading">{labels.latest}</h2>
        <Link className="portfolio-editorial-link" href={publicSectionPath('blog')}>
          {labels.all} <span aria-hidden="true">→</span>
        </Link>
      </div>
      {!posts.ok ? <p className="portfolio-muted">{labels.failed}</p>
        : latest.length ? <ArchiveRows items={latest} locale={uiLocale} />
          : !featured && <p className="portfolio-muted">{labels.empty}</p>}
    </section>
  </PublicShell>;
}
