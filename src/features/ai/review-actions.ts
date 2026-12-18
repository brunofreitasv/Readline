'use server';

import { requireOwner } from '@/features/auth/owner';
import { z } from 'zod';
import { mapRevision, revisionHash } from '@/features/articles/repository';
import { cancelJob, enqueue, latestJob } from '@/features/jobs/queue';
import { createClient } from '@/lib/supabase/server';
import { readAiConfig, readReviewSearchKey } from './budget';
import { REVIEW_LIMITS, type EditorialCategory, type FactualOutcome, type Finding } from './contracts';
import { reviewOptions } from './review-source-hints';
import type { PriorFinding } from './review-continuity';
import { applyEditorialEdits, reviewPhaseStatuses } from './review';

export type ReviewFinding = Finding & {
  decision: 'accepted' | 'rejected' | null;
  phase: 'editorial' | 'factual' | null;
  editorialCategory: EditorialCategory | null;
  outcome: FactualOutcome | 'suggestion' | null;
  jobId: string | null;
};

export async function loadReviewAction(revisionId: string) {
  const owner = await requireOwner();
  const client = await createClient();
  // A terminal phase is committed in the same transaction as its findings.
  // Read the job first so a just-completed poll cannot report "completed"
  // paired with an earlier missing result.
  const job = await latestJob(owner, 'review', revisionId);
  const selectFindings = () => client.from('review_findings')
    .select('id,quote,category,status,explanation,suggestion,evidence,decision,phase,editorialCategory:editorial_category,outcome,jobId:job_id')
    .eq('revision_id', revisionId);
  const history = selectFindings();
  if (job) history.or(`job_id.is.null,job_id.neq.${job.id}`);
  // A long review history may hit the API's row cap. Fetch the current,
  // bounded job separately so older runs cannot hide its findings.
  const [current, previous, continuity] = await Promise.all([
    job ? selectFindings().eq('job_id', job.id).order('created_at').order('id') : { data: [], error: null },
    history.order('created_at', { ascending: false }).order('id', { ascending: false }).limit(80),
    client.rpc('owner_review_continuity', { p_revision_id: revisionId }),
  ]);
  if (current.error || previous.error || continuity.error || !Array.isArray(continuity.data)) throw new Error('REVIEW_READ_FAILED');
  const calls = Array.isArray(job?.checkpoint.calls) ? job.checkpoint.calls : [];
  const config = readAiConfig();
  const enabled = config !== null;
  return {
    enabled,
    searchEnabled: Boolean(readReviewSearchKey(config)),
    continuity: continuity.data as PriorFinding[],
    ...reviewPhaseStatuses(job, enabled, Boolean(readReviewSearchKey(config))),
    job: job && { id: job.id, status: job.status, errorCode: job.errorCode, steps: calls.length },
    findings: [...(current.data ?? []), ...(previous.data ?? [])] as ReviewFinding[],
  };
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
    if (JSON.stringify(queued) !== JSON.stringify(options)) return { ok: false as const, code: 'REVIEW_ACTIVE' };
    return { ok: true as const };
  } catch (error) {
    return { ok: false as const, code: error instanceof Error && error.message === 'STALE' ? 'STALE' : 'QUEUE_FAILED' };
  }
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
    .select('id,quote,suggestion,phase,decision').eq('revision_id', revisionId).in('id', findingIds);
  if (findingsError || findings?.length !== findingIds.length) return { ok: false as const, code: 'INVALID_SELECTION' };
  const edits = findings.flatMap(row => row.phase === 'editorial' && row.decision === null && typeof row.suggestion === 'string'
    ? [{ quote: String(row.quote), suggestion: row.suggestion }] : []);
  if (edits.length !== findingIds.length) return { ok: false as const, code: 'INVALID_SELECTION' };
  let body: string;
  try {
    body = applyEditorialEdits(revision.body, edits);
  } catch (error) {
    return { ok: false as const, code: error instanceof Error ? error.message : 'INVALID_SELECTION' };
  }

  const hash = revisionHash({ ...revision, body });
  const { data: nextId, error } = await client.rpc('apply_editorial_suggestions', {
    p_revision_id: revisionId, p_expected_hash: expectedHash, p_finding_ids: findingIds, p_new_body: body, p_new_hash: hash,
  });
  if (error || typeof nextId !== 'string') return { ok: false as const,
    code: error && ['STALE', 'REVIEW_ACTIVE', 'INVALID_SELECTION', 'AMBIGUOUS_QUOTE', 'OVERLAPPING_SPANS', 'NO_CHANGE', 'INPUT_TOO_LARGE'].includes(error.message)
      ? error.message : 'DECISION_FAILED' };

  const { data: saved } = await client.from('article_revisions').select('*').eq('id', nextId).single();
  if (!saved) return { ok: false as const, code: 'REVISION_RELOAD_FAILED' };
  return { ok: true as const, revision: mapRevision(saved) };
}
