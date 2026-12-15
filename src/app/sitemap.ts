import type { MetadataRoute } from 'next';
import { listSitemapArticles } from '@/features/blog/queries';
import { localePath, publicSectionPath, publicSections, siteUrl } from '@/features/blog/metadata';
import { sectionLanguage } from '@/features/blog/section-language';
import { getPublicSiteProfile } from '@/features/settings/service';
import { getPublicResumeRelease } from '@/features/resume/service';

export const dynamic = 'force-dynamic';

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const base = siteUrl();
  const [pt, en, profile, resume] = await Promise.all([
    listSitemapArticles('pt'), listSitemapArticles('en'), getPublicSiteProfile(), getPublicResumeRelease(),
  ]);
  const entries: MetadataRoute.Sitemap = [];
  for (const [locale, posts] of [['pt', pt], ['en', en]] as const) {
    for (const section of publicSections) {
      if (!sectionLanguage(section, locale, profile, resume).indexable) continue;
      entries.push({
        url: base + publicSectionPath(locale, section),
        ...(section === 'resume' && resume ? { lastModified: new Date(resume.publishedAt) } : {}),
      });
    }
    for (const post of posts) {
      entries.push({ url: base + localePath(locale, post.slug), lastModified: new Date(post.published_at) });
    }
  }
  return entries;
}
