import 'server-only';

import { actualUsage, estimateUsage, readAiConfig, readReviewSearchKey, reserveUsage, settleUsage } from '@/features/ai/budget';
import { GeminiProvider, ReviewOutputError } from '@/features/ai/gemini';
import { searchCommunity } from '@/features/ai/search';
import { REVIEW_LIMITS, type ReviewStepResult, type Usage } from '@/features/ai/contracts';
import { researchHints, reviewOptions } from '@/features/ai/review-source-hints';
import { isPublicResearchQuery, parseFactualClaims, reviewEditPreview, type ReviewCheckpointV2 } from '@/features/ai/review';
import { mapRevision } from '@/features/articles/repository';
import type { Revision } from '@/features/articles/types';
import { createAdminClient } from '@/lib/supabase/admin';
import { claimJob, finishJobStep } from './queue';
import { reportDiagnostic, withDiagnosticReports } from '@/features/observability/report';
import { createDiagnosticIds, type DiagnosticEvent } from '@/features/observability/events';
import type { ArticleLeasedJob } from './types';

export async function getJobRevision(job: ArticleLeasedJob): Promise<Revision> {
  const result = await (async () => {
    try {
      return await createAdminClient().rpc('read_leased_review_revision', {
        p_job_id: job.id, p_lease_token: job.leaseToken,
      });
    } catch {
      throw new Error('REVISION_READ_FAILED');
    }
  })();
  const { data, error } = result;
  if (error?.code === '40001' && (error.message === 'STALE_LEASE' || error.message === 'STALE_REVISION')) {
    throw new Error(error.message);
  }
  if (error) throw new Error('REVISION_READ_FAILED');
  if (data === null) throw new Error('NOT_FOUND');
  if (typeof data !== 'object' || data === undefined || data.id !== job.revisionId || typeof data.body !== 'string') {
    throw new Error('REVISION_READ_FAILED');
  }
  return mapRevision(data);
}

function isTransient(error: unknown): boolean {
  if (error instanceof Error && ['AbortError', 'TimeoutError'].includes(error.name)) return true;
  if (error && typeof error === 'object' && 'status' in error) {
    return Number(error.status) === 429 || Number(error.status) >= 500;
  }
  return error instanceof TypeError && /fetch|network/i.test(error.message);
}

function reportReview(job: ArticleLeasedJob, stage: DiagnosticEvent['stage'], outcome: DiagnosticEvent['outcome'],
  code: DiagnosticEvent['code'], start: number, httpStatus?: number, reviewValidation?: DiagnosticEvent['reviewValidation']): void {
  try {
    reportDiagnostic({ ...createDiagnosticIds(), workflow: 'review', stage, outcome, code,
      jobId: job.id, revisionId: job.revisionId, attempt: job.attempts, durationMs: performance.now() - start, httpStatus, reviewValidation });
  } catch { /* Diagnostics must not change the job outcome. */ }
}

function statusOf(error: unknown): number | undefined {
  const status = error && typeof error === 'object' && 'status' in error ? error.status : undefined;
  return typeof status === 'number' && Number.isInteger(status) && status >= 100 && status <= 599 ? status : undefined;
}

