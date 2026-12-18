import type { Metadata } from 'next';
import { getInterfaceLocale } from '@/features/interface-language/service';
import type { InterfaceLocale } from '@/features/interface-language/locale';
import { publicCopy } from './interface-copy';
import type { Locale } from '@/features/articles/types';
import { isHistoricalEdition, type PublishedArticle } from './edition';
import { getPublicResumeRelease } from '@/features/resume/service';
import { getPublicSiteProfile } from '@/features/settings/service';

export function siteUrl(): string {
  return (process.env.SITE_URL || 'http://localhost:3000').replace(/\/$/, '');
}

export const publicFeedPath = '/pt/rss.xml';

function publicAlternates(canonical: string): Metadata['alternates'] {
  return { canonical, types: { 'application/rss+xml': siteUrl() + publicFeedPath } };
}

export async function articleMetadata(revision: PublishedArticle, { ambiguous = false }: { ambiguous?: boolean } = {}): Promise<Metadata> {
  const profile = await getPublicSiteProfile();
  const url = siteUrl() + localePath(revision.locale, revision.slug);
  return {
    title: { absolute: `${revision.title} · ${profile.browser_title}` },
    description: revision.body.replace(/[#*`>\[\]()]/g, '').slice(0, 160),
    alternates: publicAlternates(url),
    ...(ambiguous || isHistoricalEdition(revision) ? { robots: { index: false } } : {}),
    openGraph: { type: 'article', title: revision.title, description: revision.body.slice(0, 160), url, locale: revision.locale === 'pt' ? 'pt_BR' : 'en_US' },
  };
}

export function localePath(locale: Locale, slug: string): string {
  return locale === 'pt' ? `/pt/artigos/${encodeURIComponent(slug)}` : `/en/articles/${encodeURIComponent(slug)}`;
}

export const publicSections = ['home', 'blog', 'projects', 'about', 'resume'] as const;
export type PublicSection = typeof publicSections[number];

export function languageTag(locale: Locale): 'pt-BR' | 'en-US' {
  return locale === 'pt' ? 'pt-BR' : 'en-US';
}

export function sectionLabel(section: PublicSection, locale: InterfaceLocale = 'pt'): string {
  return publicCopy[locale].sections[section];
}

export function publicSectionPath(section: PublicSection): string {
  return section === 'home' ? '/pt' : `/pt/${section}`;
}

export async function sectionMetadata(section: PublicSection): Promise<Metadata> {
  const [profile, locale] = await Promise.all([getPublicSiteProfile(), getInterfaceLocale()]);
  return {
    title: { absolute: `${sectionLabel(section, locale)} · ${profile.browser_title}` },
    ...(section === 'home' ? { description: publicCopy[locale].home.description } : {}),
    ...(section === 'resume' && !await getPublicResumeRelease() ? { robots: { index: false } } : {}),
    alternates: publicAlternates(siteUrl() + publicSectionPath(section)),
  };
}
