import 'server-only';
import { cache } from 'react';
import { ARCHIVE_PAGE_SIZE, type ArchiveKind, type ArchiveParams } from './archive-params';

import type { PublishedArticle } from './edition';
import type { Locale } from '@/features/articles/types';
import { createClient } from '@/lib/supabase/server';

const columns = 'id,revision_id,article_id,locale,title,slug,body,tags,hash,source_revision_id,published_at,edition_kind,translation_source_published_at';

function toRevision(row: Record<string, unknown>): PublishedArticle {
  return {
    id: String(row.id), articleId: String(row.article_id), locale: row.locale as Locale,
    title: String(row.title), slug: String(row.slug), body: String(row.body), tags: row.tags as string[],
    hash: String(row.hash), sourceRevisionId: row.source_revision_id ? String(row.source_revision_id) : null,
    createdAt: String(row.published_at), revisionId: String(row.revision_id),
    editionKind: row.edition_kind === 'ai_translation' ? 'ai_translation' : 'legacy',
    translationSourcePublishedAt: row.translation_source_published_at ? String(row.translation_source_published_at) : null,
  };
}

export const getPublished = cache(async (locale: Locale, slug: string): Promise<PublishedArticle | null> => {
  if (locale !== 'pt' && locale !== 'en') return null;
  const supabase = await createClient();
  const { data, error } = await supabase.from('publications').select(columns)
    .eq('locale', locale).eq('slug', slug).is('withdrawn_at', null).maybeSingle();
  if (error || !data) return null;
  return toRevision(data as Record<string, unknown>);
});

export async function listPublished(locale: Locale, tag?: string): Promise<PublishedArticle[]> {
  if (locale !== 'pt' && locale !== 'en') return [];
  const supabase = await createClient();
  let query = supabase.from('publications').select(columns).eq('locale', locale)
    .is('withdrawn_at', null).order('published_at', { ascending: false });
  if (tag) query = query.contains('tags', [tag]);
  const { data, error } = await query;
  return error || !data ? [] : data.map((row) => toRevision(row as Record<string, unknown>));
}

export const getPublishedTranslation = cache(async (articleId: string, locale: Locale): Promise<PublishedArticle | null> => {
  const supabase = await createClient();
  const { data, error } = await supabase.from('publications').select(columns)
    .eq('article_id', articleId).eq('locale', locale).is('withdrawn_at', null).maybeSingle();
  return error || !data ? null : toRevision(data as Record<string, unknown>);
});

export type PublicationSummary = {
  id: string; title: string; slug: string; published_at: string; tags: string[]; summary: string;
};
export type ArchiveResult =
  | { ok: true; items: PublicationSummary[]; hasMore: boolean; topics: string[] }
  | { ok: false };

export async function readBlogArchive(
  locale: Locale, kind: ArchiveKind, params: ArchiveParams,
  { limit = ARCHIVE_PAGE_SIZE, topics = false }: { limit?: number; topics?: boolean } = {},
): Promise<ArchiveResult> {
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc('read_blog_archive', {
      p_locale: locale, p_kind: kind, p_query: params.query, p_tag: params.tag,
      p_offset: (params.page - 1) * ARCHIVE_PAGE_SIZE, p_limit: limit, p_topics: topics,
    });
    if (error || !data) return { ok: false };
    return { ok: true, items: data.items, hasMore: data.hasMore, topics: data.topics };
  } catch {
    return { ok: false };
  }
}

export async function listSitemapArticles(locale: Locale): Promise<{ slug: string; published_at: string }[]> {
  const supabase = await createClient();
  const entries: { slug: string; published_at: string }[] = [];
  const batchSize = 500;
  for (let offset = 0; ; offset += batchSize) {
    const { data, error } = await supabase.from('publications').select('slug,published_at')
      .eq('locale', locale).is('withdrawn_at', null).order('published_at', { ascending: false })
      .order('id', { ascending: false }).range(offset, offset + batchSize - 1);
    if (error) throw new Error('SITEMAP_ARTICLES_READ_FAILED');
    entries.push(...data);
    if (data.length < batchSize) return entries;
  }
}
