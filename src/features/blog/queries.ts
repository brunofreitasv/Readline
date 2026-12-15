import 'server-only';
import { cache } from 'react';
import { ARCHIVE_PAGE_SIZE, type ArchiveKind, type ArchiveParams } from './archive-params';
import { isHistoricalEdition, type PublishedArticle } from './edition';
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
  const supabase = await createClient();
  const { data, error } = await supabase.from('publications').select(columns)
    .eq('locale', locale).eq('slug', slug).is('withdrawn_at', null).maybeSingle();
  if (error || !data) return null;
  return toRevision(data as Record<string, unknown>);
});

type PublicEditionStatus = { ambiguous: boolean; original: { locale: Locale; slug: string } | null };

export const getPublicEditionStatus = cache(async (article: PublishedArticle): Promise<PublicEditionStatus> => {
  const supabase = await createClient();
  const { data, error } = await supabase.from('publications').select('locale,slug')
    .eq('article_id', article.articleId).eq('locale', article.locale === 'pt' ? 'en' : 'pt')
    .is('withdrawn_at', null).is('source_revision_id', null).eq('edition_kind', 'legacy').maybeSingle();
  const historical = isHistoricalEdition(article);
  return {
    ambiguous: !historical && (error != null || data != null),
    original: historical && !error && data ? { locale: data.locale as Locale, slug: data.slug } : null,
  };
});

export type PublicationSummary = {
  id: string; locale: Locale; title: string; slug: string; published_at: string; tags: string[]; summary: string;
};
export type ArchiveResult =
  | { ok: true; items: PublicationSummary[]; hasMore: boolean; topics: string[] }
  | { ok: false };

async function archivePage(kind: ArchiveKind | 'all', query: string, tag: string, offset: number, limit: number, topics: boolean): Promise<ArchiveResult> {
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc('read_unified_public_archive', {
      p_kind: kind, p_query: query, p_tag: tag, p_offset: offset, p_limit: limit, p_topics: topics,
    });
    if (error || !data) return { ok: false };
    return { ok: true, items: data.items, hasMore: data.hasMore, topics: data.topics };
  } catch {
    return { ok: false };
  }
}

export function readBlogArchive(
  kind: ArchiveKind, params: ArchiveParams,
  { limit = ARCHIVE_PAGE_SIZE, topics = false }: { limit?: number; topics?: boolean } = {},
): Promise<ArchiveResult> {
  return archivePage(kind, params.query, params.tag, (params.page - 1) * ARCHIVE_PAGE_SIZE, limit, topics);
}

export async function listPublicOriginals(): Promise<PublicationSummary[]> {
  const entries: PublicationSummary[] = [];
  const batchSize = 500;
  for (let offset = 0; ; offset += batchSize) {
    const result = await archivePage('all', '', '', offset, batchSize, false);
    if (!result.ok) throw new Error('PUBLIC_ORIGINALS_READ_FAILED');
    entries.push(...result.items);
    if (!result.hasMore) return entries;
  }
}
