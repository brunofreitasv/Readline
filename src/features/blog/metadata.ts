import type { Metadata } from 'next';
import type { Locale, Revision } from '@/features/articles/types';

export function siteUrl(): string {
  return (process.env.SITE_URL || 'http://localhost:3000').replace(/\/$/, '');
}

export function articleMetadata(revision: Revision, translated?: Revision | null): Metadata {
  const path = revision.locale === 'pt' ? `/pt/artigos/${revision.slug}` : `/en/articles/${revision.slug}`;
  return {
    title: revision.title,
    description: revision.body.replace(/[#*`>\[\]()]/g, '').slice(0, 160),
    alternates: {
      canonical: `${siteUrl()}${path}`,
      languages: translated ? {
        'pt-BR': `${siteUrl()}${translated.locale === 'pt' ? `/pt/artigos/${translated.slug}` : `/pt/artigos/${revision.slug}`}`,
        'en-US': `${siteUrl()}${translated.locale === 'en' ? `/en/articles/${translated.slug}` : `/en/articles/${revision.slug}`}`,
      } : undefined,
    },
    openGraph: { type: 'article', title: revision.title, description: revision.body.slice(0, 160), url: `${siteUrl()}${path}`, locale: revision.locale === 'pt' ? 'pt_BR' : 'en_US' },
  };
}

export function localePath(locale: Locale, slug?: string): string {
  if (locale === 'pt') return slug ? `/pt/artigos/${slug}` : '/pt';
  return slug ? `/en/articles/${slug}` : '/en';
}
