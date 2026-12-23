'use client';

import { useEffect, useState } from 'react';
import type { Locale } from '@/features/articles/types';
import { useInterfaceLocale } from '@/features/interface-language/provider';
import { loadRevisionReviewHistoryAction } from './review-actions';
import { copy } from './review-copy';
import { EvidenceList } from './review-evidence';

type ReviewHistory = Awaited<ReturnType<typeof loadRevisionReviewHistoryAction>>;

export function RevisionReviewHistory({ revisionId, locale }: { revisionId: string; locale: Locale }) {
  const labels = copy[useInterfaceLocale()];
  const [history, setHistory] = useState<ReviewHistory | 'error' | null>(null);
  useEffect(() => {
    let active = true;
    void loadRevisionReviewHistoryAction(revisionId).then(findings => {
      if (active) setHistory(findings);
    }).catch(() => {
      if (active) setHistory('error');
    });
    return () => { active = false; };
  }, [revisionId]);

  return <section className="studio-flow" aria-labelledby={'review-history-' + revisionId}>
    <h4 id={'review-history-' + revisionId}>{labels.revisionEvidence}</h4>
    {history === null ? <p role="status">{labels.loadingRevisionEvidence}</p>
      : history === 'error' ? <p role="status">{labels.revisionEvidenceFailed}</p>
      : history.length === 0 ? <p>{labels.noRevisionEvidence}</p>
      : <ul className="studio-findings">{history.map(finding => <li key={finding.id}>
        {finding.outcome && <p>{labels[finding.outcome]}</p>}
        <blockquote lang={locale}>{finding.quote}</blockquote>
        <p lang={locale}>{finding.explanation}</p>
        <EvidenceList finding={finding} />
      </li>)}</ul>}
  </section>;
}
