'use client';

import { useState } from 'react';
import { findingStatusLabels } from '@/features/ai/review';
import { approveAndPublishAction, unpublishAction } from '@/features/publishing/actions';
import type { PublicationPreview } from '@/features/publishing/service';

export function ApprovalPanel({ preview, publishDisabled = false, onPublicationChange }: { preview: PublicationPreview; publishDisabled?: boolean; onPublicationChange?: () => void }) {
  const [acknowledged, setAcknowledged] = useState<string[]>([]);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [publishedRevision, setPublishedRevision] = useState(preview.publishedRevisionId);
  const allAcknowledged = preview.findings.every((finding) => acknowledged.includes(finding.id));

  async function publish() {
    setBusy(true);
    setMessage('');
    try {
      const result = await approveAndPublishAction({ revisionId: preview.id, expectedHash: preview.hash,
        acknowledgedFindingIds: acknowledged });
      if (result.ok) { setPublishedRevision(preview.id); onPublicationChange?.(); }
      setMessage(result.ok ? 'Publicado no blog.' : `Não foi possível publicar: ${result.code}`);
    } catch {
      setMessage('Não foi possível publicar.');
    } finally {
      setBusy(false);
    }
  }

  async function withdraw() {
    if (!window.confirm('Retirar o artigo deste idioma do blog? Posts externos permanecem publicados.')) return;
    setBusy(true);
    try {
      const result = await unpublishAction({ articleId: preview.articleId, locale: preview.locale });
      if (result.ok) { setPublishedRevision(null); onPublicationChange?.(); }
      setMessage(result.ok ? 'Retirado do blog.' : 'Não foi possível retirar o artigo.');
    } catch {
      setMessage('Não foi possível retirar o artigo.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="studio-panel" aria-labelledby="publication-preview-title">
      <h2 id="publication-preview-title">Prévia exata da publicação</h2>
      <p className="studio-meta">Idioma: {preview.locale.toUpperCase()} · URL: /{preview.locale}/{preview.locale === 'pt' ? 'artigos' : 'articles'}/{preview.slug}</p>
      <article className="studio-inset">
        <h3 lang={preview.locale}>{preview.title}</h3>
        <p>Tags: {preview.tags.length ? preview.tags.join(', ') : 'nenhuma'}</p>
        <pre className="studio-plain-preview" lang={preview.locale}>{preview.body}</pre>
      </article>
      {preview.findings.length > 0 && (
        <fieldset className="studio-checklist">
          <legend>Reconheça cada apontamento antes de publicar</legend>
          {preview.findings.map((finding) => (
            <label key={finding.id} className="studio-check">
              <input
                type="checkbox"
                checked={acknowledged.includes(finding.id)}
                onChange={(event) => setAcknowledged((current) => event.target.checked
                  ? [...current, finding.id]
                  : current.filter((id) => id !== finding.id))}
              />
              <span>Reconheço o apontamento {findingStatusLabels[finding.status].toLocaleLowerCase('pt-BR')} ({finding.id})</span>
            </label>
          ))}
        </fieldset>
      )}
      {!preview.pairReviewed && <p className="studio-feedback">Prepare e confirme a revisão das duas versões antes de publicar.</p>}
      <div className="studio-actions studio-panel-divider">
        <button className="studio-button studio-button--primary" type="button" disabled={busy || publishDisabled || !preview.pairReviewed || !allAcknowledged} onClick={publish}>
          {busy ? 'Publicando…' : 'Aprovar e publicar no blog'}
        </button>
        {publishedRevision && <>
          <a className="studio-button" href={`/studio/distribution/${publishedRevision}`}>Preparar LinkedIn e Substack</a>
          <button className="studio-button studio-button--danger" type="button" disabled={busy} onClick={() => void withdraw()}>Retirar do blog</button>
        </>}
      </div>
      <p className="studio-feedback" role="status" aria-live="polite">{message}</p>
    </section>
  );
}
