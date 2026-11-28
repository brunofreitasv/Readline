'use client';

import { useState } from 'react';
import { approveAndPublishAction, unpublishAction } from '@/features/publishing/actions';
import type { PublicationPreview } from '@/features/publishing/service';

export function ApprovalPanel({ preview }: { preview: PublicationPreview }) {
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
      if (result.ok) setPublishedRevision(preview.id);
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
      if (result.ok) setPublishedRevision(null);
      setMessage(result.ok ? 'Retirado do blog.' : 'Não foi possível retirar o artigo.');
    } catch {
      setMessage('Não foi possível retirar o artigo.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby="publication-preview-title">
      <h2 id="publication-preview-title">Prévia exata da publicação</h2>
      <p>Idioma: {preview.locale.toUpperCase()} · URL: /{preview.locale}/{preview.locale === 'pt' ? 'artigos' : 'articles'}/{preview.slug}</p>
      <article>
        <h3>{preview.title}</h3>
        <p>Tags: {preview.tags.length ? preview.tags.join(', ') : 'nenhuma'}</p>
        <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{preview.body}</pre>
      </article>
      {preview.findings.length > 0 && (
        <fieldset>
          <legend>Reconheça cada apontamento antes de publicar</legend>
          {preview.findings.map((finding) => (
            <label key={finding.id} style={{ display: 'block', marginBlock: '0.75rem' }}>
              <input
                type="checkbox"
                checked={acknowledged.includes(finding.id)}
                onChange={(event) => setAcknowledged((current) => event.target.checked
                  ? [...current, finding.id]
                  : current.filter((id) => id !== finding.id))}
              />{' '}
              Reconheço o apontamento {finding.status} ({finding.id})
            </label>
          ))}
        </fieldset>
      )}
      <button type="button" disabled={busy || !allAcknowledged} onClick={publish}>
        {busy ? 'Publicando…' : 'Aprovar e publicar no blog'}
      </button>
      <p role="status" aria-live="polite">{message}</p>
      {publishedRevision && <p>
        <a href={`/studio/distribution/${publishedRevision}`}>Preparar LinkedIn e Substack</a>{' '}
        <button type="button" disabled={busy} onClick={() => void withdraw()}>Retirar do blog</button>
      </p>}
    </section>
  );
}
