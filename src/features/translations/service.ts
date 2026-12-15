import 'server-only';

import { getArticleSourceLocale, getCurrentRevision, mapRevision } from '@/features/articles/repository';
import type { Locale, Revision } from '@/features/articles/types';
import { mapJob } from '@/features/jobs/queue';
import type { Job } from '@/features/jobs/types';
import type { Owner } from '@/features/auth/owner';
import { createAdminClient } from '@/lib/supabase/admin';
import { createClient } from '@/lib/supabase/server';
import type { PrepareStatus } from './direction';
import { assertTranslationIntegrity, isTranslationCurrent, TranslationError } from './integrity';
export { TranslationError, isTranslationCurrent, protectTranslationText, restoreTranslationText } from './integrity';

type Preparation = { status: PrepareStatus; target: Revision | null; job: Job | null; reviewed: boolean;
  published: Record<Locale, string | null> };

async function ownerClient(owner: Owner) {
  const client = await createClient();
  const { data } = await client.auth.getUser();
  if (data.user?.id !== owner.id) throw new TranslationError('UNAUTHORIZED');
  return client;
}

function mapPreparation(result: { status: PrepareStatus; target: Parameters<typeof mapRevision>[0] | null; job: Parameters<typeof mapJob>[0] | null; reviewed: boolean; published: Preparation['published'] }): Preparation {
  return { status: result.status, target: result.target ? mapRevision(result.target) : null,
    job: result.job ? mapJob({ ...result.job, lease_token: null }) : null, reviewed: result.reviewed, published: result.published };
}

/** The observed target comes from the editor, not a fresh read. */
export async function prepareArticle(owner: Owner, sourceId: string, expectedTargetId: string | null, replaceManualTarget = false): Promise<Preparation> {
  const client = await ownerClient(owner);
  const { data, error } = await client.rpc('prepare_article_translation', {
    p_source_revision_id: sourceId, p_expected_target_id: expectedTargetId, p_replace_manual_target: replaceManualTarget,
  });
  if (error || !data) throw new TranslationError(error?.message ?? 'PREPARE_FAILED');
  return mapPreparation(data);
}

export async function loadArticlePreparation(owner: Owner, articleId: string, sourceId: string): Promise<Preparation> {
  const client = await ownerClient(owner);
  const { data, error } = await client.rpc('read_article_preparation', { p_article_id: articleId, p_source_revision_id: sourceId });
  if (error || !data) throw new TranslationError(error?.message ?? 'PREPARE_READ_FAILED');
  return mapPreparation(data);
}

export async function confirmArticlePair(owner: Owner, sourceId: string, targetId: string, sourceHash: string, targetHash: string): Promise<void> {
  const client = await ownerClient(owner);
  const { data, error: readError } = await client.from('article_revisions')
    .select('id,article_id,locale,title,slug,body,tags,hash,source_revision_id,created_at')
    .in('id', [sourceId, targetId]);
  if (readError || data?.length !== 2) throw new TranslationError('STALE');
  const revisions = data.map(mapRevision);
  const original = revisions.find((revision) => revision.id === sourceId);
  const target = revisions.find((revision) => revision.id === targetId);
  if (!original || !target || original.hash !== sourceHash || target.hash !== targetHash
    || !isTranslationCurrent(target, original)) throw new TranslationError('STALE');
  assertTranslationIntegrity(original, target);
  if (original.tags.length !== target.tags.length || original.tags.some((tag, index) => tag !== target.tags[index])) {
    throw new TranslationError('TRANSLATION_INTEGRITY');
  }

  // The service RPC rechecks ownership and both current heads under the article lock.
  const { error } = await createAdminClient().rpc('confirm_article_pair', {
    p_owner_id: owner.id, p_source_id: original.id, p_target_id: target.id,
    p_source_hash: original.hash, p_target_hash: target.hash,
  });
  if (error) throw new TranslationError(error.message);
}

export async function assertTranslationCurrent(owner: Owner, revision: Revision): Promise<void> {
  const sourceLocale = await getArticleSourceLocale(owner, revision.articleId);
  const original = await getCurrentRevision(owner, revision.articleId, sourceLocale);
  if (!original || !isTranslationCurrent(revision, original)) throw new TranslationError('STALE');
}
