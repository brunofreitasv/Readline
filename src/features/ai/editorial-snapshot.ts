import type { PublicationPreview } from '@/features/publishing/service';
import type { ReviewFinding } from './review-actions';
import { isPriorWarning, type PriorFinding } from './review-continuity';

type Preview = Pick<PublicationPreview, 'review' | 'findings'>;
type Details = { job: Preview['review']; findings: Pick<ReviewFinding, 'id' | 'jobId' | 'quote' | 'phase'>[];
  continuity?: Pick<PriorFinding, 'id' | 'quote' | 'phase' | 'sourceRevisionId' | 'contextChanged' | 'outcome'>[];
};

export function coherentReviewSnapshot(
  details: Details | null,
  preview: Preview | null,
): boolean {
  // Both reads must have succeeded; an unavailable detail response is not a
  // successful finding of "no review." Queued/terminal transitions matter too.
  if (!details || !preview) return false;
  if (details.job?.id !== preview.review?.id || details.job?.status !== preview.review?.status) return false;

  const current = details.job ? details.findings.filter(finding => finding.jobId === details.job?.id) : [];
  const expected: Preview['findings'] = [...current, ...(details.continuity ?? []).filter(isPriorWarning)];
  const findings = new Map(expected.map(finding => [finding.id, finding]));
  return findings.size === expected.length
    && new Set(preview.findings.map(finding => finding.id)).size === findings.size
    && preview.findings.length === findings.size
    && preview.findings.every(({ id, quote, phase, sourceRevisionId, contextChanged }) => {
      const full = findings.get(id);
      return full?.quote === quote && full?.phase === phase && full.sourceRevisionId === sourceRevisionId
        && full.contextChanged === contextChanged;
    });
}

export function editorialSnapshotKey(preview: Preview): string {
  return JSON.stringify([preview.review?.id, preview.review?.status, preview.findings.map(({ id, quote, phase, sourceRevisionId, contextChanged }) => [id, quote, phase, sourceRevisionId, contextChanged] as const).sort((a, b) => a[0].localeCompare(b[0]))]);
}
