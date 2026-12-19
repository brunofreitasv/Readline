import type { Job } from '@/features/jobs/types';
import type { ReviewPhaseStatus } from './contracts';
import { checkpointPhaseStatus } from './review';

export type ReviewPhase = 'editorial' | 'factual';
export type ReviewScope = 'full' | ReviewPhase | 'claim';
export type PhaseRef = { jobId: string; status: ReviewPhaseStatus | 'queued' | 'running'; generation: number };
export type PhaseRefs = Record<ReviewPhase, PhaseRef | null>;
export type PhaseResults = Record<ReviewPhase | 'legacy', string | null>;

type ScopedAttempt = PhaseRefs & {
  results: PhaseResults;
  observedSearch: boolean;
};

export async function resolveReviewAttempts(
  job: Job | null,
  loadScoped: () => Promise<{ data: unknown; error: { message?: string } | null }>,
) {
  if (job?.reviewScope && job.reviewScope !== 'full') {
    const { data, error } = await loadScoped();
    if (error || !data || typeof data !== 'object') throw new Error(error?.message ?? 'REVIEW_READ_FAILED');
    const { editorial, factual, results, observedSearch } = data as ScopedAttempt;
    return { phases: { editorial, factual }, results, observedSearch };
  }

  const phaseRef = (phase: ReviewPhase): PhaseRef | null => job ? {
    jobId: job.id, status: checkpointPhaseStatus(job, phase), generation: job.reviewGeneration ?? 0,
  } : null;
  const origin = job?.id ?? null;
  const calls = job?.checkpoint?.calls;
  return {
    phases: { editorial: phaseRef('editorial'), factual: phaseRef('factual') },
    results: { editorial: origin, factual: origin, legacy: origin },
    observedSearch: Array.isArray(calls) && calls.some(call => call?.usage?.searchRequests > 0),
  };
}

export function isCurrentReviewFinding(
  finding: { jobId: string | null; phase: ReviewPhase | null },
  results: PhaseResults,
): boolean {
  return finding.jobId !== null && finding.jobId === results[finding.phase ?? 'legacy'];
}
