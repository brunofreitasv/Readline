import type { MetadataRoute } from 'next';
import { listPublished } from '@/features/blog/queries';
import { localePath, siteUrl } from '@/features/blog/metadata';

export const dynamic = 'force-dynamic';
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const base = siteUrl();
  const entries: MetadataRoute.Sitemap = [{ url: `${base}/pt` }, { url: `${base}/en` }, { url: `${base}/pt/about` }, { url: `${base}/en/about` }];
  for (const locale of ['pt', 'en'] as const) {
    for (const post of await listPublished(locale)) entries.push({ url: `${base}${localePath(locale, post.slug)}`, lastModified: new Date(post.createdAt) });
  }
  return entries;
}
