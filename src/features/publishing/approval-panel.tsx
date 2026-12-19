'use client';

import { useState } from 'react';
import { useInterfaceLocale } from '@/features/interface-language/provider';
import { copy } from './approval-copy';
import { editorialSnapshotKey } from '@/features/ai/editorial-snapshot';
import { approveAndPublishAction, unpublishAction } from '@/features/publishing/actions';
import { ArticleDistributionPanel } from '@/features/distribution/article-panel';
import type { PublicationPreview } from '@/features/publishing/service';
import { publishGate } from './publish-gate';
import type { PublicationEffects } from './publication-effects';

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
  conflict = false, onPublicationConfirmed, onPublicationChange, onFindingsChange }: {
  preview: PublicationPreview; justPublished?: boolean; publishDisabled?: boolean; reviewActive?: boolean;
  dirty?: boolean; conflict?: boolean;
  onPublicationConfirmed: (publication: ConfirmedPublication | null) => void;
  onPublicationChange: () => void; onFindingsChange: () => Promise<void>;
}) {
  const labels = copy[useInterfaceLocale()];
  const token = JSON.stringify([preview.lifecycleToken, preview.effects.token, editorialSnapshotKey(preview)]);
  const [ack, setAck] = useState({ token, ids: new Set<string>(), gap: false });
  if (ack.token !== token) setAck({ token, ids: new Set(), gap: false });
  const required = preview.requirements;
  const findings = preview.findings.filter(finding => required.ids.includes(finding.id));
  const [message, setMessage] = useState<keyof typeof labels | ''>('');
  const [operation, setOperation] = useState<'publish' | 'withdraw' | null>(null);
  const publishedRevision = justPublished ? preview.id : preview.publishedRevisionId;
  const publishedSlug = justPublished ? preview.slug : preview.publishedSlug;
  const changing = publishedRevision !== preview.id;
  const hasLive = publishedRevision || preview.hasHistoricalPublication || preview.publicationSourceConflict;
  const firstEffect = preview.effects.channels[0]?.effect;
  const publishLabel = preview.wasPublished ? labels.publishUpdate
    : firstEffect === 'draft' ? labels.publishAndDraft : firstEffect === 'queue' ? labels.publishAndQueue : labels.publish;
  const allAcknowledged = ack.token === token && ack.ids.size === required.ids.length && (!required.gap || ack.gap);
  const gate = publishGate({ conflict: conflict || Boolean(preview.publicationSourceConflict), dirty,
    active: reviewActive, pending: changing && !allAcknowledged, live: publishedRevision === preview.id });

  async function publish() {
    if (publishDisabled || operation || gate !== 'ready') return;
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
    if (!window.confirm(labels.withdrawConfirmation)) return;
    setOperation('withdraw');
    try {
      const result = await unpublishAction({ articleId: preview.articleId, locale: preview.locale });
      setMessage(result.ok ? 'withdrawn' : 'withdrawFailed');
      if (result.ok) {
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
      <h2 id="publication-preview-title">{labels.publication}</h2>
      <details className="studio-inset studio-publication-preview">
        <summary>{labels.preview}</summary>
        <p className="studio-meta">{labels.language} {preview.locale.toUpperCase()} · URL: {basePath}/{preview.slug}</p>
        <h3 lang={preview.locale}>{preview.title}</h3>
        <p>Tags: {preview.tags.length ? preview.tags.join(', ') : labels.noTags}</p>
        <article className="markdown studio-article-preview" lang={preview.locale} dangerouslySetInnerHTML={{ __html: preview.renderedBody }} />
      </details>
      {gate === 'wait' && <p className="studio-feedback" role="status">{labels.activeReview}</p>}
      {gate === 'save' && <p className="studio-feedback" role="status">{labels.saveBeforePublish}</p>}
      {gate === 'confirm' && <p className="studio-feedback" role="status">{labels.confirmFindings}</p>}
      {changing && gate === 'ready' && !required.gap && !preview.coverage.checkedRevisionId && !preview.coverage.claimOnly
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
          disabled={operation !== null || publishDisabled || gate !== 'ready' || !allAcknowledged}
          onClick={() => void publish()}>
          {operation === 'publish' ? labels.publishing : publishLabel}
        </button>}
        {publishedRevision && publishedSlug && <a className="studio-button" href={`${basePath}/${publishedSlug}`}>{labels.viewArticle}</a>}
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
