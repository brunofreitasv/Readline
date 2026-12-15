'use client';

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { PublishedEditionPanel } from '@/features/translations/published-edition-panel';
import type { PublishedTranslationState } from '@/features/translations/service';
import { ReviewPanel } from '@/features/ai/review-panel';
import type { Revision, RevisionInput } from './types';
import { deleteDraftAction, renderMarkdownAction, saveRevisionAction } from './actions';

type Props = { initial: RevisionInput; current: Revision | null; history: Revision[]; edition?: PublishedTranslationState | null; archivedEditions?: ReactNode };

const revisionTime = new Intl.DateTimeFormat('pt-BR', {
  dateStyle: 'short', timeStyle: 'medium', timeZone: 'UTC',
});

function HistoryRevisionContent({ revision, archived }: { revision: Revision; archived: boolean }) {
  const [preview, setPreview] = useState('');
  const [previewFailed, setPreviewFailed] = useState(false);
  const [copyStatus, setCopyStatus] = useState('');
  useEffect(() => {
    let active = true;
    void renderMarkdownAction(revision.body).then((html) => { if (active) setPreview(html); })
      .catch(() => { if (active) setPreviewFailed(true); });
    return () => { active = false; };
  }, [revision.body]);

  async function copyMarkdown() {
    try {
      await navigator.clipboard.writeText(revision.body);
      setCopyStatus('Markdown copiado.');
    } catch {
      setCopyStatus('Selecione e copie o Markdown abaixo.');
    }
  }

  return <div className="studio-flow">
    <h3 lang={revision.locale}>{revision.title}</h3>
    <p>Slug: <code>{revision.slug}</code></p>
    {archived && <p className="studio-meta">Esta edição está no arquivo. Você pode copiar o texto, mas não editá-la nem restaurá-la como original.</p>}
    <div className="studio-actions">
      <button className="studio-button" type="button" onClick={() => void copyMarkdown()}>Copiar Markdown</button>
      <span role="status">{copyStatus}</span>
    </div>
    <label className="studio-field">Markdown desta revisão
      <textarea className="studio-control studio-control--code" readOnly value={revision.body} lang={revision.locale} rows={8} />
    </label>
    <h4>Prévia da revisão</h4>
    {previewFailed
      ? <p>Não foi possível mostrar a prévia. O Markdown continua disponível para copiar.</p>
      : <article className="markdown studio-article-preview" lang={revision.locale} dangerouslySetInnerHTML={{ __html: preview }} />}
  </div>;
}

function HistoryRevisionDetails({ revision, archived }: { revision: Revision; archived: boolean }) {
  const [open, setOpen] = useState(false);
  return <details className="studio-history-details" onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary>Ver revisão</summary>
    {open && <HistoryRevisionContent revision={revision} archived={archived} />}
  </details>;
}

