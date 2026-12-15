import 'server-only';

import type { Owner } from '@/features/auth/owner';
import { readAiConfig } from '@/features/ai/budget';
import type { Locale } from '@/features/articles/types';
import type { JobStatus } from '@/features/jobs/types';
import { createClient } from '@/lib/supabase/server';

type Source = { id: string; revisionId: string; hash: string; publishedAt: string };
type Edition = { id: string; revisionId: string; publishedAt: string; kind: 'legacy' | 'ai_translation'; slug: string | null; withdrawnAt: string | null; current: boolean };
type EditionJob = { id: string; status: JobStatus; errorCode: string | null; retryable: boolean; usageUnresolved: boolean };
export type PublishedTranslationState = {
  enabled: boolean;
  sourceConflict: boolean;
  locale: Locale;
  source: Source | null;
  edition: Edition | null;
  job: EditionJob | null;
};
export type EditionChange = { operation: 'cancel'; jobId: string }
  | { operation: 'withdraw'; publicationId: string; revisionId: string; publishedAt: string };
export type EditionRequest = {
  articleId: string;
  source: Source;
  targetRevisionId: string | null;
  targetWithdrawnAt: string | null;
  replaceManual: boolean;
  retryJobId: string | null;
};

async function ownerClient(owner: Owner) {
  const client = await createClient();
  const { data } = await client.auth.getUser();
  if (data.user?.id !== owner.id) throw new Error('UNAUTHORIZED');
  return client;
}

export async function loadPublishedTranslation(owner: Owner, articleId: string): Promise<PublishedTranslationState> {
  const client = await ownerClient(owner);
  const { data, error } = await client.rpc('read_published_translation', { p_article_id: articleId });
  if (error || !data) throw new Error(error?.message ?? 'EDITION_READ_FAILED');
  return { ...data, enabled: Boolean(readAiConfig()) };
}

export async function requestPublishedTranslation(owner: Owner, input: EditionRequest) {
  const client = await ownerClient(owner);
  if (!readAiConfig()) throw new Error('AI_DISABLED');
  const { data, error } = await client.rpc('request_published_translation', {
    p_article_id: input.articleId,
    p_source_publication_id: input.source.id,
    p_expected_source_revision_id: input.source.revisionId,
    p_expected_source_hash: input.source.hash,
    p_expected_source_published_at: input.source.publishedAt,
    p_expected_target_revision_id: input.targetRevisionId,
    p_expected_target_withdrawn_at: input.targetWithdrawnAt,
    p_replace_manual: input.replaceManual,
    p_retry_job_id: input.retryJobId,
  });
  if (error || !data) throw new Error(error?.code === '23505' ? 'SLUG_CONFLICT' : error?.message ?? 'EDITION_REQUEST_FAILED');
}

export async function changePublishedTranslation(owner: Owner, articleId: string, change: EditionChange) {
  const client = await ownerClient(owner);
  const { error } = await client.rpc('change_published_translation', {
    p_article_id: articleId, p_operation: change.operation,
    p_expected_id: change.operation === 'cancel' ? change.jobId : change.revisionId,
    p_expected_publication_id: change.operation === 'withdraw' ? change.publicationId : null,
    p_expected_published_at: change.operation === 'withdraw' ? change.publishedAt : null,
  });
  if (error) throw new Error(error.message);
}
