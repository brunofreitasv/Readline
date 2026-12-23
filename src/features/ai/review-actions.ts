'use server';

import { requireOwner } from '@/features/auth/owner';
import { z } from 'zod';
import { mapRevision, revisionHash } from '@/features/articles/repository';
import { cancelJob, enqueue, latestEditorialJob, latestJob } from '@/features/jobs/queue';
import { createClient } from '@/lib/supabase/server';
import { readAiConfig, readReviewSearchKey } from './budget';
import { REVIEW_LIMITS, type EditorialCategory, type FactualOutcome, type Finding } from './contracts';
import { reviewOptions } from './review-source-hints';
import { cacheReviewCoverage } from './review-coverage';
import type { AppliedReviewEdit, PriorFinding } from './review-continuity';
import { applyEditorialEdits } from './review';
import { editorialDraftReceipt } from './editorial-draft-receipt';
import { resolveReviewAttempts, type PhaseRef, type ReviewPhase } from './review-attempts';

export type ReviewFinding = Finding & {
  decision: 'accepted' | 'rejected' | null;
  phase: 'editorial' | 'factual' | null;
  editorialCategory: EditorialCategory | null;
  outcome: FactualOutcome | 'suggestion' | null;
  jobId: string | null;
};

const editorialCounts = z.object({ proposed: z.int().min(0).max(REVIEW_LIMITS.claims),
  accepted: z.int().min(0).max(REVIEW_LIMITS.claims) }).refine(counts => counts.accepted <= counts.proposed);
const priorReviewResult = z.object({ revisionId: z.uuid(), jobId: z.uuid() });
const previousResults = z.object({
  editorial: priorReviewResult.nullable(), factual: priorReviewResult.nullable(), editorialDiff: editorialDraftReceipt.nullable(),
});

export async function loadPreviousPhaseAction(revisionId: string, phase: ReviewPhase) {
  await requireOwner();
  if (!z.uuid().safeParse(revisionId).success || (phase !== 'editorial' && phase !== 'factual')) throw new Error('INVALID_REVIEW_PHASE');
  const client = await createClient();
  const prior = previousResults.parse((await client.rpc('owner_previous_review_results', { p_revision_id: revisionId })).data)[phase];
  if (!prior) return [];
  const { data, error } = await client.from('review_findings')
    .select('id,quote,category,status,explanation,suggestion,evidence,decision,phase,editorialCategory:editorial_category,outcome,jobId:job_id')
    .eq('revision_id', prior.revisionId).eq('job_id', prior.jobId).eq('phase', phase).order('created_at').limit(80);
  if (error) throw new Error('REVIEW_READ_FAILED');
  return (data ?? []) as ReviewFinding[];
}

