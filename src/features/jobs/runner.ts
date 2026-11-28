import 'server-only';

import { actualUsage, estimateUsage, readAiConfig, reserveUsage, settleUsage } from '@/features/ai/budget';
import { GeminiProvider } from '@/features/ai/gemini';
import { searchCommunity } from '@/features/ai/search';
import { runTranslationJob } from '@/features/translations/worker';
import { sendLinkedIn } from '@/features/channels/linkedin/publish';
import { runAdaptationJob } from '@/features/channels/worker';
import { REVIEW_LIMITS, type ReviewResult } from '@/features/ai/contracts';
import type { ReviewCheckpoint } from '@/features/ai/review';
import type { Revision } from '@/features/articles/types';
import { createAdminClient } from '@/lib/supabase/admin';
import { claimJob, finishJobStep } from './queue';
import type { LeasedJob } from './types';

export async function getJobRevision(job: LeasedJob): Promise<Revision> {
  const { data, error } = await createAdminClient().from('article_revisions')
    .select('*,articles!inner(owner_id,deleted_at)').eq('id', job.revisionId)
    .eq('articles.owner_id', job.ownerId).is('articles.deleted_at', null).maybeSingle();
  if (error || !data) throw new Error(error ? 'REVISION_READ_FAILED' : 'NOT_FOUND');
  return {
    id: data.id, articleId: data.article_id, locale: data.locale, title: data.title, slug: data.slug,
    body: data.body, tags: data.tags, hash: data.hash, sourcePtRevisionId: data.source_pt_revision_id,
    createdAt: data.created_at,
  };
}

function isTransient(error: unknown): boolean {
  if (error instanceof Error && ['AbortError', 'TimeoutError'].includes(error.name)) return true;
  if (error && typeof error === 'object' && 'status' in error) {
    return Number(error.status) === 429 || Number(error.status) >= 500;
  }
  return error instanceof TypeError && /fetch|network/i.test(error.message);
}

function checkpointFor(job: LeasedJob): ReviewCheckpoint | null {
  if (!('findings' in job.checkpoint)) return null;
  return job.checkpoint as ReviewCheckpoint;
}

async function runReviewStep(job: LeasedJob): Promise<void> {
  const config = readAiConfig();
  if (!config) {
    await finishJobStep(job, { status: 'failed', errorCode: 'AI_DISABLED' });
    return;
  }
  const revision = await getJobRevision(job);
  if (revision.body.length > REVIEW_LIMITS.characters) {
    await finishJobStep(job, { status: 'failed', errorCode: 'INPUT_TOO_LARGE' });
    return;
  }
  const checkpoint = checkpointFor(job);
  const findingIndex = checkpoint?.nextFinding ?? -1;
  const finding = checkpoint?.findings[findingIndex];
  const searchKey = process.env.TAVILY_API_KEY?.trim();
  if (!searchKey) {
    await finishJobStep(job, { status: 'failed', errorCode: 'SEARCH_NOT_CONFIGURED' });
    return;
  }
  const input = finding ? { claim: finding.quote } : { title: revision.title, language: revision.locale, body: revision.body };
  const willSearch = Boolean(finding?.searchQuery);
  const estimated = estimateUsage(config, JSON.stringify(input) + (willSearch ? ' '.repeat(80_000) : ''), willSearch);
  const reservation = await reserveUsage(job.id, `${job.leaseToken}:review`, estimated, config);
  let result: ReviewResult;
  try {
    const provider = new GeminiProvider(config.apiKey, config.model);
    const sources = finding?.searchQuery
      ? await searchCommunity(finding.searchQuery, searchKey, AbortSignal.timeout(10_000))
      : [];
    result = await provider.review({ revision, finding, sources }, AbortSignal.timeout(30_000));
    result.usage.searchRequests = Number(willSearch);
  } catch (error) {
    await settleUsage(reservation, null);
    const retry = isTransient(error);
    await finishJobStep(job, { status: 'failed', retry, errorCode: retry ? 'AI_TEMPORARY' : 'AI_REVIEW_FAILED' });
    return;
  }
  await settleUsage(reservation, actualUsage(config, result.usage), result.usage);
  const findings = checkpoint?.findings ?? result.findings;
  if (checkpoint && result.findings[0]) findings[findingIndex] = { ...result.findings[0], id: findings[findingIndex].id };
  const nextFinding = findings.findIndex((entry, index) => index > findingIndex && Boolean(entry.searchQuery));
  const completed = nextFinding < 0;
  const nextCheckpoint: ReviewCheckpoint = {
    findings, nextFinding,
    calls: [...(checkpoint?.calls ?? []), { usage: result.usage, searchAttributions: result.searchAttributions }],
  };
  await finishJobStep(job, { status: completed ? 'succeeded' : 'queued', checkpoint: nextCheckpoint,
    findings: completed ? findings : [] });
}

export async function runNext(): Promise<{ processed: boolean }> {
  const job = await claimJob();
  if (!job) return { processed: false };
  try {
    if (job.kind === 'review') await runReviewStep(job);
    else if (job.kind === 'translation') await runTranslationJob(job, await getJobRevision(job));
    else if (job.kind === 'adaptation_linkedin' || job.kind === 'adaptation_substack') await runAdaptationJob(job, await getJobRevision(job));
    else if (job.kind === 'linkedin_publish') await sendLinkedIn(job.id, job.leaseToken);
    else await finishJobStep(job, { status: 'failed', errorCode: 'JOB_UNAVAILABLE' });
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    if (job.kind === 'linkedin_publish' && message !== 'STALE_LEASE') throw error;
    if (message !== 'STALE_LEASE') {
      const code = ['BUDGET_EXCEEDED', 'NOT_FOUND', 'STALE_CHANNEL_VERSION'].includes(message) ? message : 'WORKER_STEP_FAILED';
      try {
        await finishJobStep(job, { status: 'failed', errorCode: code });
      } catch (finishError) {
        if (!(finishError instanceof Error && finishError.message === 'STALE_LEASE')) throw finishError;
      }
    }
  }
  return { processed: true };
}
