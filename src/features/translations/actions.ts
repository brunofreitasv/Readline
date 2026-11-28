'use server';

import { requireOwner } from '@/features/auth/owner';
import { requestTranslation } from './service';
import { getCurrentRevision } from '@/features/articles/repository';
import { latestJob } from '@/features/jobs/queue';

export async function requestTranslationAction(ptRevisionId: string) {
  const owner = await requireOwner();
  return requestTranslation(owner, ptRevisionId);
}

export async function readTranslationAction(articleId: string, revisionId: string) {
  const owner = await requireOwner();
  const [translation, job] = await Promise.all([
    getCurrentRevision(owner, articleId, 'en'), latestJob(owner, 'translation', revisionId),
  ]);
  return { translation, status: job?.status ?? null, errorCode: job?.errorCode ?? null };
}
