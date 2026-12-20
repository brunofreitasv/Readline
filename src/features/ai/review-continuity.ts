import type { ReviewFinding } from './review-actions';

export type PriorFinding = ReviewFinding & {
  phase: 'factual';
  outcome: 'supported' | 'challenged' | 'mixed' | 'insufficient';
  sourceRevisionId: string;
  contextChanged: boolean;
  claimScoped?: boolean;
  supersedesFindingId?: string | null;
};

export function isPriorWarning(finding: Pick<PriorFinding, 'outcome'>): boolean {
  return finding.outcome !== 'supported';
}

export type AppliedReviewEdit = Pick<ReviewFinding, 'id' | 'quote' | 'phase' | 'suggestion' | 'evidence'> & {
  sourceRevisionId: string;
  recheckStatus: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled' | 'unavailable' | 'disabled' | 'not_started' | null;
  canRecheck: boolean;
};

type ClaimRecheckStatus = Exclude<AppliedReviewEdit['recheckStatus'], null | 'not_started'>;
export type ClaimRecheck = { id: string; suggestion: string | null; recheckStatus: ClaimRecheckStatus };

export function claimRechecks(edits: readonly AppliedReviewEdit[]): ClaimRecheck[] {
  return edits.flatMap(({ id, phase, suggestion, recheckStatus }) =>
    phase === 'factual' && recheckStatus && recheckStatus !== 'not_started' ? [{ id, suggestion, recheckStatus }] : []);
}

export function withoutSupersededFindings<T extends { id: string }>(
  findings: readonly T[], continuity: readonly Pick<PriorFinding, 'supersedesFindingId'>[],
): T[] {
  const superseded = new Set(continuity.map(finding => finding.supersedesFindingId));
  return findings.filter(finding => !superseded.has(finding.id));
}
