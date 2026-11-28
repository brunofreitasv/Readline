import type { MetadataRoute } from 'next';
import { siteUrl } from '@/features/blog/metadata';
export default function robots(): MetadataRoute.Robots { return { rules: { userAgent: '*', allow: '/' }, sitemap: `${siteUrl()}/sitemap.xml` }; }
