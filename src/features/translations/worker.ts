import 'server-only';

import { createHash } from 'node:crypto';
import { actualUsage, estimateUsage, readAiConfig, reserveUsage, settleUsage } from '@/features/ai/budget';
import type { Revision } from '@/features/articles/types';
import { createAdminClient } from '@/lib/supabase/admin';
import { finishJobStep } from '@/features/jobs/queue';
import type { LeasedJob } from '@/features/jobs/types';
import { translateRevision } from './ai';

function transient(error: unknown): boolean {
  if (error instanceof Error && ['AbortError', 'TimeoutError'].includes(error.name)) return true;
  if (error && typeof error === 'object' && 'status' in error) return Number(error.status) === 429 || Number(error.status) >= 500;
  return error instanceof TypeError && /fetch|network/i.test(error.message);
}

export async function runTranslationJob(job: LeasedJob, revision: Revision): Promise<void> {
  if (revision.locale !== 'pt' || revision.id !== job.revisionId) {
    await finishJobStep(job, { status: 'failed', errorCode: 'INVALID_TRANSLATION_SOURCE' });
    return;
  }
  const config = readAiConfig();
  if (!config) {
    await finishJobStep(job, { status: 'failed', errorCode: 'AI_DISABLED' });
    return;
  }
  const reservation = await reserveUsage(job.id, `${job.leaseToken}:translation`,
    estimateUsage(config, JSON.stringify({ title: revision.title, body: revision.body }), false), config);
  let translated;
  try {
    translated = await translateRevision(revision, config, AbortSignal.timeout(45_000));
  } catch (error) {
    await settleUsage(reservation, null);
    const retry = transient(error);
    await finishJobStep(job, { status: 'failed', retry, errorCode: retry ? 'AI_TEMPORARY' : 'AI_TRANSLATION_FAILED' });
    return;
  }
  await settleUsage(reservation, actualUsage(config, translated.usage), translated.usage);
  const input = translated.input;
  const hash = createHash('sha256').update(JSON.stringify({ articleId: input.articleId, locale: input.locale,
    title: input.title, slug: input.slug, body: input.body, tags: input.tags,
    sourcePtRevisionId: input.sourcePtRevisionId })).digest('hex');
  const { error } = await createAdminClient().rpc('finish_translation_job', {
    p_job_id: job.id, p_lease_token: job.leaseToken, p_title: input.title, p_slug: input.slug,
    p_body: input.body, p_tags: input.tags, p_hash: hash,
  });
  if (error) {
    if (error.message.includes('STALE_LEASE')) return;
    const code = error.message.includes('STALE_TRANSLATION') ? 'STALE' : error.message.includes('CONFLICT') ? 'CONFLICT' : 'TRANSLATION_SAVE_FAILED';
    try { await finishJobStep(job, { status: 'failed', errorCode: code }); }
    catch (finishError) { if (!(finishError instanceof Error && finishError.message === 'STALE_LEASE')) throw finishError; }
  }
}
