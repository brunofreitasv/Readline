import type { ReviewFinding } from './review-actions';

export type PriorFinding = ReviewFinding & {
  phase: 'factual';
  outcome: 'supported' | 'challenged' | 'mixed' | 'insufficient';
  sourceRevisionId: string;
  contextChanged: boolean;
};

export function isPriorWarning(finding: Pick<PriorFinding, 'outcome'>): boolean {
  return finding.outcome !== 'supported';
}
