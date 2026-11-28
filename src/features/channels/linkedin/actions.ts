'use server';

import { revalidatePath } from 'next/cache';
import { requireOwner } from '@/features/auth/owner';
import { disconnectLinkedIn } from './connection';
import { approveLinkedIn, confirmLinkedInManually } from './publish';

const approvalCodes = new Set([
  'STALE', 'NOT_CONFIGURED', 'LINKEDIN_RECONNECT_REQUIRED', 'LINKEDIN_DESTINATION_CHANGED', 'LINKEDIN_ALREADY_QUEUED',
  'LINKEDIN_ALREADY_PUBLISHED', 'LINKEDIN_CONFIRMATION_REQUIRED', 'LINKEDIN_TEXT_TOO_LONG', 'INVALID_PUBLIC_URL', 'PUBLIC_SOURCE_REQUIRED',
]);

export async function disconnectLinkedInAction() {
  const owner = await requireOwner();
  await disconnectLinkedIn(owner);
  revalidatePath('/studio');
}

export async function approveLinkedInAction(versionId: string, hash: string, memberUrn: string): Promise<string | null> {
  const owner = await requireOwner();
  if (typeof memberUrn !== 'string' || !memberUrn) return 'LINKEDIN_DESTINATION_CHANGED';
  try {
    await approveLinkedIn(owner, versionId, hash, memberUrn);
    return null;
  } catch (error) {
    return error instanceof Error && approvalCodes.has(error.message) ? error.message : 'LINKEDIN_APPROVAL_FAILED';
  }
}

export async function confirmLinkedInAction(jobId: string, form: FormData): Promise<string | null> {
  const owner = await requireOwner();
  const url = form.get('url');
  if (typeof url !== 'string' || url.length > 2000) return 'INVALID_LINKEDIN_URL';
  try {
    await confirmLinkedInManually(owner, jobId, url);
    return null;
  } catch (error) {
    return error instanceof Error && error.message === 'INVALID_LINKEDIN_URL' ? error.message : 'LINKEDIN_CONFIRMATION_FAILED';
  }
}
