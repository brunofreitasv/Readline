'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ReviewPanel } from '@/features/ai/review-panel';
import { TranslationWorkflow } from '@/features/translations/workflow';
import type { Revision, RevisionInput } from './types';
import { deleteDraftAction, loadLocaleAction, renderMarkdownAction, saveRevisionAction } from './actions';

type Props = { initial: RevisionInput; current: Revision | null; history: Revision[] };

const revisionTime = new Intl.DateTimeFormat('pt-BR', {
  dateStyle: 'short', timeStyle: 'medium', timeZone: 'UTC',
});

export function ArticleEditor({ initial, current, history: initialHistory }: Props) {
  const router = useRouter();
  const [draft, setDraft] = useState(initial);
  const [tagText, setTagText] = useState(initial.tags.join(', '));
  const [head, setHead] = useState(current);
  const [history, setHistory] = useState(initialHistory);
  const [status, setStatus] = useState('Salvo');
  const [preview, setPreview] = useState('');
  const [busy, setBusy] = useState(false);
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false);
  const [translationUnsaved, setTranslationUnsaved] = useState(false);
  const [switchingLocale, setSwitchingLocale] = useState(false);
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
      setDraft((value) => ({ ...value, articleId: revision.articleId, slug: version === editVersion.current ? revision.slug : value.slug }));
      setHistory((items) => [revision, ...items]);
      dirty.current = version !== editVersion.current;
      setHasUnsavedChanges(dirty.current);
      failedVersion.current = null;
      setStatus(dirty.current ? 'Alterações pendentes' : 'Salvo');
      if (!draft.articleId) window.history.replaceState(null, '', `/studio/articles/${revision.articleId}`);
    } catch (error) {
      failedVersion.current = version;
      setStatus(error instanceof Error && error.message.includes('CONFLICT') ? 'Conflito: seu texto continua aqui. Copie para recuperar antes de atualizar.' : 'Não foi possível salvar. Seu texto continua aqui.');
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
    const warn = (event: BeforeUnloadEvent) => { if (dirty.current || translationUnsaved) { event.preventDefault(); event.returnValue = ''; } };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [translationUnsaved]);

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
  function restore(revision: Revision) {
    editVersion.current += 1;
    setHasUnsavedChanges(true);
    dirty.current = true;
    setTagText(revision.tags.join(', '));
    setDraft({ articleId: revision.articleId, locale: revision.locale, title: revision.title, slug: revision.slug,
      body: revision.body, tags: revision.tags, sourcePtRevisionId: revision.sourcePtRevisionId });
    setStatus('Restauração pendente');
  }

  async function changeLocale(locale: 'pt' | 'en') {
    if (busy || switchingLocale || translationUnsaved || applyingReview || dirty.current) return;
    const version = editVersion.current;
    setSwitchingLocale(true);
    try {
      const loaded = await loadLocaleAction(draft.articleId, locale);
      if (editVersion.current !== version) return;
      const revision = loaded.current;
      setHead(revision);
      setHistory(loaded.history);
      setTagText(revision?.tags.join(', ') ?? '');
      setDraft(revision ?? { articleId: draft.articleId, locale, title: '', slug: '', body: '', tags: [], sourcePtRevisionId: null });
      setStatus('Salvo');
    } catch {
      setStatus('Não foi possível trocar de idioma.');
    } finally {
      setSwitchingLocale(false);
    }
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
    if (busy || dirty.current || !window.confirm('Remover este artigo do estúdio?')) return;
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

  const originalLocked = translationUnsaved || switchingLocale || applyingReview;
  return <main className="studio-main studio-flow" id="studio-content" tabIndex={-1}>
    <h1>Editor de artigo</h1>
    <div className="studio-panel">
      <div className="studio-editor-fields">
        <label className="studio-field studio-field--wide">Título
          <input className="studio-control" disabled={originalLocked} value={draft.title} lang={draft.locale} maxLength={1000} onChange={(e) => change('title', e.target.value)} />
        </label>
        <label className="studio-field">Slug
          <input className="studio-control" disabled={originalLocked} value={draft.slug} maxLength={200} onChange={(e) => change('slug', e.target.value)} />
        </label>
        <label className="studio-field">Idioma
          <select className="studio-control" disabled={originalLocked || busy || hasUnsavedChanges || !draft.articleId} value={draft.locale} onChange={(e) => void changeLocale(e.target.value as 'pt' | 'en')}>
            <option value="pt">Português</option>
            <option value="en">Inglês</option>
          </select>
        </label>
        <label className="studio-field studio-field--wide">Tags
          <input className="studio-control" disabled={originalLocked} value={tagText} onChange={(e) => changeTags(e.target.value)} />
        </label>
        <label className="studio-field studio-field--wide">Markdown
          <textarea className="studio-control studio-control--code" disabled={originalLocked} value={draft.body} lang={draft.locale} maxLength={100000} rows={18} onChange={(e) => change('body', e.target.value)} />
        </label>
      </div>
      {translationUnsaved && <p className="studio-feedback" role="status">Salve ou descarte as alterações em inglês para voltar ao texto em português.</p>}
      <div className="studio-actions studio-panel-divider">
        <p className="studio-save-status" role="status">{status}</p>
        <button className="studio-button studio-button--primary" type="button" disabled={busy || !hasUnsavedChanges} onClick={() => void save()}>Salvar</button>
        {draft.articleId && <button className="studio-button studio-button--danger" type="button" disabled={originalLocked || busy || hasUnsavedChanges} onClick={() => void deleteDraft()}>Remover artigo</button>}
      </div>
    </div>
    <section className="studio-panel" aria-labelledby="article-preview-title">
      <h2 id="article-preview-title">Prévia</h2>
      <article className="markdown studio-article-preview" lang={draft.locale} dangerouslySetInnerHTML={{ __html: preview }} />
    </section>
    <section className="studio-panel" aria-labelledby="article-history-title">
      <h2 id="article-history-title">Histórico</h2>
      <ol className="studio-history">{history.map((revision) => <li key={revision.id}>
        <span><span lang={revision.locale}>{revision.title}</span> · <time className="studio-meta" dateTime={revision.createdAt}>{revisionTime.format(new Date(revision.createdAt))} UTC</time></span>
        <button className="studio-button" type="button" disabled={originalLocked} onClick={() => restore(revision)}>Restaurar</button>
      </li>)}</ol>
    </section>
    {head && <ReviewPanel key={`review-${head.id}`} revision={head} editorBusy={originalLocked || busy || hasUnsavedChanges}
      onRevision={applyReviewedRevision} onApplyingChange={setApplyingReview} />}
    {head?.locale === 'pt' && <TranslationWorkflow key={`translation-${head.id}`} source={head}
      editorBusy={switchingLocale || applyingReview || busy || hasUnsavedChanges} onDirtyChange={setTranslationUnsaved} />}
  </main>;
}
