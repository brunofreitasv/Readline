'use client';

import { useState } from 'react';
import { useInterfaceLocale } from '@/features/interface-language/provider';
import { copy } from './approval-copy';
import type { ReviewPhaseStatus } from '@/features/ai/contracts';
import { editorialSnapshotKey } from '@/features/ai/editorial-snapshot';
import { approveAndPublishAction, unpublishAction } from '@/features/publishing/actions';
import { ArticleDistributionPanel } from '@/features/distribution/article-panel';
import type { PublicationPreview } from '@/features/publishing/service';
import { publishGate } from './publish-gate';

export function ApprovalPanel({ preview, publishDisabled = false, reviewActive = false, dirty = false, conflict = false, factualStatus, onPublicationChange, onFindingsChange }: {
  preview: PublicationPreview; publishDisabled?: boolean; reviewActive?: boolean; dirty?: boolean; conflict?: boolean; factualStatus?: ReviewPhaseStatus;
  onPublicationChange: () => void; onFindingsChange: () => Promise<void>;
}) {
  const labels = copy[useInterfaceLocale()];
  const token = JSON.stringify([preview.lifecycleToken, editorialSnapshotKey(preview)]);
  const [ack, setAck] = useState<{ token: string; ids: string[] }>({ token, ids: [] });
  const acknowledged = ack.token === token ? ack.ids : [];
  const [message, setMessage] = useState<keyof typeof labels | ''>('');
  const [operation, setOperation] = useState<'publish' | 'withdraw' | null>(null);
  const publishedRevision = preview.publishedRevisionId;
  const changing = publishedRevision !== preview.id;
  const hasLive = publishedRevision || preview.hasHistoricalPublication || preview.publicationSourceConflict;
  const allAcknowledged = preview.findings.every((finding) => acknowledged.includes(finding.id));
  const gate = publishGate({ conflict: conflict || Boolean(preview.publicationSourceConflict), dirty,
    active: reviewActive, pending: changing && !allAcknowledged, live: publishedRevision === preview.id });

  async function publish() {
    setOperation('publish');
    setMessage('');
    try {
      const result = await approveAndPublishAction({ revisionId: preview.id, expectedHash: preview.hash, review: preview.review, lifecycleToken: preview.lifecycleToken,
        acknowledgedFindingIds: preview.findings.filter(({ id }) => acknowledged.includes(id)).map(({ id }) => id) });
      if (result.ok) {
        setMessage('published');
        await onFindingsChange();
        onPublicationChange();
        return;
      }
      if (['FINDINGS_UNACKNOWLEDGED', 'REVIEW_STALE', 'REVIEW_ACTIVE', 'PUBLICATION_STALE', 'PUBLICATION_SOURCE_CONFLICT'].includes(result.code)) {
        setAck({ token, ids: [] });
        setMessage(result.code === 'REVIEW_ACTIVE' ? 'activeReview'
          : result.code === 'PUBLICATION_STALE' ? 'publicationStale'
          : result.code === 'PUBLICATION_SOURCE_CONFLICT' ? 'sourceConflict'
          : 'staleReview');
        await onFindingsChange();
      } else {
        setMessage(result.code === 'STALE' ? 'staleDraft'
          : 'publishFailed');
      }
    } catch {
      setMessage('publishUncertain');
      await onFindingsChange();
    } finally {
      setOperation(null);
    }
  }

  async function withdraw() {
    if (!window.confirm(labels.withdrawConfirmation)) return;
    setOperation('withdraw');
    try {
      const result = await unpublishAction({ articleId: preview.articleId, locale: preview.locale });
      setMessage(result.ok ? 'withdrawn' : 'withdrawFailed');
      if (result.ok) { await onFindingsChange(); onPublicationChange(); }
    } catch {
      setMessage('withdrawFailed');
    } finally {
      setOperation(null);
    }
  }

  const articlePath = `/${preview.locale}/${preview.locale === 'pt' ? 'artigos' : 'articles'}`;
  return (
    <section className="studio-panel" aria-labelledby="publication-preview-title">
      <h2 id="publication-preview-title">{labels.publication}</h2>
      <details className="studio-inset studio-publication-preview">
        <summary>{labels.preview}</summary>
        <p className="studio-meta">{labels.language} {preview.locale.toUpperCase()} · URL: {articlePath}/{preview.slug}</p>
        <h3 lang={preview.locale}>{preview.title}</h3>
        <p>Tags: {preview.tags.length ? preview.tags.join(', ') : labels.noTags}</p>
        <pre className="studio-plain-preview" lang={preview.locale}>{preview.body}</pre>
      </details>
      {gate === 'wait' && <p className="studio-feedback" role="status">{labels.activeReview}</p>}
      {gate === 'save' && <p className="studio-feedback" role="status">{labels.saveBeforePublish}</p>}
      {gate === 'confirm' && <p className="studio-feedback" role="status">{labels.confirmFindings}</p>}
      {changing && preview.findings.length > 0 && (
        <fieldset className="studio-checklist" disabled={operation !== null || reviewActive || publishDisabled}>
          <legend>{labels.acknowledge}</legend>
          {preview.findings.map((finding) => <label key={finding.id} className="studio-check">
            <input type="checkbox" checked={acknowledged.includes(finding.id)} onChange={(event) => {
              const checked = event.target.checked;
              setAck(current => {
                const ids = current.token === token ? current.ids : [];
                return { token, ids: checked ? [...ids, finding.id] : ids.filter(id => id !== finding.id) };
              });
            }} />
            <span>{finding.sourceRevisionId ? labels.priorFinding : finding.phase === 'editorial' ? labels.editorialFinding : finding.phase === 'factual' ? labels.factualFinding : labels.finding}: <span lang={preview.locale}>{finding.quote}</span>{finding.contextChanged && ' ' + labels.contextChanged}</span>
          </label>)}
        </fieldset>
      )}
      {publishedRevision && <p className="studio-meta">{!changing
        ? labels.statusLive : labels.statusOlder}</p>}
      {preview.publicationSourceConflict && <p className="studio-feedback" role="status">{labels.blocked}</p>}
      <div className="studio-actions studio-panel-divider">
        {changing && <button className="studio-button studio-button--primary" type="button"
          disabled={operation !== null || publishDisabled || gate !== 'ready' || !allAcknowledged}
          onClick={() => void publish()}>
          {operation === 'publish' ? labels.publishing : preview.wasPublished ? labels.publishUpdate : labels.publish}
        </button>}
        {publishedRevision && preview.publishedSlug && <a className="studio-button" href={`${articlePath}/${preview.publishedSlug}`}>{labels.viewArticle}</a>}
        {hasLive && <button className="studio-button studio-button--danger" type="button" disabled={operation !== null || publishDisabled}
          onClick={() => void withdraw()}>{labels.withdraw}</button>}
      </div>
      {(publishedRevision || preview.wasPublished || preview.hasHistoricalPublication) &&
        <ArticleDistributionPanel key={JSON.stringify([preview.articleId, preview.lifecycleToken])}
          articleId={preview.articleId} published={Boolean(publishedRevision)} />}
      {message && <p className="studio-feedback" role="status">{labels[message]}</p>}
    </section>
  );
}
