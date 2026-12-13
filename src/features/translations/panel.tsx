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
  return <>
    <div className="studio-actions">
      <button className="studio-button studio-button--primary" type="button" onClick={() => void onGenerate()} disabled={generating || disabled}>{generating ? 'Gerando…' : 'Gerar rascunho em inglês'}</button>
    </div>
    {translation && !current && <p className="studio-feedback" role="status">Esta tradução está desatualizada. Gere uma nova versão a partir da revisão atual em português.</p>}
    {!translation && <p className="studio-feedback" role="status">Ainda não há uma tradução em inglês.</p>}
    <div className="translation-columns">
      <article className="studio-inset">
        <h3>Português · {source.title}</h3>
        <pre className="studio-plain-preview">{source.body}</pre>
      </article>
      <article className="studio-inset">
        <h3>Inglês</h3>
        {translation ? <>
          <label className="studio-field">Título em inglês <input className="studio-control" lang="en" disabled={editingDisabled} value={translation.title} onChange={(event) => onEdit(translation, 'title', event.target.value)} /></label>
          <label className="studio-field">Markdown em inglês <textarea className="studio-control studio-control--code" lang="en" disabled={editingDisabled} rows={18} value={translation.body} onChange={(event) => onEdit(translation, 'body', event.target.value)} /></label>
          <p>Tradução gerada como rascunho. Revise e salve antes de publicar.</p>
        </> : <p>Gere um rascunho para começar a revisão.</p>}
      </article>
    </div>
  </>;
}
