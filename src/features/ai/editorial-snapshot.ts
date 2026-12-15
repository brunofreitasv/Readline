import type { PublicationPreview } from '@/features/publishing/service';
import type { ReviewFinding } from './review-actions';

type Preview = Pick<PublicationPreview, 'review' | 'findings'>;
type Details = { job: Preview['review']; findings: Pick<ReviewFinding, 'id' | 'jobId' | 'quote' | 'phase'>[] };

export function coherentReviewSnapshot(
  details: Details | null,
  preview: Preview | null,
): boolean {
  // Both reads must have succeeded; an unavailable detail response is not a
  // successful finding of "no review." Queued/terminal transitions matter too.
  if (!details || !preview) return false;
  if (!details.job || !preview.review) {
    return details.job === null && preview.review === null && preview.findings.length === 0;
  }
  if (details.job.id !== preview.review.id || details.job.status !== preview.review.status) return false;

  const current = details.findings.filter(finding => finding.jobId === details.job?.id);
  const findings = new Map(current.map(finding => [finding.id, finding]));
  return findings.size === current.length
    && new Set(preview.findings.map(finding => finding.id)).size === findings.size
    && preview.findings.length === findings.size
    && preview.findings.every(({ id, quote, phase }) => {
      const full = findings.get(id);
      return full?.quote === quote && full?.phase === phase;
    });
}

export function editorialSnapshotKey(preview: Preview): string {
  return JSON.stringify([preview.review?.id, preview.review?.status, preview.findings.map(({ id, quote, phase }) => [id, quote, phase] as const).sort((a, b) => a[0].localeCompare(b[0]))]);
}
