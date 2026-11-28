import { listPublished } from '@/features/blog/queries';
import type { Locale } from '@/features/articles/types';
import { siteUrl } from '@/features/blog/metadata';

export const dynamic = 'force-dynamic';
function xml(value: string): string { return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;'); }
export async function GET(_request: Request, { params }: { params: Promise<{ locale: string }> }) {
  const { locale: value } = await params;
  if (value !== 'pt' && value !== 'en') return new Response('Not found', { status: 404 });
  const locale = value as Locale; const posts = await listPublished(locale); const base = siteUrl();
  const items = posts.map((post) => {
    const path = locale === 'pt' ? `/pt/artigos/${post.slug}` : `/en/articles/${post.slug}`;
    return `<item><title>${xml(post.title)}</title><link>${xml(base + path)}</link><guid>${xml(base + path)}</guid><pubDate>${new Date(post.createdAt).toUTCString()}</pubDate><description>${xml(post.body.slice(0, 500))}</description></item>`;
  }).join('');
  const title = locale === 'pt' ? 'Caderno técnico' : 'Technical notebook';
  return new Response(`<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>${title}</title><link>${base}/${locale}</link><description>${title}</description><language>${locale}</language>${items}</channel></rss>`, { headers: { 'Content-Type': 'application/rss+xml; charset=utf-8', 'Cache-Control': 'no-store' } });
}
