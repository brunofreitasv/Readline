import 'server-only';

import type { Locale, Revision } from '@/features/articles/types';
import { latestJob } from '@/features/jobs/queue';
import { jobStatusLabels, type JobStatus } from '@/features/jobs/types';
import type { Owner } from '@/features/auth/owner';
import { createClient } from '@/lib/supabase/server';

const SHA256 = /^[0-9a-f]{64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type PublicationReviewToken = { id: string; status: JobStatus } | null;

export type PublicationPreview = Pick<Revision, 'id' | 'articleId' | 'locale' | 'title' | 'slug' | 'body' | 'tags' | 'hash' | 'sourceRevisionId'> & {
  review: PublicationReviewToken;
  lifecycleToken: string;
  findings: Array<{ id: string; quote: string; phase: 'editorial' | 'factual' | null }>;
  publishedRevisionId: string | null;
  publishedSlug: string | null;
  wasPublished: boolean;
  hasHistoricalPublication?: boolean;
  publicationSourceConflict?: boolean;
};

export class PublicationError extends Error {
  constructor(readonly code: string) { super(code); }
}

function raise(error: { message?: string; code?: string }): never {
  const message = error.message ?? '';
  const code = ['REVIEW_STALE', 'REVIEW_ACTIVE', 'PUBLICATION_STALE', 'STALE', 'UNAUTHORIZED', 'FINDINGS_UNACKNOWLEDGED', 'ORIGINAL_ONLY', 'NOT_FOUND', 'INVALID_LOCALE', 'PUBLICATION_SOURCE_CONFLICT'].find((value) => message.includes(value))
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
  const reviewJob = await latestJob(owner, 'review', revision.id);
  let findings: PublicationPreview['findings'] = [];
  if (reviewJob) {
    const { data, error } = await supabase.from('review_findings')
      .select('id,quote,phase').eq('revision_id', revision.id).eq('job_id', reviewJob.id);
    if (error) raise(error);
    findings = (data ?? []) as PublicationPreview['findings'];
  }
  const { data: lifecycle, error: lifecycleError } = await supabase.rpc('owner_publication_lifecycle', { p_article_id: revision.article_id });
  if (lifecycleError) raise(lifecycleError);
  if (typeof lifecycle?.lifecycleToken !== 'string' || !SHA256.test(lifecycle.lifecycleToken)
    || !(lifecycle.publishedRevisionId === null || (typeof lifecycle.publishedRevisionId === 'string' && UUID.test(lifecycle.publishedRevisionId)))
    || !(lifecycle.publishedSlug === null || typeof lifecycle.publishedSlug === 'string')
    || typeof lifecycle.wasPublished !== 'boolean' || typeof lifecycle.hasHistoricalPublication !== 'boolean'
    || typeof lifecycle.publicationSourceConflict !== 'boolean') throw new PublicationError('PUBLICATION_FAILED');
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
    review: reviewJob ? { id: reviewJob.id, status: reviewJob.status } : null,
    findings,
    lifecycleToken: lifecycle.lifecycleToken,
    publishedRevisionId: lifecycle.publishedRevisionId,
    publishedSlug: lifecycle.publishedSlug,
    wasPublished: lifecycle.wasPublished,
    hasHistoricalPublication: lifecycle.hasHistoricalPublication,
    publicationSourceConflict: lifecycle.publicationSourceConflict,
  };
}

export async function approveAndPublish(
  owner: Owner,
  revisionId: string,
  expectedHash: string,
  acknowledgedFindingIds: string[],
  review: PublicationReviewToken,
  lifecycleToken: string,
): Promise<{ publicationId: string }> {
  if (typeof lifecycleToken !== 'string' || !SHA256.test(lifecycleToken)) throw new PublicationError('PUBLICATION_STALE');
  if (!SHA256.test(expectedHash)) throw new PublicationError('STALE');
  const ids = [...new Set(acknowledgedFindingIds)];
  if (ids.length !== acknowledgedFindingIds.length || ids.some((id) => !UUID.test(id))) {
    throw new PublicationError('FINDINGS_UNACKNOWLEDGED');
  }
  if (review !== null && (!review || !UUID.test(review.id) || !Object.hasOwn(jobStatusLabels, review.status))) {
    throw new PublicationError('REVIEW_STALE');
  }
  const supabase = await createClient();
  const { data: userData } = await supabase.auth.getUser();
  if (!userData.user || userData.user.id !== owner.id) throw new PublicationError('UNAUTHORIZED');
  const { data, error } = await supabase.rpc('approve_and_publish_review_v3', {
    p_revision_id: revisionId,
    p_expected_hash: expectedHash,
    p_acknowledged_finding_ids: ids,
    p_expected_review_job_id: review?.id ?? null,
    p_expected_review_status: review?.status ?? null,
    p_expected_lifecycle_token: lifecycleToken,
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

export type PublicationDeliveryStatus = {
  eventId: string;
  revisionId: string;
  status: 'pending' | 'accepted' | 'failed';
};

async function clientForPublicationOwner(owner: Owner, id: string) {
  if (typeof id !== 'string' || !UUID.test(id)) throw new PublicationError('NOT_FOUND');
  const supabase = await createClient();
  const { data } = await supabase.auth.getUser();
  if (data.user?.id !== owner.id) throw new PublicationError('UNAUTHORIZED');
  return supabase;
}

export async function readPublicationDelivery(owner: Owner, articleId: string): Promise<PublicationDeliveryStatus | null> {
  const supabase = await clientForPublicationOwner(owner, articleId);
  const { data, error } = await supabase.rpc('owner_publication_outbox_status', { p_article_id: articleId });
  if (error) raise(error);
  if (data === null) return null;
  if (typeof data?.eventId !== 'string' || !UUID.test(data.eventId)
    || typeof data.revisionId !== 'string' || !UUID.test(data.revisionId)
    || (data.status !== 'pending' && data.status !== 'accepted' && data.status !== 'failed')) {
    throw new PublicationError('DELIVERY_STATUS_FAILED');
  }
  return { eventId: data.eventId, revisionId: data.revisionId, status: data.status };
}

export async function retryPublicationDelivery(owner: Owner, eventId: string): Promise<void> {
  const supabase = await clientForPublicationOwner(owner, eventId);
  const { data, error } = await supabase.rpc('retry_publication_event', { p_event_id: eventId });
  if (error) raise(error);
  if (data !== true) throw new PublicationError('DELIVERY_NOT_RETRYABLE');
}
