'use client';

import type { Revision } from '@/features/articles/types';

type Props = {
  source: Revision;
  translation: Revision | null;
  currentPtId: string;
  onEdit: (revision: Revision, field: 'title' | 'body', value: string) => void;
  onGenerate: () => Promise<void>;
  generating?: boolean;
  disabled?: boolean;
  editingDisabled?: boolean;
};

export function TranslationPanel({ source, translation, currentPtId, onEdit, onGenerate, generating = false, disabled = false, editingDisabled = false }: Props) {
  const current = Boolean(translation && translation.locale === 'en' && translation.sourcePtRevisionId === currentPtId);
  return <section aria-labelledby="translation-heading">
    <h2 id="translation-heading">Português → English</h2>
    <button type="button" onClick={() => void onGenerate()} disabled={generating || disabled}>{generating ? 'Gerando…' : 'Gerar rascunho em inglês'}</button>
    {translation && !current && <p role="status">Esta tradução está desatualizada. Gere uma nova versão a partir da revisão atual em português.</p>}
    {!translation && <p role="status">Ainda não há uma tradução em inglês.</p>}
    <div className="translation-columns">
      <article>
        <h3>Português · {source.title}</h3>
        <pre style={{ whiteSpace: 'pre-wrap' }}>{source.body}</pre>
      </article>
      <article>
        <h3>English</h3>
        {translation ? <>
          <label>Title <input disabled={editingDisabled} value={translation.title} onChange={(event) => onEdit(translation, 'title', event.target.value)} /></label>
          <label>Body <textarea disabled={editingDisabled} rows={18} value={translation.body} onChange={(event) => onEdit(translation, 'body', event.target.value)} /></label>
          <p>Tradução gerada como rascunho. Revise e salve antes de publicar.</p>
        </> : <p>Gere um rascunho para começar a revisão.</p>}
      </article>
    </div>
  </section>;
}
