import 'server-only';

import { actualUsage, estimateUsage, readAiConfig, reserveUsage, settleUsage } from '@/features/ai/budget';
import { finishJobStep } from '@/features/jobs/queue';
import type { ContentLeasedJob } from '@/features/jobs/types';
import { createAdminClient } from '@/lib/supabase/admin';
import {
  createContentProvider, InvalidContentOutput, prepareContentTranslation, translatePreparedContent,
} from './content-ai';
import { readContentRequest } from './content-service';

function providerStatus(error: unknown): number {
  return error && typeof error === 'object' && 'status' in error ? Number(error.status) : 0;
}

function isTransient(error: unknown, status: number) {
  return status === 408 || status === 429 || status >= 500
    || (error instanceof Error && ['AbortError', 'TimeoutError'].includes(error.name))
    || (error instanceof TypeError && /fetch|network/i.test(error.message));
}

export async function runContentTranslationJob(job: ContentLeasedJob): Promise<void> {
  const client = createAdminClient();
  const args = { p_job_id: job.id, p_lease_token: job.leaseToken };
  const fail = async (errorCode: string, retry = false) => {
    try { await finishJobStep(job, retry ? { status: 'failed', errorCode, retry } : { status: 'failed', errorCode }); }
    catch (error) { if (!(error instanceof Error && error.message === 'STALE_LEASE')) throw error; }
  };
  const { data, error } = await client.rpc('check_content_translation_job', args);
  if (error) {
    if (error.message !== 'STALE_LEASE') await fail('CONTENT_READ_FAILED');
    return;
  }
  let prepared;
  try {
    const request = readContentRequest(data);
    if (request.id !== job.contentRequestId || request.ownerId !== job.ownerId || request.invalidatedAt !== null || request.result !== null) {
      await fail('STALE');
      return;
    }
    prepared = prepareContentTranslation(request);
  } catch {
    await fail('TRANSLATION_INTEGRITY');
    return;
  }
  let target = prepared.request.source;
  if (prepared.payload) {
    const config = readAiConfig();
    if (!config) { await fail('AI_DISABLED'); return; }
    const provider = createContentProvider(config);
    let reservation: string;
    try {
      reservation = await reserveUsage(job.id, `${job.leaseToken}:content_translation`,
        estimateUsage(config, JSON.stringify(prepared.payload), false), config);
    } catch (error) {
      const code = error instanceof Error ? error.message : '';
      if (code !== 'STALE_LEASE') await fail(code === 'BUDGET_EXCEEDED' ? code : 'BUDGET_RESERVATION_FAILED');
      return;
    }

    let translation;
    try {
      translation = await translatePreparedContent(prepared, config, AbortSignal.timeout(45_000), provider);
    } catch (error) {
      if (error instanceof InvalidContentOutput) {
        await settleUsage(reservation, actualUsage(config, error.usage), error.usage);
        await fail('AI_TRANSLATION_FAILED');
      } else {
        const status = providerStatus(error);
        // A definite client rejection (including rate limit) generated no
        // result; timeouts, missing usage and transport/server errors are ambiguous.
        const rejected = status >= 400 && status < 500 && status !== 408;
        await settleUsage(reservation, rejected ? BigInt(0) : null);
        const retry = isTransient(error, status);
        await fail(retry ? 'AI_TEMPORARY' : 'AI_TRANSLATION_FAILED', retry);
      }
      return;
    }
    await settleUsage(reservation, actualUsage(config, translation.usage), translation.usage);
    target = translation.target;
  }
  const { error: persistenceError } = await client.rpc('finish_content_translation_job', { ...args, p_result: target });
  if (persistenceError && persistenceError.message !== 'STALE_LEASE') {
    await fail(persistenceError.message === 'INVALID_CONTENT' ? 'TRANSLATION_INTEGRITY' : 'TRANSLATION_SAVE_FAILED');
  }
}