export function ArticleEditor({ initial, current, history: initialHistory, edition, archivedEditions }: Props) {
  const router = useRouter();
  const [draft, setDraft] = useState(initial);
  const [tagText, setTagText] = useState(initial.tags.join(', '));
  const [head, setHead] = useState(current);
  const [localHistory, setHistory] = useState(initialHistory);
  const history = [...new Map([...initialHistory, ...localHistory].map((item) => [item.id, item])).values()]
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const refreshPublication = useCallback(() => router.refresh(), [router]);
  const [status, setStatus] = useState('Salvo');
  const [preview, setPreview] = useState('');
  const [busy, setBusy] = useState(false);
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false);
  const [applyingReview, setApplyingReview] = useState(false);
  const dirty = useRef(false);
  const editVersion = useRef(0);
  const failedVersion = useRef<number | null>(null);
  const save = useCallback(async () => {
    if (!dirty.current || busy) return;
    const version = editVersion.current;
    setBusy(true); setStatus('Salvando…');
    try {
      const revision = await saveRevisionAction(draft, head?.id ?? null);
      setHead(revision);
      setDraft((value) => ({ ...value, articleId: revision.articleId, slug: version === editVersion.current ? revision.slug : value.slug,
        tags: version === editVersion.current ? revision.tags : value.tags }));
      setHistory((items) => [revision, ...items]);
      dirty.current = version !== editVersion.current;
      setHasUnsavedChanges(dirty.current);
      failedVersion.current = null;
      setStatus(dirty.current ? 'Alterações pendentes' : 'Salvo');
      if (!draft.articleId) window.history.replaceState(null, '', `/studio/articles/${revision.articleId}`);
    } catch (error) {
      failedVersion.current = version;
      const message = error instanceof Error ? error.message : '';
      setStatus(message.includes('CONFLICT') ? 'Conflito: seu texto continua aqui. Copie para recuperar antes de atualizar.'
        : 'Não foi possível salvar. Seu texto continua aqui.');
    } finally { setBusy(false); }
  }, [busy, draft, head]);

  useEffect(() => {
    if (!dirty.current || failedVersion.current === editVersion.current) return;
    const timer = window.setTimeout(() => void save(), 1000);
    return () => window.clearTimeout(timer);
  }, [draft, save]);
  useEffect(() => {
    let current = true;
    void renderMarkdownAction(draft.body).then((html) => { if (current) setPreview(html); })
      .catch(() => { if (current) setPreview(''); });
    return () => { current = false; };
  }, [draft.body]);
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => { if (dirty.current) { event.preventDefault(); event.returnValue = ''; } };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, []);

  function markDirty() {
    editVersion.current += 1;
    setHasUnsavedChanges(true);
    dirty.current = true; setStatus('Alterações pendentes');
  }
  function change(key: 'title' | 'slug' | 'body', value: string) {
    markDirty();
    setDraft((old) => ({ ...old, [key]: value }));
  }
  function changeTags(value: string) {
    markDirty();
    setTagText(value);
    setDraft((old) => ({ ...old, tags: value.split(',').map((tag) => tag.trim()).filter(Boolean) }));
  }
  function isArchived(revision: Revision) {
    return revision.locale !== draft.locale || revision.sourceRevisionId !== null;
  }

  function restore(revision: Revision) {
    if (busy || applyingReview || isArchived(revision)) return;
    if (dirty.current && !window.confirm('Substituir o texto não salvo por esta revisão?')) return;
    markDirty();
    setTagText(revision.tags.join(', '));
    setDraft({ ...revision, sourceRevisionId: null });
    setStatus('Restauração pendente');
  }

  function applyReviewedRevision(revision: Revision) {
    if (dirty.current) {
      setStatus('A sugestão criou uma revisão. Seu texto local continua aqui. Copie-o antes de atualizar a página.');
      return;
    }
    setHead(revision);
    setDraft((current) => ({ ...current, body: revision.body }));
    setHistory((items) => [revision, ...items]);
    setStatus('Sugestão salva em uma nova revisão');
  }

  async function deleteDraft() {
    if (busy || applyingReview || dirty.current || !window.confirm('Remover este artigo do estúdio?')) return;
    setBusy(true);
    try {
      await deleteDraftAction(draft.articleId);
      router.replace('/studio');
    } catch {
      setStatus('Não foi possível remover. Retire do blog as versões publicadas e tente novamente.');
    } finally {
      setBusy(false);
    }
  }

  return <main className="studio-main studio-flow" id="studio-content" tabIndex={-1}>
    <h1>Editor de artigo</h1>
    <div className="studio-panel">
      <div className="studio-editor-fields">
        <label className="studio-field studio-field--wide">Título
          <input className="studio-control" disabled={applyingReview} value={draft.title} lang={draft.locale} maxLength={1000} onChange={(e) => change('title', e.target.value)} />
        </label>
        <label className="studio-field">Slug
          <input className="studio-control" disabled={applyingReview} value={draft.slug} maxLength={200} onChange={(e) => change('slug', e.target.value)} />
        </label>
        {draft.articleId ? <p className="studio-meta">Idioma original: {draft.locale === 'pt' ? 'Português' : 'Inglês'}</p>
          : <label className="studio-field">Idioma original
            <select className="studio-control" disabled={busy} value={draft.locale}
              onChange={(event) => setDraft((old) => ({ ...old, locale: event.target.value === 'en' ? 'en' : 'pt' }))}>
              <option value="pt">Português</option>
              <option value="en">Inglês</option>
            </select>
          </label>}
        <label className="studio-field studio-field--wide">Tags
          <input className="studio-control" disabled={applyingReview} value={tagText} onChange={(e) => changeTags(e.target.value)} />
        </label>
        <label className="studio-field studio-field--wide">Markdown
          <textarea className="studio-control studio-control--code" disabled={applyingReview} value={draft.body} lang={draft.locale} maxLength={100000} rows={18} onChange={(e) => change('body', e.target.value)} />
        </label>
      </div>
      <div className="studio-actions studio-panel-divider">
        <p className="studio-save-status" role="status">{status}</p>
        <button className={hasUnsavedChanges ? "studio-button studio-button--primary" : "studio-button"} type="button" disabled={applyingReview || busy || !hasUnsavedChanges} onClick={() => void save()}>Salvar</button>
        {draft.articleId && <button className="studio-button studio-button--danger" type="button" disabled={applyingReview || busy || hasUnsavedChanges} onClick={() => void deleteDraft()}>Remover artigo</button>}
      </div>
    </div>
    <section className="studio-panel" aria-labelledby="article-preview-title">
      <h2 id="article-preview-title">Prévia</h2>
      <article className="markdown studio-article-preview" lang={draft.locale} dangerouslySetInnerHTML={{ __html: preview }} />
    </section>
    {head && <ReviewPanel key={`${head.id}:${edition?.sourceConflict ?? false}`} revision={head} editorBusy={applyingReview || busy || hasUnsavedChanges}
      onRevision={applyReviewedRevision} onApplyingChange={setApplyingReview}
      onPublicationChange={refreshPublication} />}
    {edition && draft.articleId && <PublishedEditionPanel
      key={JSON.stringify(edition)} articleId={draft.articleId} state={edition} onChange={refreshPublication} />}
    {archivedEditions}
    {history.length > 0 && <details className="studio-panel studio-history-details">
      <summary>Histórico de revisões</summary>
      <ol className="studio-history">{history.map((revision) => <li key={revision.id}>
        <span><span lang={revision.locale}>{revision.title}</span> · {revision.locale.toUpperCase()} · <time className="studio-meta" dateTime={revision.createdAt}>{revisionTime.format(new Date(revision.createdAt))} UTC</time></span>
        {!isArchived(revision) && <button className="studio-button" type="button" disabled={applyingReview || busy || revision.id === head?.id} onClick={() => restore(revision)}>Restaurar</button>}
        <HistoryRevisionDetails revision={revision} archived={isArchived(revision)} />
      </li>)}</ol>
    </details>}
  </main>;
}
