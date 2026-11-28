'use server';

import { revalidatePath } from 'next/cache';
import { headers } from 'next/headers';
import { requireOwner } from '@/features/auth/owner';
import { approveAndPublish, getPublicationPreview, PublicationError, unpublish } from '@/features/publishing/service';
import type { Locale } from '@/features/articles/types';

async function assertSameOrigin() {
  const requestHeaders = await headers();
  const origin = requestHeaders.get('origin');
  const host = requestHeaders.get('x-forwarded-host') ?? requestHeaders.get('host');
  const protocol = requestHeaders.get('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase();
  if (!origin || !host) throw new PublicationError('UNAUTHORIZED');
  let originUrl: URL;
  try { originUrl = new URL(origin); } catch { throw new PublicationError('UNAUTHORIZED'); }
  if (originUrl.host.toLowerCase() !== host.toLowerCase() || !['http:', 'https:'].includes(originUrl.protocol)
    || (protocol && originUrl.protocol !== `${protocol}:`)) throw new PublicationError('UNAUTHORIZED');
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
}) {
  try {
    await assertSameOrigin();
    const owner = await requireOwner();
    const result = await approveAndPublish(owner, input.revisionId, input.expectedHash, input.acknowledgedFindingIds);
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
    revalidatePath(input.locale === 'pt' ? '/pt' : '/en');
    return { ok: true as const };
  } catch (error) {
    return { ok: false as const, code: error instanceof PublicationError ? error.code : 'PUBLICATION_FAILED' };
  }
}
