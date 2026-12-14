import type { MetadataRoute } from 'next';
import { listSitemapArticles } from '@/features/blog/queries';
import { localePath, publicSectionPath, publicSections, siteUrl } from '@/features/blog/metadata';
import { getPublicResumeTimestamp } from '@/features/resume/service';

export const dynamic = 'force-dynamic';

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const base = siteUrl();
  const [pt, en, resumePublishedAt] = await Promise.all([
    listSitemapArticles('pt'), listSitemapArticles('en'), getPublicResumeTimestamp(),
  ]);
  const entries: MetadataRoute.Sitemap = [];
  for (const [locale, posts] of [['pt', pt], ['en', en]] as const) {
    for (const section of publicSections) {
      if (section === 'resume' && !resumePublishedAt) continue;
      entries.push({
        url: base + publicSectionPath(locale, section),
        ...(section === 'resume' && resumePublishedAt ? { lastModified: new Date(resumePublishedAt) } : {}),
      });
    }
    for (const post of posts) {
      entries.push({ url: base + localePath(locale, post.slug), lastModified: new Date(post.published_at) });
    }
  }
  return entries;
}
