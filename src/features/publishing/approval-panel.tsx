'use client';

import { useId, useRef, useState } from 'react';
import { useInterfaceLocale } from '@/features/interface-language/provider';
import { copy } from './approval-copy';
import type { ClaimRecheck } from '@/features/ai/review-continuity';
import { copy as reviewCopy } from '@/features/ai/review-copy';
import { editorialSnapshotKey } from '@/features/ai/editorial-snapshot';
import { approveAndPublishAction, unpublishAction } from '@/features/publishing/actions';
import { ArticleDistributionPanel } from '@/features/distribution/article-panel';
import type { PublicationPreview } from '@/features/publishing/service';
import { publishGate } from './publish-gate';
import type { PublicationEffects } from './publication-effects';
import { ArticlePreview, type ArticleRenderState } from '@/features/articles/article-preview';

export function PublicationConsequences({ channels }: Pick<PublicationEffects, 'channels'>) {
  const labels = copy[useInterfaceLocale()];
  return <div className="studio-flow studio-panel-divider">
    <div>
      <h3>{labels.blog}</h3>
      <p>{labels.blogEffect}</p>
    </div>
    <div>
      <h3>{labels.distribution}</h3>
      {channels.length ? <ul className="studio-distribution-list">{channels.map(channel => <li key={channel.channelId}>
        <strong>{channel.name}</strong>
        <p>{labels[channel.effect]}</p>
      </li>)}</ul> : <p>{labels.blogOnly}</p>}
    </div>
  </div>;
}

export type ConfirmedPublication = Pick<PublicationPreview, 'id' | 'articleId' | 'locale' | 'slug' | 'lifecycleToken'>;

function articlePath(locale: PublicationPreview['locale']) {
  return '/' + locale + '/' + (locale === 'pt' ? 'artigos' : 'articles');
}

export function ConfirmedPublicationStatus({ publication }: { publication: ConfirmedPublication }) {
  const labels = copy[useInterfaceLocale()];
  return <section className="studio-panel" aria-labelledby="publication-status-title">
    <h2 id="publication-status-title">{labels.publication}</h2>
    <p role="status">{labels.published}</p>
    <a className="studio-button" href={articlePath(publication.locale) + '/' + publication.slug}>{labels.viewArticle}</a>
    <ArticleDistributionPanel articleId={publication.articleId} published />
  </section>;
}