export async function loadReviewAction(revisionId: string) {
  const owner = await requireOwner();
  const client = await createClient();
  const job = await latestJob(owner, 'review', revisionId);
  const attempts = await resolveReviewAttempts(job, async () =>
    client.rpc('owner_review_attempts', { p_revision_id: revisionId }));
  const sources = [...new Set(Object.values(attempts.results).filter((id): id is string => Boolean(id)))];
  const selectFindings = () => client.from('review_findings')
    .select('id,quote,category,status,explanation,suggestion,evidence,decision,phase,editorialCategory:editorial_category,outcome,jobId:job_id')
    .eq('revision_id', revisionId);
  const history = selectFindings();
  if (sources.length > 1) history.or('job_id.is.null,job_id.not.in.(' + sources.join(',') + ')');
  else if (sources.length === 1) history.or('job_id.is.null,job_id.neq.' + sources[0]);
  // Separate the current sources from the capped history query.
  const [current, previous, continuity, provenance, editorialDraftJob, previousPhaseResults] = await Promise.all([
    Promise.all(sources.map(id => selectFindings().eq('job_id', id).order('created_at').order('id'))),
    history.order('created_at', { ascending: false }).order('id', { ascending: false }).limit(80),
    cacheReviewCoverage(client, revisionId).then(() => client.rpc('owner_review_continuity', { p_revision_id: revisionId })),
    client.rpc('owner_applied_review_edits', { p_revision_id: revisionId }),
    job?.reviewScope === 'factual' || job?.reviewScope === 'claim'
      ? latestEditorialJob(owner, revisionId) : Promise.resolve(job),
    client.rpc('owner_previous_review_results', { p_revision_id: revisionId }),
  ]);
  if (current.some(result => result.error) || previous.error || continuity.error || provenance.error || !Array.isArray(continuity.data)) {
    throw new Error('REVIEW_READ_FAILED');
  }
  const priorResults = previousResults.safeParse(previousPhaseResults.data).data ?? null;
  const sourceEditorialJob = editorialDraftJob?.id === attempts.results.editorial ? editorialDraftJob
    : job?.id === attempts.results.editorial ? job : null;
  const linkedResult = z.object({ revisionId: z.uuid(), factualJobId: z.uuid() });
  const linkedToThisCheck = (value: unknown) => {
    const linked = linkedResult.safeParse(value).data;
    return job?.reviewScope === 'factual' && linked?.revisionId === revisionId && linked.factualJobId === job.id;
  };
  let linkedEarlierEditorial = false;
  let earlierCounts: { jobId: string; proposed: number; accepted: number } | null = null;
  const earlier = priorResults?.editorial;
  if (!sourceEditorialJob && job?.reviewScope === 'factual' && earlier && priorResults?.editorialDiff?.jobId === earlier.jobId) {
    // A changed checkpoint belongs to this round only when the persisted handoff names
    // this exact factual job. An independent recheck must not relabel old editorial work.
    const priorJob = await client.from('jobs').select('id,revision_id,payload,checkpoint')
      .eq('owner_id', owner.id).eq('id', earlier.jobId).eq('revision_id', earlier.revisionId).eq('kind', 'review').maybeSingle();
    linkedEarlierEditorial = !priorJob.error && linkedToThisCheck(priorJob.data?.payload?.combinedReviewResult);
    const counts = editorialCounts.safeParse(priorJob.data?.checkpoint?.editorialCounts).data;
    if (linkedEarlierEditorial && counts) earlierCounts = { jobId: earlier.jobId, ...counts };
  }
  const counts = editorialCounts.safeParse(sourceEditorialJob?.checkpoint?.editorialCounts).data;
  const calls = Array.isArray(job?.checkpoint?.calls) ? job.checkpoint.calls : [];
  const config = readAiConfig();
  const enabled = config !== null;
  const searchEnabled = Boolean(readReviewSearchKey(config));
  const phaseDisplayStatus = (status: PhaseRef['status'] | undefined, available: boolean) => {
    const active = status === 'queued' || status === 'running';
    if (status && status !== 'not_started' && !active) return status;
    if (!enabled) return 'disabled' as const;
    if (!available) return 'unavailable' as const;
    return active ? 'pending' as const : 'not_started' as const;
  };
  return {
    ...attempts,
    linkedEditorialJobId: linkedToThisCheck(sourceEditorialJob?.payload?.combinedReviewResult) ? sourceEditorialJob?.id ?? null : null,
    linkedEarlierEditorial,
    editorialCounts: counts && sourceEditorialJob ? { jobId: sourceEditorialJob.id, ...counts } : earlierCounts,
    priorResults,
    enabled,
    searchEnabled,
    continuity: continuity.data as PriorFinding[],
    appliedEdits: (provenance.data ?? []) as AppliedReviewEdit[],
    editorialDraftJob: editorialDraftJob?.reviewScope === 'editorial' && editorialDraftJob.payload?.autoEditorialDraft === true
      ? { id: editorialDraftJob.id, ready: editorialDraftJob.status === 'succeeded' && editorialDraftJob.checkpoint?.editorialStatus === 'completed'
        && editorialDraftJob.payload.editorialDraftApplied !== true } : null,
    factualAfterEditorial: job?.reviewScope === 'editorial'
      && (job.status === 'queued' || job.status === 'running' || (job.status === 'succeeded' && job.payload?.editorialDraftApplied !== true))
      && typeof job.payload?.factualAfterEditorial === 'object' && job.payload.factualAfterEditorial !== null,
    active: job?.status === 'queued' || job?.status === 'running',
    editorialStatus: phaseDisplayStatus(attempts.phases.editorial?.status, true),
    factualStatus: phaseDisplayStatus(attempts.phases.factual?.status, searchEnabled),
    job: job && { id: job.id, status: job.status, errorCode: job.errorCode, steps: calls.length },
    findings: [...current.flatMap(result => result.data ?? []), ...(previous.data ?? [])] as ReviewFinding[],
  };
}

