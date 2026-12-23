'use server';

import { revalidatePath } from 'next/cache';
import { isSameOriginRequest } from '@/lib/security/same-origin';
import { requireOwner } from '@/features/auth/owner';
import { approveAndPublish, getPublicationPreview, PublicationError, unpublish, type PublicationReviewToken } from '@/features/publishing/service';
import type { Locale } from '@/features/articles/types';

async function assertSameOrigin() {
  if (!(await isSameOriginRequest())) throw new PublicationError('UNAUTHORIZED');
}

export async function publicationPreviewAction(revisionId: string) {
  try {
    await assertSameOrigin();
    const owner = await requireOwner();
    return { ok: true as const, preview: await getPublicationPreview(owner, revisionId) };
  } catch (error) {
    return { ok: false as const, code: error instanceof PublicationError ? error.code : 'UNAUTHORIZED' };
  }
}

export async function approveAndPublishAction(input: {
  revisionId: string;
  expectedHash: string;
  acknowledgedFindingIds: string[];
  review: PublicationReviewToken;
  lifecycleToken: string;
  acknowledgedGap: boolean;
  requirementsToken: string;
  effectsToken: string;
}) {
  try {
    await assertSameOrigin();
    const owner = await requireOwner();
    if (input.review === undefined) throw new PublicationError('REVIEW_STALE');
    const result = await approveAndPublish(owner, input.revisionId, input.expectedHash, input.acknowledgedFindingIds, input.review, input.lifecycleToken,
      input.acknowledgedGap, input.requirementsToken, input.effectsToken);
    revalidatePath('/pt');
    revalidatePath('/en');
    revalidatePath('/');
    return { ok: true as const, publicationId: result.publicationId };
  } catch (error) {
    return { ok: false as const, code: error instanceof PublicationError ? error.code : 'PUBLICATION_FAILED' };
  }
}

export async function unpublishAction(input: { articleId: string; locale: Locale }) {
  try {
    await assertSameOrigin();
    const owner = await requireOwner();
    await unpublish(owner, input.articleId, input.locale);
    revalidatePath('/pt');
    revalidatePath('/en');
    revalidatePath('/');
    return { ok: true as const };
  } catch (error) {
    return { ok: false as const, code: error instanceof PublicationError ? error.code : 'PUBLICATION_FAILED' };
  }
}
