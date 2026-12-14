import 'server-only';

import { createHash } from 'node:crypto';
import type { Owner } from '@/features/auth/owner';
import { createClient } from '@/lib/supabase/server';
import { assertTranslationIntegrity, isTranslationCurrent } from '@/features/translations/integrity';
import type { Locale, Revision, RevisionInput } from './types';

export class ArticleError extends Error {
  readonly code: string;
  constructor(code: string) { super(code); this.code = code; }
}

export function revisionHash(input: RevisionInput): string {
  return createHash('sha256').update(JSON.stringify({ articleId: input.articleId, locale: input.locale, title: input.title, slug: input.slug,
    body: input.body, tags: input.tags, sourceRevisionId: input.sourceRevisionId })).digest('hex');
}

export function mapRevision(row: Record<string, unknown>): Revision {
  return { id: String(row.id), articleId: String(row.article_id), locale: row.locale as Locale, title: String(row.title),
    slug: String(row.slug), body: String(row.body), tags: row.tags as string[], hash: String(row.hash),
    sourceRevisionId: row.source_revision_id ? String(row.source_revision_id) : null, createdAt: String(row.created_at),
    explicitTargetSlug: row.explicit_target_slug === true };
}

export async function validateTargetRevision(owner: Owner, input: RevisionInput, sourceLocale?: Locale): Promise<Revision> {
  const original = await getCurrentRevision(owner, input.articleId,
    sourceLocale ?? await getArticleSourceLocale(owner, input.articleId));
  if (!original || !isTranslationCurrent(input, original)) throw new ArticleError('INVALID_TRANSLATION_SOURCE');
  assertTranslationIntegrity(original, input);
  return original;
}

function normalizeSlug(value: string): string {
  return value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').slice(0, 200).replace(/^-+|-+$/g, '');
}

export async function saveRevision(owner: Owner, input: RevisionInput, expectedHeadId: string | null, targetSlugOverride?: string): Promise<Revision> {
  if (!input.title.trim() || input.title.length > 1000 || input.slug.length > 200 || input.body.length > 100000 || input.tags.length > 100) throw new ArticleError('INPUT_TOO_LARGE');
  if (targetSlugOverride !== undefined && (!input.sourceRevisionId || typeof targetSlugOverride !== 'string' || targetSlugOverride.length > 200)) {
    throw new ArticleError('INVALID_SLUG');
  }
  const supabase = await createClient();
  let slug: string;
  let explicitTargetSlug = false;
  if (input.sourceRevisionId) {
    const original = await validateTargetRevision(owner, input);
    const [target, publication] = await Promise.all([
      getCurrentRevision(owner, input.articleId, input.locale),
      supabase.rpc('read_article_target_publication_slug', { p_article_id: input.articleId, p_locale: input.locale }),
    ]);
    if ((target?.id ?? null) !== expectedHeadId) throw new ArticleError('CONFLICT');
    if (publication.error) throw new ArticleError(publication.error.message);
    explicitTargetSlug = targetSlugOverride !== undefined || Boolean(target?.explicitTargetSlug);
    slug = targetSlugOverride !== undefined ? normalizeSlug(targetSlugOverride)
      : target?.explicitTargetSlug ? target.slug : publication.data ?? target?.slug ?? original.slug;
    input = { ...input, tags: original.tags };
  } else {
    slug = normalizeSlug(input.slug.trim() || input.title);
  }
  if (!slug) throw new ArticleError('INVALID_SLUG');
  input = { ...input, slug };
  const hash = revisionHash(input);
  const { data: revisionId, error } = await supabase.rpc(explicitTargetSlug ? 'save_article_explicit_target_slug' : 'save_article_revision_v2', {
    p_article_id: input.articleId || null, p_locale: input.locale, p_title: input.title, p_slug: input.slug,
    p_body: input.body, p_tags: input.tags, p_hash: hash, p_source_revision_id: input.sourceRevisionId,
    p_expected_head_id: expectedHeadId,
  });
  if (error) throw new ArticleError(error.message);
  return readSavedRevision(supabase, revisionId);
}

async function readSavedRevision(supabase: Awaited<ReturnType<typeof createClient>>, revisionId: string): Promise<Revision> {
  const { data, error: readError } = await supabase.from('article_revisions').select('*').eq('id', revisionId).single();
  if (readError || !data) throw new ArticleError(readError?.message ?? 'SAVE_FAILED');
  return mapRevision(data);
}

export async function getHistory(owner: Owner, articleId: string, locale: Locale): Promise<Revision[]> {
  const supabase = await createClient();
  const { data, error } = await supabase.from('article_revisions').select('*').eq('article_id', articleId).eq('locale', locale).order('created_at', { ascending: false });
  if (error) throw new ArticleError(error.message);
  return (data ?? []).map(mapRevision);
}

export async function getCurrentRevision(owner: Owner, articleId: string, locale: Locale): Promise<Revision | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.from('article_heads').select('revision:article_revisions(*)').eq('article_id', articleId).eq('locale', locale).maybeSingle();
  if (error) throw new ArticleError(error.message);
  return data?.revision ? mapRevision(data.revision as unknown as Record<string, unknown>) : null;
}

export async function softDeleteArticle(owner: Owner, articleId: string): Promise<void> {
  const supabase = await createClient();
  const { error } = await supabase.rpc('soft_delete_article', { p_article_id: articleId });
  if (error) throw new ArticleError(error.message);
}

export async function getArticleSourceLocale(owner: Owner, articleId: string): Promise<Locale> {
  const supabase = await createClient();
  const { data, error } = await supabase.from('articles').select('source_locale')
    .eq('id', articleId).eq('owner_id', owner.id).is('deleted_at', null).maybeSingle();
  if (error) throw new ArticleError(error.message);
  if (!data) throw new ArticleError('NOT_FOUND');
  return data.source_locale as Locale;
}

export async function promoteSource(
  owner: Owner, articleId: string, locale: Locale, expectedOriginalId: string, expectedChosenId: string,
): Promise<Revision> {
  const chosen = await getCurrentRevision(owner, articleId, locale);
  if (!chosen || chosen.id !== expectedChosenId) throw new ArticleError('CONFLICT');
  const supabase = await createClient();
  const { data, error } = await supabase.rpc('promote_article_source', {
    p_article_id: articleId, p_locale: locale, p_expected_source_id: expectedOriginalId,
    p_expected_target_id: expectedChosenId, p_hash: revisionHash({ ...chosen, sourceRevisionId: null }),
  });
  if (error) throw new ArticleError(error.message);
  return readSavedRevision(supabase, data);
}
