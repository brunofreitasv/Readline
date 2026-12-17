import 'server-only';

import { actualUsage, estimateUsage, readAiConfig, readReviewSearchKey, reserveUsage, settleUsage } from '@/features/ai/budget';
import { GeminiProvider, ReviewOutputError } from '@/features/ai/gemini';
import { searchCommunity } from '@/features/ai/search';
import { REVIEW_LIMITS, type ReviewStepResult, type Usage } from '@/features/ai/contracts';
import { researchHints, reviewOptions } from '@/features/ai/review-source-hints';
import { isPublicResearchQuery, type ReviewCheckpointV2 } from '@/features/ai/review';
import { mapRevision } from '@/features/articles/repository';
import type { Revision } from '@/features/articles/types';
import { createAdminClient } from '@/lib/supabase/admin';
import { claimJob, finishJobStep } from './queue';
import type { ArticleLeasedJob } from './types';

export async function getJobRevision(job: ArticleLeasedJob): Promise<Revision> {
  const { data, error } = await createAdminClient().from('article_revisions')
    .select('*,articles!inner(owner_id,deleted_at)').eq('id', job.revisionId)
    .eq('articles.owner_id', job.ownerId).is('articles.deleted_at', null).maybeSingle();
  if (error || !data) throw new Error(error ? 'REVISION_READ_FAILED' : 'NOT_FOUND');
  return mapRevision(data);
}

function isTransient(error: unknown): boolean {
  if (error instanceof Error && ['AbortError', 'TimeoutError'].includes(error.name)) return true;
  if (error && typeof error === 'object' && 'status' in error) {
    return Number(error.status) === 429 || Number(error.status) >= 500;
  }
  return error instanceof TypeError && /fetch|network/i.test(error.message);
}

