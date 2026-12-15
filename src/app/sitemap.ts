import type { MetadataRoute } from 'next';
import { listPublicOriginals } from '@/features/blog/queries';
import { localePath, publicSectionPath, publicSections, siteUrl } from '@/features/blog/metadata';
import { getPublicResumeRelease } from '@/features/resume/service';

export const dynamic = 'force-dynamic';

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const base = siteUrl();
  const [posts, resume] = await Promise.all([listPublicOriginals(), getPublicResumeRelease()]);
  const sections = publicSections.filter((section) => section !== 'resume' || resume).map((section) => ({
    url: base + publicSectionPath(section),
    ...(section === 'resume' && resume ? { lastModified: new Date(resume.publishedAt) } : {}),
  }));
  return [...sections, ...posts.map((post) => ({
    url: base + localePath(post.locale, post.slug), lastModified: new Date(post.published_at),
  }))];
}
