'use server';

import { revalidatePath } from 'next/cache';
import { requireOwner } from '@/features/auth/owner';
import { readAiConfig } from '@/features/ai/budget';
import type { AdaptationChannel } from '@/features/ai/contracts';
import { createChannelVersion, getChannelVersion, recordManualPublication, requestAdaptation } from './service';

export async function requestAdaptationAction(revisionId: string, channel: AdaptationChannel) {
  const owner = await requireOwner();
  if (channel !== 'linkedin' && channel !== 'substack') return { ok: false as const, code: 'INVALID_CHANNEL' };
  if (!readAiConfig()) return { ok: false as const, code: 'AI_DISABLED' };
  try {
    await requestAdaptation(owner, revisionId, channel);
    revalidatePath(`/studio/distribution/${revisionId}`);
    return { ok: true as const };
  } catch {
    return { ok: false as const, code: 'ADAPTATION_QUEUE_FAILED' };
  }
}

export async function recordManualPublicationAction(id: string, url: string) {
  const owner = await requireOwner();
  try {
    const version = await getChannelVersion(owner, id);
    if (version.channel !== 'substack') return { ok: false as const, code: 'INVALID_CHANNEL' };
    await recordManualPublication(owner, id, url);
    (await import('next/cache')).revalidatePath(`/studio/distribution/${version.revisionId}`);
    return { ok: true as const };
  } catch (error) {
    return { ok: false as const, code: error instanceof Error ? error.message : 'RECORD_FAILED' };
  }
}

export async function editChannelDraftAction(id: string, body: string) {
  const owner = await requireOwner();
  if (body.length > 100000) return { ok: false as const, code: 'INPUT_TOO_LARGE' };
  try {
    const previous = await getChannelVersion(owner, id);
    const next = await createChannelVersion(owner, { revisionId: previous.revisionId, channel: previous.channel,
      body, blogUrl: previous.blogUrl, previousVersionId: previous.id });
    (await import('next/cache')).revalidatePath(`/studio/distribution/${next.revisionId}`);
    return { ok: true as const };
  } catch (error) {
    return { ok: false as const, code: error instanceof Error ? error.message : 'SAVE_FAILED' };
  }
}
