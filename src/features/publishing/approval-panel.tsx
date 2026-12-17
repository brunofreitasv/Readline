'use client';

import { useState } from 'react';
import type { ReviewPhaseStatus } from '@/features/ai/contracts';
import { editorialSnapshotKey } from '@/features/ai/editorial-snapshot';
import { approveAndPublishAction, unpublishAction } from '@/features/publishing/actions';
import { ArticleDistributionPanel } from '@/features/distribution/article-panel';
import type { PublicationPreview } from '@/features/publishing/service';

export function ApprovalPanel({ preview, publishDisabled = false, reviewActive = false, factualStatus, onPublicationChange, onFindingsChange }: {
  preview: PublicationPreview; publishDisabled?: boolean; reviewActive?: boolean; factualStatus?: ReviewPhaseStatus;
  onPublicationChange: () => void; onFindingsChange: () => Promise<void>;
}) {
  const token = JSON.stringify([preview.lifecycleToken, editorialSnapshotKey(preview)]);
  const [ack, setAck] = useState<{ token: string; ids: string[] }>({ token, ids: [] });
  const acknowledged = ack.token === token ? ack.ids : [];
  const [message, setMessage] = useState('');
  const [operation, setOperation] = useState<'publish' | 'withdraw' | null>(null);
  const publishedRevision = preview.publishedRevisionId;
  const hasLive = publishedRevision || preview.hasHistoricalPublication || preview.publicationSourceConflict;
  const allAcknowledged = preview.findings.every((finding) => acknowledged.includes(finding.id));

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
          <legend>Reconheça os apontamentos antes de publicar</legend>
          {preview.findings.map((finding) => <label key={finding.id} className="studio-check">
            <input type="checkbox" checked={acknowledged.includes(finding.id)} onChange={(event) => {
              const checked = event.target.checked;
              setAck(current => {
                const ids = current.token === token ? current.ids : [];
                return { token, ids: checked ? [...ids, finding.id] : ids.filter(id => id !== finding.id) };
              });
            }} />
            <span>{finding.sourceRevisionId ? 'Apontamento factual anterior' : finding.phase === 'editorial' ? 'Sugestão editorial' : finding.phase === 'factual' ? 'Apontamento factual' : 'Apontamento'}: {finding.quote}{finding.contextChanged && ' (o contexto mudou)'}</span>
          </label>)}
        </fieldset>
      )}
      {publishedRevision && <p className="studio-meta">{!changing
        ? `Publicado no blog · ${preview.locale.toUpperCase()}` : 'Uma revisão anterior está publicada no blog.'}</p>}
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
      {(publishedRevision || preview.wasPublished || preview.hasHistoricalPublication) &&
        <ArticleDistributionPanel key={JSON.stringify([preview.articleId, preview.lifecycleToken])}
          articleId={preview.articleId} published={Boolean(publishedRevision)} />}
      {message && <p className="studio-feedback" role="status">{message}</p>}
    </section>
  );
}
