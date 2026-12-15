'use server';

import { requireOwner } from '@/features/auth/owner';
import { confirmArticlePair, loadArticlePreparation, prepareArticle, TranslationError } from './service';

export async function requestTranslationAction(sourceRevisionId: string, expectedTargetRevisionId: string | null, replaceManualTarget = false) {
  const owner = await requireOwner();
  try {
    return { ok: true as const, ...(await prepareArticle(owner, sourceRevisionId, expectedTargetRevisionId, replaceManualTarget)) };
  } catch (error) {
    const code = error instanceof TranslationError && /^(?:STALE(?:_TRANSLATION)?|CONFLICT|NOT_FOUND|UNAUTHORIZED)$/.test(error.code)
      ? error.code : 'PREPARE_FAILED';
    return { ok: false as const, code };
  }
}

export async function readTranslationAction(articleId: string, revisionId: string) {
  return loadArticlePreparation(await requireOwner(), articleId, revisionId);
}

export async function confirmArticlePairAction(sourceRevisionId: string, targetRevisionId: string, sourceHash: string, targetHash: string) {
  const owner = await requireOwner();
  try {
    await confirmArticlePair(owner, sourceRevisionId, targetRevisionId, sourceHash, targetHash);
    return { ok: true as const };
  } catch {
    return { ok: false as const, code: 'REVIEW_REQUIRED' };
  }
}
