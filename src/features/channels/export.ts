import 'server-only';

import { getChannelVersion } from './service';
import type { Owner } from '@/features/auth/owner';
import { renderMarkdown } from '@/lib/markdown';

function substackBody(version: Awaited<ReturnType<typeof getChannelVersion>>): string {
  const label = version.locale === 'pt' ? 'Leia o original no blog' : 'Read the original on the blog';
  const linkLabel = version.locale === 'pt' ? 'artigo original' : 'original article';
  return `${label}: [${linkLabel}](<${version.blogUrl}>)\n\n${version.body}`;
}

function escapeHtmlAttribute(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

export async function exportVersion(owner: Owner, id: string, format: 'md' | 'html'): Promise<string> {
  const version = await getChannelVersion(owner, id);
  if (version.channel === 'substack') {
    const markdown = substackBody(version);
    if (format === 'md') return markdown;
    const html = await renderMarkdown(version.body);
    const label = version.locale === 'pt' ? 'Leia o original no blog' : 'Read the original on the blog';
    const attribution = `<p><a href="${escapeHtmlAttribute(version.blogUrl)}">${label}</a></p>`;
    return `<!doctype html><html lang="${version.locale}"><head><meta charset="utf-8"><title>Channel draft</title></head><body>${html}${attribution}</body></html>`;
  }
  const markdown = version.body.trimEnd().endsWith(version.blogUrl)
    ? version.body : `${version.body.trimEnd()}\n\n${version.blogUrl}`;
  if (format === 'md') return markdown;
  const html = await renderMarkdown(version.body);
  const attribution = version.body.trimEnd().endsWith(version.blogUrl) ? ''
    : `<p><a href="${escapeHtmlAttribute(version.blogUrl)}">${escapeHtmlAttribute(version.blogUrl)}</a></p>`;
  return `<!doctype html><html lang="${version.locale}"><head><meta charset="utf-8"><title>Channel draft</title></head><body>${html}${attribution}</body></html>`;
}
