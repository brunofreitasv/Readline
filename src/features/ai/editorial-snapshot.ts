import type { PublicationPreview } from '@/features/publishing/service';
import { isFactualRisk } from '@/features/publishing/requirements';
import type { ReviewFinding } from './review-actions';
import { isPriorWarning, withoutSupersededFindings, type PriorFinding } from './review-continuity';
import { isCurrentReviewFinding, type PhaseRefs, type PhaseResults } from './review-attempts';

type Preview = Pick<PublicationPreview, 'review' | 'findings' | 'phases' | 'results' | 'requirements'>;
type Details = { phases?: PhaseRefs; results?: PhaseResults; job: Preview['review']; findings: Pick<ReviewFinding, 'id' | 'jobId' | 'quote' | 'phase' | 'outcome'>[];
  continuity?: Pick<PriorFinding, 'id' | 'quote' | 'phase' | 'sourceRevisionId' | 'contextChanged' | 'outcome' | 'supersedesFindingId'>[];
};

function phaseKey(phases?: PhaseRefs, results?: PhaseResults) {
  return JSON.stringify([
    phases?.editorial?.jobId, phases?.editorial?.status, phases?.editorial?.generation,
    phases?.factual?.jobId, phases?.factual?.status, phases?.factual?.generation,
    results?.editorial, results?.factual, results?.legacy,
  ]);
}

export function coherentReviewSnapshot(
  details: Details | null,
  preview: Preview | null,
): boolean {
  // Both reads must have succeeded; an unavailable detail response is not a
  // successful finding of "no review." Queued/terminal transitions matter too.
  if (!details || !preview) return false;
  if (details.job?.id !== preview.review?.id || details.job?.status !== preview.review?.status) return false;

  if (phaseKey(details.phases, details.results) !== phaseKey(preview.phases, preview.results)) return false;

  const current = details.findings.filter(finding => details.results
    ? isCurrentReviewFinding(finding, details.results)
    : details.job && finding.jobId === details.job.id);
  const continuity = details.continuity ?? [];
  const expected: Array<Preview['findings'][number] & Pick<ReviewFinding, 'outcome'>> = [...withoutSupersededFindings(current, continuity), ...continuity.filter(isPriorWarning)];
  const findings = new Map(expected.map(finding => [finding.id, finding]));
  const contradictionsOnly = preview.requirements.incomplete !== undefined;
  const risks = new Set(expected.filter(finding => contradictionsOnly
    ? finding.phase === 'factual' && finding.outcome === 'challenged' : isFactualRisk(finding)).map(finding => finding.id));
  // SQL decides whether a carried contradiction remains unresolved; the
  // browser still matches the complete review and refuses unrelated IDs.
  return (contradictionsOnly || risks.size === preview.requirements.ids.length)
    && new Set(preview.requirements.ids).size === preview.requirements.ids.length
    && preview.requirements.ids.every(id => risks.has(id))
    && findings.size === expected.length
    && new Set(preview.findings.map(finding => finding.id)).size === findings.size
    && preview.findings.length === findings.size
    && preview.findings.every(({ id, quote, phase, sourceRevisionId, contextChanged }) => {
      const full = findings.get(id);
      return full?.quote === quote && full?.phase === phase && full.sourceRevisionId === sourceRevisionId
        && full.contextChanged === contextChanged;
    });
}

export function editorialSnapshotKey(preview: Preview): string {
  return JSON.stringify([preview.requirements.token, preview.review?.id, preview.review?.status, phaseKey(preview.phases, preview.results), preview.findings.map(({ id, quote, phase, sourceRevisionId, contextChanged }) => [id, quote, phase, sourceRevisionId, contextChanged] as const).sort((a, b) => a[0].localeCompare(b[0]))]);
}
