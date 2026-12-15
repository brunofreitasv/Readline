import 'server-only';

import { revisionHash } from '@/features/articles/repository';
import { actualUsage, estimateUsage, readAiConfig, settleUsage } from '@/features/ai/budget';
import type { Revision } from '@/features/articles/types';
import { createAdminClient } from '@/lib/supabase/admin';
import { finishJobStep } from '@/features/jobs/queue';
import type { ArticleLeasedJob } from '@/features/jobs/types';
import { InvalidTranslationOutput, prepareTranslationInput, translateRevision } from './ai';

export async function runPublishedTranslationJob(job: ArticleLeasedJob): Promise<void> {
  if (job.payload.mode !== 'published_edition') {
    await finishJobStep(job, { status: 'failed', errorCode: 'LEGACY_TRANSLATION_RETIRED' });
    return;
  }
  const client = createAdminClient();
  const args = { p_job_id: job.id, p_lease_token: job.leaseToken };
  async function fail(message: string, sqlCode?: string) {
    if (message === 'STALE_LEASE' || message === 'PROVIDER_IN_FLIGHT') return;
    const code = sqlCode === '23505' ? 'SLUG_CONFLICT'
      : ['STALE_SOURCE', 'STALE_TARGET', 'SLUG_CONFLICT', 'BUDGET_EXCEEDED', 'TRANSLATION_INTEGRITY', 'PREVIOUS_USAGE_UNKNOWN'].includes(message)
        ? message : 'TRANSLATION_SAVE_FAILED';
    try {
      await finishJobStep(job, message === 'PROVIDER_ALREADY_STARTED'
        ? { status: 'uncertain', errorCode: 'TRANSLATION_USAGE_UNKNOWN' }
        : { status: 'failed', errorCode: code });
    } catch (error) {
      if (!(error instanceof Error && error.message === 'STALE_LEASE')) throw error;
    }
  }
  const { data, error: preflight } = await client.rpc('check_published_translation_job', args);
  if (preflight) { await fail(preflight.message, preflight.code); return; }
  const source = data?.source as Revision | undefined;
  if (!source || source.id !== job.revisionId || source.sourceRevisionId !== null
    || (source.locale !== 'en' && source.locale !== 'pt') || typeof data.slug !== 'string') {
    await fail('INVALID_TRANSLATION_SOURCE');
    return;
  }

  const config = readAiConfig();
  if (!config) {
    await finishJobStep(job, { status: 'failed', errorCode: 'AI_DISABLED' });
    return;
  }
  let prepared;
  try {
    prepared = prepareTranslationInput(source);
  } catch {
    await fail('TRANSLATION_INTEGRITY');
    return;
  }
  const { data: reservation, error: start } = await client.rpc('start_published_translation_job', {
    ...args, p_estimated_microusd: estimateUsage(config, JSON.stringify(prepared.request), false).toString(),
    p_month_limit_microusd: config.monthly.toString(),
  });
  if (start || typeof reservation !== 'string') { await fail(start?.message ?? '', start?.code); return; }

  let translated: Awaited<ReturnType<typeof translateRevision>>;
  try {
    translated = await translateRevision(prepared, config, AbortSignal.timeout(45_000));
  } catch (error) {
    if (error instanceof InvalidTranslationOutput) {
      await settleUsage(reservation, actualUsage(config, error.usage), error.usage);
      await finishJobStep(job, { status: 'failed', errorCode: 'AI_TRANSLATION_FAILED' });
    } else {
      await settleUsage(reservation, null);
      await finishJobStep(job, { status: 'uncertain', errorCode: 'TRANSLATION_USAGE_UNKNOWN' });
    }
    return;
  }
  await settleUsage(reservation, actualUsage(config, translated.usage), translated.usage);
  const input = { ...translated.input, slug: data.slug as string };
  const { error } = await client.rpc('finish_published_translation_job', {
    ...args, p_title: input.title, p_slug: input.slug, p_body: input.body, p_tags: input.tags, p_hash: revisionHash(input),
  });
  if (error) await fail(error.message, error.code);
}