export async function loadRevisionReviewHistoryAction(revisionId: string) {
  await requireOwner();
  if (!z.uuid().safeParse(revisionId).success) throw new Error('INVALID_REVISION');
  const client = await createClient();
  const { data, error } = await client.from('review_findings')
    .select('id,quote,explanation,outcome,evidence')
    .eq('revision_id', revisionId).order('created_at', { ascending: false }).order('id').limit(80);
  if (error) throw new Error('REVIEW_READ_FAILED');
  return (data ?? []) as Pick<ReviewFinding, 'id' | 'quote' | 'explanation' | 'outcome' | 'evidence'>[];
}

export async function requestReviewAction(revisionId: string, input?: unknown) {
  const owner = await requireOwner();
  const config = readAiConfig();
  if (!config) return { ok: false as const, code: 'AI_DISABLED' };
  let options;
  try { options = reviewOptions(input); }
  catch { return { ok: false as const, code: 'INVALID_REVIEW_OPTIONS' }; }
  if ((options.sources.length || options.recheck) && !readReviewSearchKey(config)) {
    return { ok: false as const, code: 'REVIEW_SEARCH_DISABLED' };
  }
  try {
    const job = await enqueue(owner, 'review', revisionId, (options.sources.length || options.recheck) ? { reviewOptions: options } : {});
    // The queue deduplicates per revision. Never present another tab's
    // already-running job as having accepted these settings.
    const queued = reviewOptions(job.payload?.reviewOptions);
    if (job.reviewScope !== 'full' || JSON.stringify(queued) !== JSON.stringify(options)) return { ok: false as const, code: 'REVIEW_ACTIVE' };
    return { ok: true as const };
  } catch (error) {
    return { ok: false as const, code: error instanceof Error && error.message === 'STALE' ? 'STALE' : 'QUEUE_FAILED' };
  }
}

export async function retryPhaseAction(revisionId: string, phase: ReviewPhase, expectedGeneration: number): Promise<string> {
  await requireOwner();
  if (!z.uuid().safeParse(revisionId).success || (phase !== 'editorial' && phase !== 'factual')
    || !Number.isSafeInteger(expectedGeneration) || expectedGeneration < 1) throw new Error('INVALID_REVIEW_PHASE');
  const client = await createClient();
  const { data, error } = await client.rpc('retry_review_phase', {
    p_revision_id: revisionId, p_phase: phase, p_expected_generation: expectedGeneration,
  });
  if (error || typeof data !== 'string') throw new Error(error?.message ?? 'QUEUE_FAILED');
  return data;
}

export async function cancelReviewAction(id: string) {
  const owner = await requireOwner();
  await cancelJob(owner, id);
}

const applySelectionSchema = z.object({
  revisionId: z.uuid(),
  expectedHash: z.string().regex(/^[a-f0-9]{64}$/),
  findingIds: z.array(z.uuid()).min(1).max(REVIEW_LIMITS.claims),
});

