'use server';

import { z } from 'zod';
import { revalidatePath } from 'next/cache';
import { isSameOriginRequest } from '@/lib/security/same-origin';
import { requireOwner } from '@/features/auth/owner';
import { changePublishedTranslation, loadPublishedTranslation, requestPublishedTranslation } from './service';
import type { EditionChange, EditionRequest } from './service';

const requestSchema = z.object({
  articleId: z.uuid(),
  source: z.object({ id: z.uuid(), revisionId: z.uuid(), hash: z.string().regex(/^[a-f0-9]{64}$/),
    publishedAt: z.iso.datetime({ offset: true }) }),
  targetRevisionId: z.uuid().nullable(),
  targetWithdrawnAt: z.iso.datetime({ offset: true }).nullable(),
  replaceManual: z.boolean(),
  retryJobId: z.uuid().nullable(),
});
const changeSchema = z.discriminatedUnion('operation', [
  z.object({ operation: z.literal('cancel'), jobId: z.uuid() }),
  z.object({ operation: z.literal('withdraw'), publicationId: z.uuid(), revisionId: z.uuid(),
    publishedAt: z.iso.datetime({ offset:true }) }),
]);
const codes = ['UNAUTHORIZED', 'NOT_FOUND', 'AI_DISABLED', 'STALE_SOURCE', 'STALE_TARGET', 'STALE_JOB',
  'PUBLICATION_SOURCE_CONFLICT', 'REPLACE_MANUAL_REQUIRED', 'RETRY_NOT_AVAILABLE', 'SLUG_CONFLICT', 'PREVIOUS_USAGE_UNKNOWN'];
const errorCode = (error: unknown) => error instanceof Error && codes.includes(error.message) ? error.message : 'EDITION_ACTION_FAILED';

export async function readPublishedTranslationAction(articleId: string) {
  if (!(await isSameOriginRequest())) throw new Error('UNAUTHORIZED');
  const owner = await requireOwner();
  return loadPublishedTranslation(owner, z.uuid().parse(articleId));
}

export async function requestPublishedTranslationAction(input: EditionRequest) {
  if (!(await isSameOriginRequest())) return { ok: false as const, code: 'UNAUTHORIZED' };
  const owner = await requireOwner();
  try {
    await requestPublishedTranslation(owner, requestSchema.parse(input));
    return { ok: true as const };
  } catch (error) { return { ok: false as const, code: errorCode(error) }; }
}

export async function changePublishedTranslationAction(articleId: string, input: EditionChange) {
  if (!(await isSameOriginRequest())) return { ok: false as const, code: 'UNAUTHORIZED' };
  const owner = await requireOwner();
  try {
    const change = changeSchema.parse(input);
    await changePublishedTranslation(owner, z.uuid().parse(articleId), change);
    if (change.operation === 'withdraw') { revalidatePath('/pt'); revalidatePath('/en'); revalidatePath('/'); }
    return { ok: true as const };
  } catch (error) { return { ok: false as const, code: errorCode(error) }; }
}
