import 'server-only';

import { createHash } from 'node:crypto';
import { editorialDraftReceipt } from '@/features/ai/editorial-draft-receipt';
import type { Owner } from '@/features/auth/owner';
import { createClient } from '@/lib/supabase/server';
import type { ArticleDraftSnapshot, Locale, Revision, RevisionInput } from './types';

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

function normalizeSlug(value: string): string {
  return value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').slice(0, 200).replace(/^-+|-+$/g, '');
}

export async function saveWorkingArticle(input: RevisionInput, expectedHeadId: string | null,
  expectedToken: string | null, checkpoint: boolean) {
  if (input.sourceRevisionId !== null) throw new ArticleError('ORIGINAL_ONLY');
  const slug = checkpoint ? normalizeSlug(input.slug.trim() || input.title) : input.slug;
  if (checkpoint && !slug) throw new ArticleError('INVALID_SLUG');
  const client = await createClient();
  const { data, error } = await client.rpc('save_working_article', {
    p_article_id: input.articleId, p_locale: input.locale, p_title: input.title, p_slug: slug,
    p_body: input.body, p_tags: input.tags, p_hash: revisionHash({ ...input, slug }),
    p_expected_head_id: expectedHeadId, p_expected_token: expectedToken, p_checkpoint: checkpoint,
  });
  if (error) throw new ArticleError(error.message);
  const result = data as { token: string | null; revisionId: string | null; savedAt: string | null } | null;
  if (!result) throw new ArticleError('SAVE_FAILED');
  const revision = result.revisionId ? await readSavedRevision(client, result.revisionId) : null;
  return { token: result.token, revision, savedAt: result.savedAt };
}

export async function getWorkingArticle(articleId: string) {
  const client = await createClient();
  const { data, error } = await client.from('article_working_drafts')
    .select('token,base_revision_id,title,slug,body,tags,saved_at,editorial_review').eq('article_id', articleId).maybeSingle();
  if (error) throw new ArticleError('DRAFT_READ_FAILED');
  return data as { token: string; base_revision_id: string | null; title: string; slug: string; body: string; tags: string[]; saved_at: string | null; editorial_review?: unknown } | null;
}

export async function saveRevision(owner: Owner, input: RevisionInput, expectedHeadId: string | null): Promise<Revision> {
  if (!input.title.trim() || input.title.length > 1000 || input.slug.length > 200 || input.body.length > 100000 || input.tags.length > 100) throw new ArticleError('INPUT_TOO_LARGE');
  if (input.sourceRevisionId !== null) throw new ArticleError('ORIGINAL_ONLY');
  if (input.articleId && input.locale !== await getArticleSourceLocale(owner, input.articleId)) throw new ArticleError('ORIGINAL_ONLY');
  const supabase = await createClient();
  const slug = normalizeSlug(input.slug.trim() || input.title);
  if (!slug) throw new ArticleError('INVALID_SLUG');
  input = { ...input, slug };
  const hash = revisionHash(input);
  const { data: revisionId, error } = await supabase.rpc('save_article_revision_v2', {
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

export async function getArticleDraftSnapshot(owner: Owner, articleId: string, locale: Locale): Promise<ArticleDraftSnapshot> {
  const [current, working] = articleId ? await Promise.all([
    getCurrentRevision(owner, articleId, locale), getWorkingArticle(articleId),
  ]) : [null, null];
  const initial = working
    ? { articleId, locale, title: working.title, slug: working.slug, body: working.body, tags: working.tags, sourceRevisionId: null }
    : current ?? { articleId, locale, title: '', slug: '', body: '', tags: [], sourceRevisionId: null };
  const receipt = editorialDraftReceipt.safeParse(working?.editorial_review);
  return { initial, current, workingToken: working?.token ?? null, savedAt: working?.saved_at ?? null,
    editorialReview: receipt.success && working?.base_revision_id === current?.id ? receipt.data : null,
    recoveredConflict: !!working && working.base_revision_id !== (current?.id ?? null) };
}