async function runReviewStep(job: ArticleLeasedJob): Promise<void> {
  // A pre-upgrade in-flight checkpoint restarts from its immutable source. Its
  // past reservations stay in the usage ledger; do not reinterpret old findings.
  const checkpoint: ReviewCheckpointV2 = job.checkpoint.version === 2
    ? job.checkpoint as ReviewCheckpointV2
    : { version: 2, nextPhase: 'editorial', editorialStatus: 'pending', factualStatus: 'pending',
      claims: [], cursor: 0, calls: [] };
  const phase = checkpoint.nextPhase;
  const config = readAiConfig();
  const searchKey = readReviewSearchKey(config);
  const completeWithoutSearch = async () => finishJobStep(job, { status: 'succeeded',
    checkpoint: { ...checkpoint, nextPhase: 'done', factualStatus: 'unavailable', claims: [] } });
  const fail = async (errorCode: string, retry = false) => finishJobStep(job, {
    status: 'failed', errorCode, retry,
    checkpoint: !retry ? { ...checkpoint, nextPhase: 'done', claims: [],
      editorialStatus: phase === 'editorial' ? (errorCode === 'AI_DISABLED' ? 'disabled' : 'failed') : checkpoint.editorialStatus,
      factualStatus: errorCode === 'AI_DISABLED' ? 'disabled' : (searchKey ? 'failed' : 'unavailable') } : checkpoint,
  });

  if (!config) return fail('AI_DISABLED');
  let options;
  try { options = reviewOptions(job.payload?.reviewOptions); }
  catch { return fail('INVALID_REVIEW_OPTIONS'); }
  if ((options.sources.length || options.recheck) && !searchKey) return fail('REVIEW_SEARCH_DISABLED');
  const hints = researchHints(options);
  if (!searchKey && phase !== 'editorial') return completeWithoutSearch();
  const revision = await getJobRevision(job);
  if (revision.body.length > REVIEW_LIMITS.characters) return fail('INPUT_TOO_LARGE');
  const claim = phase === 'assessment' ? checkpoint.claims[checkpoint.cursor] : undefined;
  if (phase === 'done' || (phase === 'assessment' && !claim)) return fail('INVALID_REVIEW_CHECKPOINT');

  const reusable = new Set<string>();
  if (phase === 'claims') {
    const { data, error } = await createAdminClient().rpc('review_prior_claims', { p_job_id: job.id, p_lease_token: job.leaseToken });
    if (error?.message === 'STALE_REVISION') return fail('STALE_REVISION');
    if (error || !Array.isArray(data)) throw new Error(error?.message ?? 'CONTINUITY_READ_FAILED');
    for (const entry of options.recheck || hints.length ? [] : data) {
      if (entry && typeof entry.quote === 'string') reusable.add(entry.quote);
    }
  }

  const hint = hints.find(option => option.id === claim?.searchHint);
  const query = hint?.query ?? claim?.searchQuery;
  const willSearch = Boolean(hint || (query && isPublicResearchQuery(query)));
  let result: ReviewStepResult | null = null;
  if (claim && !willSearch) {
    // A claim with no approved public query is reportable, but not verified.
    result = { findings: [claim], usage: { model: config.model, inputTokens: 0, outputTokens: 0, searchRequests: 0 } };
  } else {
    const input = claim ? { claim: claim.quote } : { title: revision.title, language: revision.locale, body: revision.body,
      ...(phase === 'claims' && hints.length ? { authorSources: hints } : {}) };
    const estimated = estimateUsage(config, JSON.stringify(input) + (willSearch ? ' '.repeat(80_000) : ''), willSearch);
    let reservation: string;
    try {
      reservation = await reserveUsage(job.id, `${job.leaseToken}:review:${phase}`, estimated, config);
    } catch (error) {
      if (error instanceof Error && error.message === 'BUDGET_EXCEEDED') return fail('BUDGET_EXCEEDED');
      throw error;
    }
    let searchRequests = 0;
    try {
      const provider = new GeminiProvider(config.apiKey, config.model);
      if (phase === 'editorial') result = await provider.extractEditorial(revision, AbortSignal.timeout(30_000));
      else if (phase === 'claims') result = await provider.extractFactualClaims(revision, AbortSignal.timeout(30_000), hints);
      else if (claim && query && searchKey) {
        const sources = await searchCommunity(query, searchKey, AbortSignal.timeout(10_000), hint);
        searchRequests = 1;
        result = sources.length
          ? await provider.assessFact(revision, claim, sources, AbortSignal.timeout(30_000))
          : { findings: [claim], usage: { model: config.model, inputTokens: 0, outputTokens: 0, searchRequests: 0 } };
      }
      if (!result) throw new Error('INVALID_REVIEW_CHECKPOINT');
    } catch (error) {
      if (error instanceof ReviewOutputError) {
        const usage = { ...error.usage, searchRequests };
        await settleUsage(reservation, actualUsage(config, usage), usage);
        return fail('AI_REVIEW_OUTPUT_INVALID');
      }
      // Unknown provider outcomes still encumber the reserved estimate.
      await settleUsage(reservation, null);
      const transient = isTransient(error);
      return fail(transient ? 'AI_TEMPORARY' : 'AI_REVIEW_FAILED', transient && job.attempts < 3);
    }
    const usage: Usage = { ...result.usage, searchRequests };
    await settleUsage(reservation, actualUsage(config, usage), usage);
    checkpoint.calls = [...checkpoint.calls, { usage }];
  }
  if (phase === 'editorial') {
    checkpoint.editorialStatus = 'completed';
    checkpoint.factualStatus = searchKey ? 'pending' : 'unavailable';
    checkpoint.nextPhase = searchKey ? 'claims' : 'done';
  } else if (phase === 'claims') {
    checkpoint.claims = result.findings.filter(finding => finding.phase === 'factual').filter(finding => !reusable.has(finding.quote));
    checkpoint.cursor = 0;
    checkpoint.nextPhase = checkpoint.claims.length ? 'assessment' : 'done';
    checkpoint.factualStatus = checkpoint.claims.length ? 'pending' : 'completed';
  } else {
    checkpoint.cursor++;
    if (checkpoint.cursor >= checkpoint.claims.length) {
      checkpoint.nextPhase = 'done';
      checkpoint.factualStatus = 'completed';
      checkpoint.claims = [];
    }
  }
  await finishJobStep(job, { status: checkpoint.nextPhase === 'done' ? 'succeeded' : 'queued', checkpoint,
    findings: phase === 'claims' ? [] : result.findings });
}

export async function runNext(): Promise<{ processed: boolean }> {
  const job = await claimJob();
  if (!job) return { processed: false };
  try {
    if (job.kind === 'review') await runReviewStep(job);
    // Compatibility when the app updates before the schema (or a legacy lease is served).
    else if (job.kind === 'translation') await finishJobStep(job, { status: 'failed', errorCode: 'ARTICLE_TRANSLATION_RETIRED' });
    else if (job.kind === 'content_translation') await finishJobStep(job, { status: 'failed', errorCode: 'CONTENT_TRANSLATION_RETIRED' });
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    if (message !== 'STALE_LEASE') {
      const code = ['BUDGET_EXCEEDED', 'NOT_FOUND', 'STALE_REVISION'].includes(message) ? message : 'WORKER_STEP_FAILED';
      try {
        await finishJobStep(job, { status: 'failed', errorCode: code });
      } catch (finishError) {
        if (!(finishError instanceof Error && finishError.message === 'STALE_LEASE')) throw finishError;
      }
    }
  }
  return { processed: true };
}
