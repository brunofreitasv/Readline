'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReviewPhaseStatus } from '@/features/ai/contracts';
import { editorialSnapshotKey } from '@/features/ai/editorial-snapshot';
import { approveAndPublishAction, publicationOutboxStatusAction, retryPublicationOutboxAction, unpublishAction } from '@/features/publishing/actions';
import type { PublicationDeliveryStatus, PublicationPreview } from '@/features/publishing/service';

export function ApprovalPanel({ preview, publishDisabled = false, reviewActive = false, factualStatus, onPublicationChange, onFindingsChange }: {
  preview: PublicationPreview; publishDisabled?: boolean; reviewActive?: boolean; factualStatus?: ReviewPhaseStatus;
  onPublicationChange: () => void; onFindingsChange: () => Promise<void>;
}) {
  const token = JSON.stringify([preview.lifecycleToken, editorialSnapshotKey(preview)]);
  const [ack, setAck] = useState<{ token: string; ids: string[] }>({ token, ids: [] });
  const acknowledged = ack.token === token ? ack.ids : [];
  const [message, setMessage] = useState('');
  const [delivery, setDelivery] = useState<PublicationDeliveryStatus | null>(null);
  const [deliveryError, setDeliveryError] = useState('');
  const [operation, setOperation] = useState<'publish' | 'withdraw' | 'retry' | null>(null);
  const request = useRef(0);
  const publishedRevision = preview.publishedRevisionId;
  const hasLive = publishedRevision || preview.hasHistoricalPublication || preview.publicationSourceConflict;
  const allAcknowledged = preview.findings.every((finding) => acknowledged.includes(finding.id));
  const readDelivery = useCallback(async () => {
    const version = ++request.current;
    try {
      const result = await publicationOutboxStatusAction(preview.articleId);
      if (version !== request.current) return;
      if (!result.ok) throw new Error();
      setDelivery(result.delivery);
      setDeliveryError('');
    } catch {
      if (version !== request.current) return;
      setDelivery(null);
      setDeliveryError('Não foi possível consultar a entrega.');
    }
  }, [preview.articleId]);

  useEffect(() => {
    if (!publishedRevision) return;
    const timer = window.setTimeout(() => void readDelivery(), 0);
    return () => window.clearTimeout(timer);
  }, [publishedRevision, readDelivery]);
  useEffect(() => {
    if (!publishedRevision || delivery?.revisionId !== publishedRevision || delivery?.status !== 'pending') return;
    const timer = window.setInterval(() => void readDelivery(), 8000);
    return () => window.clearInterval(timer);
  }, [publishedRevision, delivery?.revisionId, delivery?.status, readDelivery]);

  async function publish() {
    setOperation('publish');
    setMessage('');
    try {
      const result = await approveAndPublishAction({ revisionId: preview.id, expectedHash: preview.hash, review: preview.review, lifecycleToken: preview.lifecycleToken,
        acknowledgedFindingIds: preview.findings.filter(({ id }) => acknowledged.includes(id)).map(({ id }) => id) });
      if (result.ok) {
        setMessage('Publicado no blog.');
        await onFindingsChange();
        onPublicationChange();
        return;
      }
      if (['FINDINGS_UNACKNOWLEDGED', 'REVIEW_STALE', 'REVIEW_ACTIVE', 'PUBLICATION_STALE', 'PUBLICATION_SOURCE_CONFLICT'].includes(result.code)) {
        setAck({ token, ids: [] });
        setMessage(result.code === 'REVIEW_ACTIVE' ? 'Aguarde ou cancele a revisão para poder publicar.'
          : result.code === 'PUBLICATION_STALE' ? 'A publicação no blog mudou. Confira o estado atual antes de confirmar novamente.'
          : result.code === 'PUBLICATION_SOURCE_CONFLICT' ? 'Retire as edições atuais do blog antes de publicar este original.'
          : 'A revisão mudou. Confira e reconheça os apontamentos atuais antes de publicar.');
        await onFindingsChange();
      } else {
        setMessage(result.code === 'STALE' ? 'O rascunho salvo mudou. Seu texto local continua aqui; confira a versão atual antes de publicar.'
          : 'Não foi possível publicar.');
      }
    } catch {
      setMessage('Não foi possível confirmar a publicação. Atualize a prévia para conferir.');
      await onFindingsChange();
    } finally {
      setOperation(null);
    }
  }

  async function withdraw() {
    if (!window.confirm('Retirar o original e todas as versões deste artigo do blog? Isso não desfaz publicações externas.')) return;
    setOperation('withdraw');
    try {
      const result = await unpublishAction({ articleId: preview.articleId, locale: preview.locale });
      setMessage(result.ok ? 'Retirado do blog.' : 'Não foi possível retirar o artigo.');
      if (result.ok) { await onFindingsChange(); onPublicationChange(); }
    } catch {
      setMessage('Não foi possível retirar o artigo.');
    } finally {
      setOperation(null);
    }
  }

  async function retry(eventId: string) {
    setOperation('retry');
    setMessage('');
    try {
      const result = await retryPublicationOutboxAction(eventId);
      setMessage(result.ok ? 'Entrega colocada na fila novamente.' : 'Esta entrega não está disponível para nova tentativa.');
      await readDelivery();
    } catch {
      setMessage('Não foi possível colocar a entrega na fila.');
    } finally { setOperation(null); }
  }

  const articlePath = `/${preview.locale}/${preview.locale === 'pt' ? 'artigos' : 'articles'}`;
  const changing = publishedRevision !== preview.id;
  return (
    <section className="studio-panel" aria-labelledby="publication-preview-title">
      <h2 id="publication-preview-title">Publicação</h2>
      <details className="studio-inset studio-publication-preview">
        <summary>Prévia exata da publicação</summary>
        <p className="studio-meta">Idioma: {preview.locale.toUpperCase()} · URL: {articlePath}/{preview.slug}</p>
        <h3 lang={preview.locale}>{preview.title}</h3>
        <p>Tags: {preview.tags.length ? preview.tags.join(', ') : 'nenhuma'}</p>
        <pre className="studio-plain-preview" lang={preview.locale}>{preview.body}</pre>
      </details>
      {changing && factualStatus !== 'completed' && <p className="studio-meta">A checagem factual desta revisão não foi concluída. Você pode publicar mesmo assim.</p>}
      {changing && preview.findings.length > 0 && (
        <fieldset className="studio-checklist" disabled={operation !== null || reviewActive || publishDisabled}>
          <legend>Reconheça os apontamentos desta revisão antes de publicar</legend>
          {preview.findings.map((finding) => <label key={finding.id} className="studio-check">
            <input type="checkbox" checked={acknowledged.includes(finding.id)} onChange={(event) => {
              const checked = event.target.checked;
              setAck(current => {
                const ids = current.token === token ? current.ids : [];
                return { token, ids: checked ? [...ids, finding.id] : ids.filter(id => id !== finding.id) };
              });
            }} />
            <span>{finding.phase === 'editorial' ? 'Sugestão editorial' : finding.phase === 'factual' ? 'Apontamento factual' : 'Apontamento'}: {finding.quote}</span>
          </label>)}
        </fieldset>
      )}
      {publishedRevision && <p className="studio-meta">{!changing
        ? `Publicado · ${preview.locale.toUpperCase()}` : 'Uma revisão anterior está publicada.'}</p>}
      {preview.publicationSourceConflict && <p className="studio-feedback" role="status">As edições no blog não correspondem ao idioma do original atual. Retire o artigo e todas as versões publicadas antes de publicar o original deste editor.</p>}
      <div className="studio-actions studio-panel-divider">
        {changing && <button className="studio-button studio-button--primary" type="button"
          disabled={operation !== null || publishDisabled || Boolean(preview.publicationSourceConflict) || !allAcknowledged || reviewActive}
          onClick={() => void publish()}>
          {operation === 'publish' ? 'Publicando…' : preview.wasPublished ? 'Publicar atualização' : 'Publicar'}
        </button>}
        {publishedRevision && preview.publishedSlug && <a className="studio-button" href={`${articlePath}/${preview.publishedSlug}`}>Ver artigo</a>}
        {hasLive && <button className="studio-button studio-button--danger" type="button" disabled={operation !== null || publishDisabled}
          onClick={() => void withdraw()}>Retirar do blog</button>}
      </div>
      {publishedRevision && delivery?.revisionId === publishedRevision && <div className="studio-actions">
        <p className="studio-meta" role="status">Entrega do evento: {delivery.status === 'pending' ? 'pendente' : delivery.status === 'failed'
          ? 'falhou' : 'aceita pelo serviço de distribuição. Isso não confirma uma publicação externa.'}</p>
        {delivery.status === 'failed' && <button className="studio-button" type="button" disabled={operation !== null}
          onClick={() => void retry(delivery.eventId)}>Tentar entrega novamente</button>}
      </div>}
      {publishedRevision && deliveryError && <div className="studio-actions">
        <p className="studio-meta" role="status">{deliveryError}</p>
        <button className="studio-button" type="button" onClick={() => void readDelivery()}>Consultar entrega novamente</button>
      </div>}
      {message && <p className="studio-feedback" role="status">{message}</p>}
    </section>
  );
}
