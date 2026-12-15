'use client';

import { useState } from 'react';
import { findingStatusLabels } from '@/features/ai/review';
import { approveAndPublishAction, unpublishAction } from '@/features/publishing/actions';
import type { PublicationPreview } from '@/features/publishing/service';

export function ApprovalPanel({ preview, publishDisabled = false, onPublicationChange, onFindingsChange }: { preview: PublicationPreview; publishDisabled?: boolean; onPublicationChange?: () => void; onFindingsChange?: () => void }) {
  const [acknowledged, setAcknowledged] = useState<string[]>([]);
  const [message, setMessage] = useState('');
  const [publishedRevision, setPublishedRevision] = useState(preview.publishedRevisionId);
  const [publishedSlug, setPublishedSlug] = useState(preview.publishedSlug);
  const [operation, setOperation] = useState<'publish' | 'withdraw' | null>(null);
  const allAcknowledged = preview.findings.every((finding) => acknowledged.includes(finding.id));

  async function publish() {
    setOperation('publish');
    setMessage('');
    try {
      const result = await approveAndPublishAction({ revisionId: preview.id, expectedHash: preview.hash,
        acknowledgedFindingIds: preview.findings.filter(({ id }) => acknowledged.includes(id)).map(({ id }) => id) });
      if (result.ok) { setPublishedRevision(preview.id); setPublishedSlug(preview.slug); onPublicationChange?.(); }
      if (!result.ok && result.code === 'FINDINGS_UNACKNOWLEDGED') onFindingsChange?.();
      setMessage(result.ok ? 'Publicado no blog.' : `Não foi possível publicar: ${result.code}`);
    } catch {
      setMessage('Não foi possível publicar.');
    } finally {
      setOperation(null);
    }
  }

  async function withdraw() {
    if (!window.confirm('Retirar o original e todas as versões deste artigo do blog? Posts externos permanecem publicados. Uma tradução pendente será cancelada, mas pode já ter gerado custo.')) return;
    setOperation('withdraw');
    try {
      const result = await unpublishAction({ articleId: preview.articleId, locale: preview.locale });
      if (result.ok) { setPublishedRevision(null); setPublishedSlug(null); onPublicationChange?.(); }
      setMessage(result.ok ? 'Retirado do blog.' : 'Não foi possível retirar o artigo.');
    } catch {
      setMessage('Não foi possível retirar o artigo.');
    } finally {
      setOperation(null);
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
      {publishedRevision && <p className="studio-meta">{publishedRevision === preview.id
        ? `Publicado · ${preview.locale.toUpperCase()}` : 'Uma revisão anterior está publicada.'}</p>}
      <div className="studio-actions studio-panel-divider">
        {publishedRevision !== preview.id && <button className="studio-button studio-button--primary" type="button"
          disabled={operation !== null || publishDisabled || !allAcknowledged} onClick={publish}>
          {operation === 'publish' ? 'Publicando…' : 'Publicar original'}
        </button>}
        {publishedRevision && <>
          {publishedSlug && <a className="studio-button" href={`/${preview.locale}/${preview.locale === 'pt' ? 'artigos' : 'articles'}/${publishedSlug}`}>Ver artigo</a>}
          <a className="studio-button" href={`/studio/distribution/${publishedRevision}`}>Preparar LinkedIn e Substack</a>
          <button className="studio-button studio-button--danger" type="button" disabled={operation !== null || publishDisabled} onClick={() => void withdraw()}>Retirar do blog</button>
        </>}
      </div>
      <p className="studio-feedback" role="status" aria-live="polite">{message}</p>
    </section>
  );
}