export async function applyReviewSuggestionsAction(input: z.input<typeof applySelectionSchema>) {
  await requireOwner();
  const parsed = applySelectionSchema.safeParse(input);
  if (!parsed.success || new Set(parsed.data.findingIds).size !== parsed.data.findingIds.length) {
    return { ok: false as const, code: 'INVALID_SELECTION' };
  }
  const { revisionId, expectedHash, findingIds } = parsed.data;
  const client = await createClient();
  const { data: row, error: readError } = await client.from('article_revisions').select('*').eq('id', revisionId).maybeSingle();
  if (readError || !row) return { ok: false as const, code: 'NOT_FOUND' };
  const revision = mapRevision(row);
  if (revision.sourceRevisionId !== null) return { ok: false as const, code: 'ORIGINAL_ONLY' };
  if (revision.hash !== expectedHash) return { ok: false as const, code: 'STALE' };

  const { data: findings, error: findingsError } = await client.from('review_findings')
    .select('id,quote,suggestion,phase,outcome,decision').eq('revision_id', revisionId).in('id', findingIds);
  if (findingsError || findings?.length !== findingIds.length) return { ok: false as const, code: 'INVALID_SELECTION' };
  const edits = findings.flatMap(row => (row.phase === 'editorial' || (row.phase === 'factual' && (row.outcome === 'challenged' || row.outcome === 'mixed'))) && row.decision === null && typeof row.suggestion === 'string'
    ? [{ quote: String(row.quote), suggestion: row.suggestion }] : []);
  if (edits.length !== findingIds.length) return { ok: false as const, code: 'INVALID_SELECTION' };
  let body: string;
  try {
    body = applyEditorialEdits(revision.body, edits);
  } catch (error) {
    return { ok: false as const, code: error instanceof Error ? error.message : 'INVALID_SELECTION' };
  }

  const hash = revisionHash({ ...revision, body });
  const { data: nextId, error } = await client.rpc(findings.some(row => row.phase === 'factual') ? 'apply_review_suggestions' : 'apply_editorial_suggestions', {
    p_revision_id: revisionId, p_expected_hash: expectedHash, p_finding_ids: findingIds, p_new_body: body, p_new_hash: hash,
  });
  if (error || typeof nextId !== 'string') return { ok: false as const,
    code: error && ['STALE', 'REVIEW_ACTIVE', 'INVALID_SELECTION', 'AMBIGUOUS_QUOTE', 'OVERLAPPING_SPANS', 'NO_CHANGE', 'INPUT_TOO_LARGE'].includes(error.message)
      ? error.message : 'DECISION_FAILED' };

  const { data: saved } = await client.from('article_revisions').select('*').eq('id', nextId).single();
  if (!saved) return { ok: false as const, code: 'REVISION_RELOAD_FAILED' };
  return { ok: true as const, revision: mapRevision(saved) };
}

export async function recheckClaimAction(revisionId: string, findingId: string): Promise<string> {
  await requireOwner();
  if (!z.uuid().safeParse(revisionId).success || !z.uuid().safeParse(findingId).success) throw new Error('INVALID_SELECTION');
  if (!readReviewSearchKey(readAiConfig())) throw new Error('REVIEW_SEARCH_DISABLED');
  const client = await createClient();
  const { data, error } = await client.rpc('recheck_review_claim', {
    p_revision_id: revisionId, p_finding_id: findingId,
  });
  if (error || typeof data !== 'string') throw new Error(error?.message ?? 'QUEUE_FAILED');
  return data;
}

export async function requestScopedReviewAction(revisionId: string, phase: ReviewPhase, input?: unknown, factualAfterEditorial = false) {
  await requireOwner();
  if (!z.uuid().safeParse(revisionId).success || (phase !== 'editorial' && phase !== 'factual')) {
    return { ok: false as const, code: 'INVALID_REVIEW_PHASE' };
  }
  const config = readAiConfig();
  if (!config) return { ok: false as const, code: 'AI_DISABLED' };
  let options;
  try { options = reviewOptions(input); }
  catch { return { ok: false as const, code: 'INVALID_REVIEW_OPTIONS' }; }
  const hasOptions = options.sources.length > 0 || options.recheck;
  if ((phase === 'editorial' && hasOptions && !factualAfterEditorial) || (phase === 'factual' && factualAfterEditorial)) return { ok: false as const, code: 'INVALID_REVIEW_OPTIONS' };
  if ((phase === 'factual' || factualAfterEditorial) && !readReviewSearchKey(config)) return { ok: false as const, code: 'REVIEW_SEARCH_DISABLED' };

  try {
    const client = await createClient();
    const { data, error } = await client.rpc('enqueue_scoped_review', {
      p_revision_id: revisionId, p_phase: phase, p_payload: factualAfterEditorial ? { factualAfterEditorial: options } : hasOptions ? { reviewOptions: options } : {},
    });
    if (error || !z.uuid().safeParse(data).success) {
      const reason = error?.message;
      return { ok: false as const, code: reason === 'STALE' || reason === 'REVIEW_ACTIVE' || reason === 'INVALID_REVIEW_OPTIONS'
        ? reason : 'QUEUE_FAILED' };
    }
    return { ok: true as const };
  } catch { return { ok: false as const, code: 'QUEUE_FAILED' }; }
}
