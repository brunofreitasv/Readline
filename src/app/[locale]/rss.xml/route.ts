import { listPublicOriginals } from '@/features/blog/queries';
import { languageTag, localePath, publicFeedPath, siteUrl } from '@/features/blog/metadata';

export const dynamic = 'force-dynamic';
function xml(value: string): string {
  return value.replace(/[^\u0009\u000a\u000d\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

export async function GET(request: Request, { params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  if (locale === 'en') return new Response(null, { status: 308, headers: { Location: publicFeedPath + new URL(request.url).search } });
  if (locale !== 'pt') return new Response('Not found', { status: 404 });
  const base = siteUrl();
  const items = (await listPublicOriginals()).map((post) => {
    const url = xml(base + localePath(post.locale, post.slug));
    return `<item xml:lang="${languageTag(post.locale)}"><title>${xml(post.title)}</title><link>${url}</link><guid>${url}</guid><pubDate>${new Date(post.published_at).toUTCString()}</pubDate><description>${xml(post.summary)}</description></item>`;
  }).join('');
  const title = 'Caderno técnico';
  return new Response(`<?xml version="1.0" encoding="UTF-8"?><rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom"><channel><title>${title}</title><link>${xml(base + '/pt')}</link><description>${title}</description><atom:link href="${xml(base + publicFeedPath)}" rel="self" type="application/rss+xml"/>${items}</channel></rss>`, { headers: { 'Content-Type': 'application/rss+xml; charset=utf-8', 'Cache-Control': 'no-store' } });
}
