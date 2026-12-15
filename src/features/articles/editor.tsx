'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ReviewPanel } from '@/features/ai/review-panel';
import { isTranslationCurrent } from '@/features/translations/integrity';
import { TranslationWorkflow } from '@/features/translations/workflow';
import type { Revision, RevisionInput } from './types';
import { deleteDraftAction, loadLocaleAction, promoteSourceAction, renderMarkdownAction, saveRevisionAction } from './actions';

type Props = { initial: RevisionInput; current: Revision | null; history: Revision[] };

const revisionTime = new Intl.DateTimeFormat('pt-BR', {
  dateStyle: 'short', timeStyle: 'medium', timeZone: 'UTC',
});

function HistoryRevisionContent({ revision, stale }: { revision: Revision; stale: boolean }) {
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
    {stale && <p className="studio-meta">Esta tradução é de outra revisão do original. Você pode copiar o texto, mas não restaurá-la como a versão atual.</p>}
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

function HistoryRevisionDetails({ revision, stale }: { revision: Revision; stale: boolean }) {
  const [open, setOpen] = useState(false);
  return <details className="studio-history-details" onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary>Ver revisão</summary>
    {open && <HistoryRevisionContent revision={revision} stale={stale} />}
  </details>;
}

export function ArticleEditor({ initial, current, history: initialHistory }: Props) {
  const router = useRouter();
  const [draft, setDraft] = useState(initial);
  const [tagText, setTagText] = useState(initial.tags.join(', '));
  const [head, setHead] = useState(current);
  const [original, setOriginal] = useState(current);
  const sourceLocale = original?.locale ?? draft.locale;
  const editingTarget = draft.locale !== sourceLocale;
  const targetReadOnly = editingTarget && Boolean(head && (!original || !isTranslationCurrent(head, original)));
  const [history, setHistory] = useState(initialHistory);
  const [status, setStatus] = useState('Salvo');
  const [preview, setPreview] = useState('');
  const [busy, setBusy] = useState(false);
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false);
  const [translationUnsaved, setTranslationUnsaved] = useState(false);
  const [editingTargetSlug, setEditingTargetSlug] = useState(false);
  const targetSlugOverride = useRef<string | undefined>(undefined);
  const [switchingLocale, setSwitchingLocale] = useState(false);
  const [approvalVersion, setApprovalVersion] = useState(0);
  const [publicationVersion, setPublicationVersion] = useState(0);
  const [applyingReview, setApplyingReview] = useState(false);
  const dirty = useRef(false);
  const editVersion = useRef(0);
  const failedVersion = useRef<number | null>(null);
  const save = useCallback(async () => {
    if (!dirty.current || busy) return;
    const version = editVersion.current;
    setBusy(true); setStatus('Salvando…');
    try {
      const revision = await saveRevisionAction(draft, head?.id ?? null, targetSlugOverride.current);
      targetSlugOverride.current = undefined;
      setEditingTargetSlug(false);
      setHead(revision);
      if (revision.locale === sourceLocale) setOriginal(revision);
      setDraft((value) => ({ ...value, articleId: revision.articleId, slug: draft.sourceRevisionId || version === editVersion.current ? revision.slug : value.slug,
        tags: version === editVersion.current ? revision.tags : value.tags }));
      if (draft.sourceRevisionId) setTagText(revision.tags.join(', '));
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
        : message.includes('INVALID_TRANSLATION_SOURCE') ? 'A revisão original mudou. Seu texto continua aqui.'
        : 'Não foi possível salvar. Seu texto continua aqui.');
    } finally { setBusy(false); }
  }, [busy, draft, head, sourceLocale]);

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
    if (key === 'slug' && editingTarget) {
      if (!editingTargetSlug || busy || targetReadOnly) return;
      targetSlugOverride.current = value === (head?.slug ?? original?.slug) ? undefined : value;
    }
    markDirty();
    setDraft((old) => ({ ...old, [key]: value }));
  }
  function changeTags(value: string) {
    markDirty();
    setTagText(value);
    setDraft((old) => ({ ...old, tags: value.split(',').map((tag) => tag.trim()).filter(Boolean) }));
  }
  function canRestore(revision: Revision) {
    return revision.locale === sourceLocale || Boolean(original && isTranslationCurrent(revision, original));
  }
  function restore(revision: Revision) {
    if (busy || !canRestore(revision)) return;
    targetSlugOverride.current = undefined;
    setEditingTargetSlug(false);
    editVersion.current += 1;
    setHasUnsavedChanges(true);
    dirty.current = true;
    setTagText(revision.tags.join(', '));
    setDraft({ articleId: revision.articleId, locale: revision.locale, title: revision.title, slug: editingTarget ? (head?.slug ?? original?.slug ?? '') : revision.slug,
      body: revision.body, tags: revision.tags, sourceRevisionId: revision.locale === sourceLocale ? null : revision.sourceRevisionId });
    setStatus('Restauração pendente');
  }

  async function changeLocale(locale: 'pt' | 'en') {
    if (!draft.articleId && !dirty.current && !busy) {
      setDraft((old) => ({ ...old, locale }));
      return;
    }
    if (busy || switchingLocale || translationUnsaved || applyingReview || dirty.current) return;
    const version = editVersion.current;
    setSwitchingLocale(true);
    try {
      const loaded = await loadLocaleAction(draft.articleId, locale);
      if (editVersion.current !== version || !loaded.draft) return;
      const revision = loaded.current;
      targetSlugOverride.current = undefined;
      setEditingTargetSlug(false);
      setHead(revision);
      setHistory(loaded.history);
      setOriginal(loaded.original);
      setTagText(loaded.draft.tags.join(', '));
      setDraft(loaded.draft);
      setStatus('Salvo');
    } catch {
      setStatus('Não foi possível trocar de idioma.');
    } finally {
      setSwitchingLocale(false);
    }
  }

  async function promote() {
    if (!head || !original || original.locale === head.locale || busy || originalLocked || dirty.current) return;
    if (!window.confirm('Usar esta versão como novo original? Nenhuma publicação será alterada agora.')) return;
    setSwitchingLocale(true);
    try {
      const promoted = await promoteSourceAction(head.articleId, head.locale, original.id, head.id);
      targetSlugOverride.current = undefined;
      setEditingTargetSlug(false);
      setOriginal(promoted);
      setHead(promoted);
      setDraft(promoted);
      setTagText(promoted.tags.join(', '));
      setHistory((items) => [promoted, ...items]);
      setStatus('Idioma original atualizado.');
    } catch {
      setStatus('Não foi possível trocar o idioma original. Atualize a página e confira as versões.');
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
    if (revision.locale === sourceLocale) setOriginal(revision);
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
          <input className="studio-control" disabled={originalLocked || targetReadOnly} value={draft.title} lang={draft.locale} maxLength={1000} onChange={(e) => change('title', e.target.value)} />
        </label>
        <label className="studio-field">Slug
          <input className="studio-control" disabled={originalLocked || (editingTarget && (!editingTargetSlug || targetReadOnly || busy))}
            value={draft.slug} maxLength={200} onChange={(e) => change('slug', e.target.value)} />
        </label>
        {editingTarget && !targetReadOnly && (editingTargetSlug
          ? <p className="studio-meta">O novo endereço só entra em vigor se você aprovar e publicar esta versão.</p>
          : <button className="studio-button" type="button" disabled={originalLocked || busy}
            onClick={() => setEditingTargetSlug(true)}>Alterar endereço da tradução</button>)}
        <label className="studio-field">{draft.articleId ? 'Idioma' : 'Idioma original'}
          <select className="studio-control" disabled={originalLocked || busy || hasUnsavedChanges} value={draft.locale} onChange={(e) => void changeLocale(e.target.value as 'pt' | 'en')}>
            <option value="pt">Português</option>
            <option value="en">Inglês</option>
          </select>
        </label>
        <label className="studio-field studio-field--wide">Tags
          <input className="studio-control" disabled={originalLocked || editingTarget} value={tagText} onChange={(e) => changeTags(e.target.value)} />
        </label>
        <label className="studio-field studio-field--wide">Markdown
          <textarea className="studio-control studio-control--code" disabled={originalLocked || targetReadOnly} value={draft.body} lang={draft.locale} maxLength={100000} rows={18} onChange={(e) => change('body', e.target.value)} />
        </label>
      </div>
      {targetReadOnly && <p className="studio-feedback" role="status">Esta tradução está desatualizada. Abra a revisão original para preparar uma nova versão.</p>}
      {translationUnsaved && <p className="studio-feedback" role="status">{sourceLocale === 'pt'
        ? 'Salve ou descarte as alterações em inglês para voltar ao texto em português.'
        : 'Salve ou descarte as alterações em português para voltar ao texto em inglês.'}</p>}
      <div className="studio-actions studio-panel-divider">
        <p className="studio-save-status" role="status">{status}</p>
        <button className="studio-button studio-button--primary" type="button" disabled={busy || !hasUnsavedChanges} onClick={() => void save()}>Salvar</button>
        {head && original && head.locale !== original.locale && <button className="studio-button" type="button"
          disabled={originalLocked || busy || hasUnsavedChanges} onClick={() => void promote()}>Usar este idioma como original</button>}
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
        <button className="studio-button" type="button" disabled={originalLocked || busy || !canRestore(revision)} onClick={() => restore(revision)}>Restaurar</button>
        {editingTarget && <HistoryRevisionDetails revision={revision} stale={!canRestore(revision)} />}
      </li>)}</ol>
    </section>
    {head && <ReviewPanel key={`review-${head.id}-${approvalVersion}`} revision={head} editorBusy={originalLocked || busy || hasUnsavedChanges} revisionReadOnly={targetReadOnly}
      onRevision={applyReviewedRevision} onApplyingChange={setApplyingReview}
      onPublicationChange={() => setPublicationVersion((version) => version + 1)} />}
    {head?.locale === sourceLocale && <TranslationWorkflow key={`translation-${head.id}`} source={head}
      publicationVersion={publicationVersion} editorBusy={switchingLocale || applyingReview || busy || hasUnsavedChanges} onDirtyChange={setTranslationUnsaved} onPairConfirmed={() => setApprovalVersion((version) => version + 1)} />}
  </main>;
}
