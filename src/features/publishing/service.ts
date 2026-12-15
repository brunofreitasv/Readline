import 'server-only';

import type { Locale, Revision } from '@/features/articles/types';
import type { Owner } from '@/features/auth/owner';
import { createClient } from '@/lib/supabase/server';

export type PublicationPreview = Pick<Revision, 'id' | 'articleId' | 'locale' | 'title' | 'slug' | 'body' | 'tags' | 'hash' | 'sourceRevisionId'> & {
  findings: Array<{ id: string; status: 'supported' | 'contradicted' | 'inconclusive' }>;
  publishedRevisionId: string | null;
  publishedSlug: string | null;
  hasHistoricalPublication?: boolean;
  publicationSourceConflict?: boolean;
};

export class PublicationError extends Error {
  constructor(readonly code: string) { super(code); }
}

function raise(error: { message?: string; code?: string }): never {
  const message = error.message ?? '';
  const code = ['STALE', 'UNAUTHORIZED', 'FINDINGS_UNACKNOWLEDGED', 'ORIGINAL_ONLY', 'NOT_FOUND', 'INVALID_LOCALE', 'PUBLICATION_SOURCE_CONFLICT'].find((value) => message.includes(value))
    ?? (error.code === '42501' ? 'UNAUTHORIZED' : 'PUBLICATION_FAILED');
  throw new PublicationError(code);
}

export async function getPublicationPreview(owner: Owner, revisionId: string): Promise<PublicationPreview> {
  const supabase = await createClient();
  const { data: revision, error: revisionError } = await supabase.from('article_revisions')
    .select('id,article_id,locale,title,slug,body,tags,hash,source_revision_id')
    .eq('id', revisionId).single();
  if (revisionError || !revision) raise(revisionError ?? { message: 'NOT_FOUND' });
  const { data: article, error: articleError } = await supabase.from('articles')
    .select('owner_id,deleted_at,source_locale').eq('id', revision.article_id).single();
  if (articleError || !article || article.owner_id !== owner.id || article.deleted_at) raise(articleError ?? { message: 'NOT_FOUND' });
  if (revision.locale !== article.source_locale || revision.source_revision_id !== null) raise({ message: 'ORIGINAL_ONLY' });
  const { data: head, error: headError } = await supabase.from('article_heads')
    .select('revision_id').eq('article_id', revision.article_id).eq('locale', revision.locale).single();
  if (headError || head?.revision_id !== revision.id) raise({ message: 'STALE' });
  const { data: findings, error: findingsError } = await supabase.from('review_findings')
    .select('id,status').eq('revision_id', revision.id);
  if (findingsError) raise(findingsError);
  const { data: publication, error: publicationError } = await supabase.from('publications').select('revision_id,slug,locale,source_revision_id')
    .eq('article_id', revision.article_id).is('withdrawn_at', null);
  if (publicationError) raise(publicationError);
  const original = publication?.find((entry) => entry.locale === revision.locale && entry.source_revision_id == null);
  return {
    id: revision.id,
    articleId: revision.article_id,
    locale: revision.locale as Locale,
    title: revision.title,
    slug: revision.slug,
    body: revision.body,
    tags: revision.tags,
    hash: revision.hash,
    sourceRevisionId: revision.source_revision_id,
    findings: (findings ?? []) as PublicationPreview['findings'],
    publishedRevisionId: original?.revision_id ?? null,
    publishedSlug: original?.slug ?? null,
    hasHistoricalPublication: publication?.some((entry) => entry !== original) ?? false,
    publicationSourceConflict: publication?.some((entry) => entry.locale === revision.locale
      ? entry.source_revision_id != null
      : entry.source_revision_id == null) ?? false,
  };
}

export async function approveAndPublish(
  owner: Owner,
  revisionId: string,
  expectedHash: string,
  acknowledgedFindingIds: string[],
): Promise<{ publicationId: string }> {
  if (!/^[0-9a-f]{64}$/.test(expectedHash)) throw new PublicationError('STALE');
  const ids = [...new Set(acknowledgedFindingIds)];
  if (ids.length !== acknowledgedFindingIds.length || ids.some((id) => !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id))) {
    throw new PublicationError('FINDINGS_UNACKNOWLEDGED');
  }
  const supabase = await createClient();
  const { data: userData } = await supabase.auth.getUser();
  if (!userData.user || userData.user.id !== owner.id) throw new PublicationError('UNAUTHORIZED');
  const { data, error } = await supabase.rpc('approve_and_publish', {
    p_revision_id: revisionId,
    p_expected_hash: expectedHash,
    p_acknowledged_finding_ids: ids,
  });
  if (error) raise(error);
  if (typeof data !== 'string') throw new PublicationError('PUBLICATION_FAILED');
  return { publicationId: data };
}

export async function unpublish(owner: Owner, articleId: string, locale: Locale): Promise<void> {
  const supabase = await createClient();
  const { data: userData } = await supabase.auth.getUser();
  if (!userData.user || userData.user.id !== owner.id) throw new PublicationError('UNAUTHORIZED');
  const { error } = await supabase.rpc('unpublish_article', { p_article_id: articleId, p_locale: locale });
  if (error) raise(error);
}
