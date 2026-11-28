import 'server-only';

import { createHash } from 'node:crypto';
import type { Owner } from '@/features/auth/owner';
import { createClient } from '@/lib/supabase/server';
import type { Locale, Revision, RevisionInput } from './types';

export class ArticleError extends Error {
  readonly code: string;
  constructor(code: string) { super(code); this.code = code; }
}

function canonical(input: RevisionInput): string {
  return JSON.stringify({ articleId: input.articleId, locale: input.locale, title: input.title, slug: input.slug,
    body: input.body, tags: input.tags, sourcePtRevisionId: input.sourcePtRevisionId });
}

function mapRevision(row: Record<string, unknown>): Revision {
  return { id: String(row.id), articleId: String(row.article_id), locale: row.locale as Locale, title: String(row.title),
    slug: String(row.slug), body: String(row.body), tags: row.tags as string[], hash: String(row.hash),
    sourcePtRevisionId: row.source_pt_revision_id ? String(row.source_pt_revision_id) : null, createdAt: String(row.created_at) };
}

export async function saveRevision(owner: Owner, input: RevisionInput, expectedHeadId: string | null): Promise<Revision> {
  if (!input.title.trim() || input.title.length > 1000 || input.slug.length > 200 || input.body.length > 100000 || input.tags.length > 100) throw new ArticleError('INPUT_TOO_LARGE');
  const slug = (input.slug.trim() || input.title).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').slice(0, 200).replace(/^-+|-+$/g, '');
  if (!slug) throw new ArticleError('INVALID_SLUG');
  input = { ...input, slug };
  const supabase = await createClient();
  const hash = createHash('sha256').update(canonical(input)).digest('hex');
  const { data: revisionId, error } = await supabase.rpc('save_article_revision', {
    p_article_id: input.articleId || null, p_locale: input.locale, p_title: input.title, p_slug: input.slug,
    p_body: input.body, p_tags: input.tags, p_hash: hash, p_source_pt_revision_id: input.sourcePtRevisionId,
    p_expected_head_id: expectedHeadId,
  });
  if (error) throw new ArticleError(error.message.includes('CONFLICT') ? 'CONFLICT' : error.message.includes('NOT_FOUND') ? 'NOT_FOUND' : error.message);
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
  const { error } = await supabase.from('articles').update({ deleted_at: new Date().toISOString() }).eq('id', articleId);
  if (error) throw new ArticleError(error.message);
}