export function ApprovalPanel({ preview, justPublished = false, publishDisabled = false, reviewActive = false, dirty = false,
  conflict = false, checks = [], previewVersion = null, onPublicationConfirmed, onPublicationChange, onFindingsChange, onReviewStep }: {
  preview: PublicationPreview; justPublished?: boolean; publishDisabled?: boolean; reviewActive?: boolean;
  previewVersion?: number | null; dirty?: boolean; conflict?: boolean; checks?: ClaimRecheck[];
  onPublicationConfirmed: (publication: ConfirmedPublication | null) => void;
  onReviewStep?: () => void;
  onPublicationChange: () => void; onFindingsChange: () => Promise<void>;
}) {
  const locale = useInterfaceLocale();
  const labels = copy[locale];
  const reviewLabels = reviewCopy[locale];
  const token = JSON.stringify([preview.lifecycleToken, preview.effects.token, editorialSnapshotKey(preview)]);
  const [ack, setAck] = useState({ token, ids: new Set<string>(), gap: false });
  if (ack.token !== token) setAck({ token, ids: new Set(), gap: false });
  const required = preview.requirements;
  const findings = preview.findings.filter(finding => required.ids.includes(finding.id));
  const advisory = preview.findings.filter(finding => finding.phase === 'factual' && !required.ids.includes(finding.id));
  const [message, setMessage] = useState<Exclude<keyof typeof labels, 'loadingVersion'> | ''>('');
  const [operation, setOperation] = useState<'publish' | 'withdraw' | null>(null);
  const publishedRevision = justPublished ? preview.id : preview.publishedRevisionId;
  const publishedSlug = justPublished ? preview.slug : preview.publishedSlug;
  const changing = publishedRevision !== preview.id;
  const hasLive = publishedRevision || preview.hasHistoricalPublication || preview.publicationSourceConflict;
  const publishLabel = preview.wasPublished ? labels.publishUpdate : labels.publish;
  const withdrawDialog = useRef<HTMLDialogElement>(null);
  const withdrawTrigger = useRef<HTMLButtonElement>(null);
  const dialogTitle = useId();
  const dialogDescription = useId();
  const allAcknowledged = ack.token === token && ack.ids.size === required.ids.length && (!required.gap || ack.gap);
  const gate = publishGate({ conflict: conflict || Boolean(preview.publicationSourceConflict), dirty,
    active: reviewActive, pending: changing && !allAcknowledged, live: publishedRevision === preview.id });

  const [render, setRender] = useState<ArticleRenderState | null>(null);
  const [renderAttempt, setRenderAttempt] = useState(0);
  const previewKey = JSON.stringify([preview.id, preview.hash, renderAttempt]);
  const renderStatus = render?.key === previewKey ? render.status : 'loading';

  async function publish() {
    if (publishDisabled || operation || gate !== 'ready' || renderStatus !== 'ready') return;
    setOperation('publish');
    setMessage('');
    try {
      const result = await approveAndPublishAction({ revisionId: preview.id, expectedHash: preview.hash, review: preview.review, lifecycleToken: preview.lifecycleToken,
        acknowledgedFindingIds: required.ids.filter(id => ack.ids.has(id)), acknowledgedGap: ack.gap,
        requirementsToken: required.token, effectsToken: preview.effects.token });
      if (result.ok) {
        const { id, articleId, locale, slug, lifecycleToken } = preview;
        onPublicationConfirmed({ id, articleId, locale, slug, lifecycleToken });
        setMessage('published');
        await onFindingsChange();
        onPublicationChange();
        return;
      }
      if (['EFFECTS_STALE', 'FINDINGS_UNACKNOWLEDGED', 'REVIEW_STALE', 'REVIEW_ACTIVE', 'PUBLICATION_STALE', 'PUBLICATION_SOURCE_CONFLICT'].includes(result.code)) {
        setAck({ token, ids: new Set(), gap: false });
        setMessage(result.code === 'REVIEW_ACTIVE' ? 'activeReview'
          : result.code === 'EFFECTS_STALE' ? 'effectsStale'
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
    if (operation || publishDisabled) return;
    setOperation('withdraw');
    try {
      const result = await unpublishAction({ articleId: preview.articleId, locale: preview.locale });
      setMessage(result.ok ? 'withdrawn' : 'withdrawFailed');
      if (result.ok) {
        withdrawDialog.current?.close();
        onPublicationConfirmed(null);
        await onFindingsChange();
        onPublicationChange();
      }
    } catch {
      setMessage('withdrawFailed');
    } finally {
      setOperation(null);
    }
  }

  const basePath = articlePath(preview.locale);
  return (
    <section className="studio-panel" aria-labelledby="publication-preview-title">
      <h2 id="publication-preview-title">{labels.preview}</h2>
      {reviewActive && <div className="studio-feedback">
        <p role="status">{labels.activeReview}</p>
        {onReviewStep && <button type="button" className="studio-button" onClick={onReviewStep}>{reviewLabels.followReview}</button>}
      </div>}
      <div className="studio-inset studio-publication-preview">
        <p className="studio-meta">{labels.language} {preview.locale.toUpperCase()} · URL: {basePath}/{preview.slug}</p>
        <h3 lang={preview.locale}>{preview.title}</h3>
        <p>Tags: {preview.tags.length ? preview.tags.join(', ') : labels.noTags}</p>
        {renderStatus === 'loading' && <p role="status">{previewVersion ? labels.loadingVersion(previewVersion) : labels.loadingPreview}</p>}
        {renderStatus === 'error' && <div className="studio-feedback">
          <p role="status">{labels.renderFailed}</p>
          <button className="studio-button" type="button" onClick={() => setRenderAttempt(attempt => attempt + 1)}>{labels.retryPreview}</button>
        </div>}
        <ArticlePreview body={preview.body} source={labels.publication} locale={preview.locale}
          mode="publication" previewKey={previewKey} onRenderState={setRender} />
      </div>
      {gate === 'save' && <p className="studio-feedback" role="status">{labels.saveBeforePublish}</p>}
      {gate === 'confirm' && <p className="studio-feedback" role="status">{labels.confirmFindings}</p>}
      {checks.map(check => <p className="studio-meta" key={check.id}>
        {reviewLabels.claimOnly} · {reviewLabels[check.recheckStatus]}
        {check.suggestion && <> · <span lang={preview.locale}>{check.suggestion}</span></>}
      </p>)}
      {preview.coverage.claimOnly && !checks.some(check => check.recheckStatus === 'completed')
        && <p className="studio-meta">{labels.scopedCoverage}</p>}
      {changing && (gate === 'ready' || gate === 'confirm') && required.incomplete
        && <p className="studio-meta">{labels.incompleteReview}</p>}
      {changing && (gate === 'ready' || gate === 'confirm') && advisory.some(finding => finding.outcome === 'insufficient')
        && <p className="studio-meta">{labels.insufficientEvidence}</p>}
      {changing && (gate === 'ready' || gate === 'confirm') && advisory.some(finding => finding.outcome === 'mixed')
        && <p className="studio-meta">{labels.mixedEvidence}</p>}
      {changing && (gate === 'ready' || gate === 'confirm') && !required.gap && !required.incomplete
        && !preview.coverage.checkedRevisionId && !preview.coverage.claimOnly && !checks.length
        && <p className="studio-meta">{labels.noFactualReview}</p>}
      {changing && (gate === 'ready' || gate === 'confirm') && (findings.length > 0 || required.gap) && (
        <fieldset className="studio-checklist" disabled={operation !== null || publishDisabled}>
          <legend>{labels.acknowledge}</legend>
          {findings.map((finding) => <label key={finding.id} className="studio-check">
            <input type="checkbox" checked={ack.ids.has(finding.id)} onChange={(event) => {
              const checked = event.target.checked;
              setAck(current => {
                const ids = new Set(current.ids);
                if (checked) ids.add(finding.id); else ids.delete(finding.id);
                return { ...current, ids };
              });
            }} />
            <span>{finding.sourceRevisionId ? labels.priorFinding : labels.factualFinding}: <span lang={preview.locale}>{finding.quote}</span>{finding.contextChanged && ' ' + labels.contextChanged}</span>
          </label>)}
          {required.gap && <label className="studio-check">
            <input type="checkbox" checked={ack.gap} onChange={event => setAck({ ...ack, gap: event.target.checked })} />
            <span>{labels.acknowledgeGap}</span>
          </label>}
        </fieldset>
      )}
      {publishedRevision && <p className="studio-meta">{!changing
        ? labels.statusLive : labels.statusOlder}</p>}
      {preview.publicationSourceConflict && <p className="studio-feedback" role="status">{labels.blocked}</p>}
      {changing && <PublicationConsequences channels={preview.effects.channels} />}
      <div className="studio-actions studio-panel-divider">
        {changing && <button className="studio-button studio-button--primary" type="button"
          disabled={operation !== null || publishDisabled || gate !== 'ready' || !allAcknowledged || renderStatus !== 'ready'}
          onClick={() => void publish()}>
          {operation === 'publish' ? labels.publishing : publishLabel}
        </button>}
        {publishedRevision && publishedSlug && <a className="studio-button" href={`${basePath}/${publishedSlug}`}>{labels.viewArticle}</a>}
        {hasLive && <button ref={withdrawTrigger} className="studio-button studio-button--danger" type="button" aria-haspopup="dialog"
          disabled={operation !== null || publishDisabled} onClick={() => { setMessage(''); withdrawDialog.current?.showModal(); }}>{labels.withdraw}</button>}
      </div>
      <dialog ref={withdrawDialog} className="studio-dialog" aria-labelledby={dialogTitle} aria-describedby={dialogDescription}
        onCancel={event => { if (operation === 'withdraw') event.preventDefault(); }}
        onClose={() => { if (operation !== 'withdraw') withdrawTrigger.current?.focus({ preventScroll: true }); }}>
        <div className="studio-dialog-content">
          <h2 id={dialogTitle}>{labels.withdraw}</h2>
          <p id={dialogDescription}>{labels.withdrawConfirmation}</p>
          {message === 'withdrawFailed' && <p role="alert">{labels.withdrawFailed}</p>}
          <div className="studio-actions">
            <button type="button" className="studio-button" autoFocus disabled={operation !== null}
              onClick={() => withdrawDialog.current?.close()}>{labels.cancelWithdrawal}</button>
            <button type="button" className="studio-button studio-button--danger" disabled={operation !== null || publishDisabled}
              onClick={() => void withdraw()}>{operation === 'withdraw' ? labels.withdrawing : labels.confirmWithdrawal}</button>
          </div>
        </div>
      </dialog>
      {(publishedRevision || preview.wasPublished || preview.hasHistoricalPublication) &&
        <ArticleDistributionPanel key={JSON.stringify([preview.articleId, preview.lifecycleToken])}
          articleId={preview.articleId} published={Boolean(publishedRevision)} />}
      {message && message !== 'withdrawFailed' && <p className="studio-feedback" role="status">{labels[message]}</p>}
    </section>
  );
}
