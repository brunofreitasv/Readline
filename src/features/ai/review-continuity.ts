import type { ReviewFinding } from './review-actions';

export type PriorFinding = ReviewFinding & {
  phase: 'factual';
  outcome: 'supported' | 'challenged' | 'mixed' | 'insufficient';
  sourceRevisionId: string;
  contextChanged: boolean;
  claimScoped?: boolean;
};

export function isPriorWarning(finding: Pick<PriorFinding, 'outcome'>): boolean {
  return finding.outcome !== 'supported';
}

export type AppliedReviewEdit = Pick<ReviewFinding, 'id' | 'quote' | 'phase' | 'suggestion' | 'evidence'> & {
  sourceRevisionId: string;
  recheckStatus: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled' | 'unavailable' | 'disabled' | 'not_started' | null;
  canRecheck: boolean;
};