async function runReviewStep(job: ArticleLeasedJob): Promise<void> {
  // A pre-upgrade in-flight checkpoint restarts from its immutable source. Its
  // past reservations stay in the usage ledger; do not reinterpret old findings.
  const scope = job.reviewScope ?? 'full';
  const claimOnly = scope === 'claim';
  const factualOnly = scope === 'factual' || claimOnly;
  const checkpoint: ReviewCheckpointV2 = job.checkpoint.version === 2
    ? job.checkpoint as ReviewCheckpointV2
    : { version: 2, nextPhase: factualOnly ? 'claims' : 'editorial',
      editorialStatus: factualOnly ? 'not_started' : 'pending', factualStatus: scope === 'editorial' ? 'not_started' : 'pending',
      claims: [], cursor: 0, calls: [] };
  const phase = checkpoint.nextPhase;
  const config = readAiConfig();
  const searchKey = readReviewSearchKey(config);
  const retryReports: Array<(outcome: 'retry' | 'failed') => void> = [];
  const boundary = async <T>(stage: DiagnosticEvent['stage'], op: () => Promise<T>, fallback: DiagnosticEvent['code']): Promise<T> => {
    const start = performance.now();
    try {
      const result = await op();
      reportReview(job, stage, 'ok', 'OK', start);
      return result;
    } catch (error) {
      const status = statusOf(error);
      const message = error instanceof Error ? error.message : '';
      const code = message === 'STALE_LEASE' || message === 'NOT_FOUND' || message === 'STALE_REVISION' || message === 'BUDGET_EXCEEDED'
        ? message : error instanceof ReviewOutputError ? 'AI_REVIEW_OUTPUT_INVALID' : status === 429 ? 'PROVIDER_RATE_LIMITED'
        : error instanceof Error && ['AbortError', 'TimeoutError'].includes(error.name) ? 'PROVIDER_TIMEOUT'
        : status === 401 || status === 403 ? 'PROVIDER_REJECTED' : fallback;
      const retry = (stage === 'review.gemini' || stage === 'review.tavily') && isTransient(error) && job.attempts < 3;
      if (retry) retryReports.push(outcome => reportReview(job, stage, outcome, code, start, status));
      else reportReview(job, stage, message === 'STALE_LEASE' ? 'blocked' : 'failed', code, start, status,
        error instanceof ReviewOutputError ? error.reason : undefined);
      throw error;
    }
  };
  const finish = (result: Parameters<typeof finishJobStep>[1]) =>
    boundary('review.persist', () => finishJobStep(job, result), 'WORKER_STEP_FAILED');
  const reject = (code: DiagnosticEvent['code'] & string) => {
    reportReview(job, 'review.validate', 'blocked', code, performance.now());
    return fail(code);
  };
  const completeWithoutSearch = async () => finish( { status: 'succeeded',
    checkpoint: { ...checkpoint, nextPhase: 'done', factualStatus: 'unavailable', claims: [] } });
  const fail = async (errorCode: string, retry = false) => finish({
    status: 'failed', errorCode, retry,
    checkpoint: !retry ? { ...checkpoint, nextPhase: 'done', claims: [],
      editorialStatus: phase === 'editorial' ? (errorCode === 'AI_DISABLED' ? 'disabled' : 'failed') : checkpoint.editorialStatus,
      factualStatus: scope === 'editorial' ? checkpoint.factualStatus
        : errorCode === 'AI_DISABLED' ? 'disabled' : (searchKey ? 'failed' : 'unavailable') } : checkpoint,
  });

  if (!config) return reject('AI_DISABLED');
  let options;
  try { options = reviewOptions(job.payload?.reviewOptions); }
  catch { return reject('INVALID_REVIEW_OPTIONS'); }
  if ((options.sources.length || options.recheck) && !searchKey) return reject('REVIEW_SEARCH_DISABLED');
  const hints = researchHints(options);
  if (!searchKey && phase !== 'editorial') return completeWithoutSearch();
  const revision = await boundary('review.load_revision', () => getJobRevision(job), 'REVISION_READ_FAILED');
  if (revision.body.length > REVIEW_LIMITS.characters) return reject('INPUT_TOO_LARGE');
  const claimQuote = claimOnly && typeof job.payload?.claimQuote === 'string' ? job.payload.claimQuote : undefined;
  if (claimOnly && (!job.reviewFindingId || !claimQuote || !reviewEditPreview(revision.body, {quote: claimQuote, suggestion: ''}).canApply)) {
    return reject('INVALID_REVIEW_CHECKPOINT');
  }
  const extractionRevision = claimQuote ? { ...revision, body: claimQuote } : revision;
  const claim = phase === 'assessment' ? checkpoint.claims[checkpoint.cursor] : undefined;
  if (phase === 'done' || (phase === 'assessment' && !claim)) return reject('INVALID_REVIEW_CHECKPOINT');

  const reusable = new Set<string>();
  if (phase === 'claims' && (scope === 'full' || scope === 'factual')) {
    let data;
    try {
      data = await boundary('review.prior_claims', async () => {
        const { data, error } = await createAdminClient().rpc('review_prior_claims', { p_job_id: job.id, p_lease_token: job.leaseToken });
        if (error?.message === 'STALE_REVISION') throw new Error('STALE_REVISION');
        if (error || !Array.isArray(data)) throw new Error('CONTINUITY_READ_FAILED');
        return data;
      }, 'CONTINUITY_READ_FAILED');
    } catch (error) {
      if (error instanceof Error && error.message === 'STALE_REVISION') return fail('STALE_REVISION');
      throw error;
    }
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
    const input = claim ? { claim: claim.quote } : { title: revision.title, language: revision.locale, body: extractionRevision.body,
      ...(phase === 'claims' && hints.length ? { authorSources: hints } : {}) };
    const estimated = estimateUsage(config, JSON.stringify(input) + (willSearch ? ' '.repeat(80_000) : ''), willSearch);
    let reservation: string;
    try {
      reservation = await boundary('review.reserve_budget', () => reserveUsage(job.id, `${job.leaseToken}:review:${phase}`, estimated, config), 'BUDGET_RESERVE_FAILED');
    } catch (error) {
      if (error instanceof Error && error.message === 'BUDGET_EXCEEDED') return fail('BUDGET_EXCEEDED');
      throw error;
    }
    const settle = (...args: Parameters<typeof settleUsage>) => boundary('review.settle_budget', () => settleUsage(...args), 'BUDGET_SETTLE_FAILED');
    let searchRequests = 0;
    try {
      const provider = new GeminiProvider(config.apiKey, config.model);
      if (phase === 'editorial') result = await boundary('review.gemini', () => provider.extractEditorial(revision, AbortSignal.timeout(30_000)), 'PROVIDER_UNAVAILABLE');
      else if (phase === 'claims') result = await boundary('review.gemini', () => provider.extractFactualClaims(extractionRevision, AbortSignal.timeout(30_000), hints), 'PROVIDER_UNAVAILABLE');
      else if (claim && query && searchKey) {
        const sources = await boundary('review.tavily', () => searchCommunity(query, searchKey, AbortSignal.timeout(10_000), hint), 'SEARCH_FAILED');
        searchRequests = 1;
        result = sources.length
          ? await boundary('review.gemini', () => provider.assessFact(revision, claim, sources, AbortSignal.timeout(30_000)), 'PROVIDER_UNAVAILABLE')
          : { findings: [claim], usage: { model: config.model, inputTokens: 0, outputTokens: 0, searchRequests: 0 } };
      }
      if (!result) throw new Error('INVALID_REVIEW_CHECKPOINT');
    } catch (error) {
      if (error instanceof ReviewOutputError) {
        const usage = { ...error.usage, searchRequests };
        await settle(reservation, actualUsage(config, usage), usage);
        return fail('AI_REVIEW_OUTPUT_INVALID');
      }
      // Unknown provider outcomes still encumber the reserved estimate.
      // A transient provider error only becomes a retry once the queue
      // acknowledges requeuing the still-owned lease.
      try {
        await settle(reservation, null);
        const transient = isTransient(error);
        await fail(transient ? 'AI_TEMPORARY' : 'AI_REVIEW_FAILED', transient && job.attempts < 3);
      } catch (finishError) {
        for (const report of retryReports) report('failed');
        throw finishError;
      }
      for (const report of retryReports) report('retry');
      return;
    }
    const usage: Usage = { ...result.usage, searchRequests };
    await settle(reservation, actualUsage(config, usage), usage);
    checkpoint.calls = [...checkpoint.calls, { usage }];
  }
  if (phase === 'editorial') {
    if (result.editorialCounts) checkpoint.editorialCounts = result.editorialCounts;
    checkpoint.editorialStatus = 'completed';
    if (scope === 'full') checkpoint.factualStatus = searchKey ? 'pending' : 'unavailable';
    checkpoint.nextPhase = scope === 'full' && searchKey ? 'claims' : 'done';
  } else if (phase === 'claims') {
    checkpoint.claims = result.findings.filter(finding => finding.phase === 'factual').filter(finding => !reusable.has(finding.quote));
    if (claimQuote) {
      checkpoint.claims = checkpoint.claims.filter(finding => finding.quote === claimQuote).slice(0, 1);
      if (!checkpoint.claims.length) checkpoint.claims = parseFactualClaims(claimQuote, [{ quote: claimQuote, searchTopic: null }], revision.locale);
    }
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
  await finish({ status: checkpoint.nextPhase === 'done' ? 'succeeded' : 'queued', checkpoint,
    findings: phase === 'claims' ? [] : result.findings });
}

export function runNext(): Promise<{ processed: boolean }> {
  return withDiagnosticReports(runNextJob);
}

async function runNextJob(): Promise<{ processed: boolean }> {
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
      const code = ['BUDGET_EXCEEDED', 'NOT_FOUND', 'STALE_REVISION', 'REVISION_READ_FAILED'].includes(message) ? message : 'WORKER_STEP_FAILED';
      try {
        await finishJobStep(job, { status: 'failed', errorCode: code });
      } catch (finishError) {
        if (!(finishError instanceof Error && finishError.message === 'STALE_LEASE')) throw finishError;
      }
    }
  }
  return { processed: true };
}
