import 'server-only';

import { revisionHash } from '@/features/articles/repository';
import { actualUsage, estimateUsage, readAiConfig, reserveUsage, settleUsage } from '@/features/ai/budget';
import type { Revision } from '@/features/articles/types';
import { createAdminClient } from '@/lib/supabase/admin';
import { finishJobStep } from '@/features/jobs/queue';
import type { ArticleLeasedJob } from '@/features/jobs/types';
import { oppositeLocale } from './direction';
import { InvalidTranslationOutput, prepareTranslationInput, translateRevision } from './ai';

function transient(error: unknown): boolean {
  if (error instanceof Error && ['AbortError', 'TimeoutError'].includes(error.name)) return true;
  if (error && typeof error === 'object' && 'status' in error) return Number(error.status) === 429 || Number(error.status) >= 500;
  return error instanceof TypeError && /fetch|network/i.test(error.message);
}

export async function runTranslationJob(job: ArticleLeasedJob, revision: Revision): Promise<void> {
  const { sourceLocale, targetLocale, targetSlug, expectedTargetRevisionId } = job.payload;
  if (revision.id !== job.revisionId || revision.sourceRevisionId !== null
    || sourceLocale !== revision.locale || targetLocale !== oppositeLocale(revision.locale)
    || typeof targetSlug !== 'string'
    || (expectedTargetRevisionId !== null && typeof expectedTargetRevisionId !== 'string')) {
    await finishJobStep(job, { status: 'failed', errorCode: 'INVALID_TRANSLATION_SOURCE' });
    return;
  }
  const client = createAdminClient();
  const args = { p_job_id: job.id, p_lease_token: job.leaseToken };
  const fail = async (message: string) => {
    if (message.includes('STALE_LEASE')) return;
    const code = message.includes('STALE_TRANSLATION') ? 'STALE' : message.includes('CONFLICT') ? 'CONFLICT' : 'TRANSLATION_SAVE_FAILED';
    try { await finishJobStep(job, { status: 'failed', errorCode: code }); }
    catch (error) { if (!(error instanceof Error && error.message.includes('STALE_LEASE'))) throw error; }
  };
  const { data: copy, error: preflight } = await client.rpc('check_article_translation_job', args);
  if (!preflight && job.payload.copy === true && (!copy || typeof copy.title !== 'string' || typeof copy.body !== 'string')) {
    await finishJobStep(job, { status: 'failed', errorCode: 'TRANSLATION_SAVE_FAILED' });
    return;
  }
  if (preflight) { await fail(preflight.message); return; }

  let content: Pick<Revision, 'title' | 'body'>;
  if (copy && typeof copy.title === 'string' && typeof copy.body === 'string') {
    content = copy;
  } else {
    const config = readAiConfig();
    if (!config) {
      await finishJobStep(job, { status: 'failed', errorCode: 'AI_DISABLED' });
      return;
    }
    let prepared;
    try {
      prepared = prepareTranslationInput(revision);
    } catch {
      await finishJobStep(job, { status: 'failed', errorCode: 'TRANSLATION_INTEGRITY' });
      return;
    }
    const reservation = await reserveUsage(job.id, `${job.leaseToken}:translation`,
      estimateUsage(config, JSON.stringify(prepared.request), false), config);
    let translated;
    try {
      translated = await translateRevision(prepared, config, AbortSignal.timeout(45_000));
    } catch (error) {
      if (error instanceof InvalidTranslationOutput) {
        await settleUsage(reservation, actualUsage(config, error.usage), error.usage);
      } else {
        await settleUsage(reservation, null);
      }
      const retry = transient(error);
      await finishJobStep(job, { status: 'failed', retry, errorCode: retry ? 'AI_TEMPORARY' : 'AI_TRANSLATION_FAILED' });
      return;
    }
    await settleUsage(reservation, actualUsage(config, translated.usage), translated.usage);
    content = translated.input;
  }
  const input = { articleId: revision.articleId, locale: oppositeLocale(revision.locale), title: content.title,
    body: content.body, tags: revision.tags, slug: targetSlug, sourceRevisionId: revision.id };
  const hash = revisionHash(input);
  const { error } = await client.rpc('finish_translation_job', {
    p_job_id: job.id, p_lease_token: job.leaseToken, p_title: input.title, p_slug: input.slug,
    p_body: input.body, p_tags: input.tags, p_hash: hash,
  });
  if (error) await fail(error.message);
}
