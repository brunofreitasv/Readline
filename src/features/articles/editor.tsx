'use client';

import { useCallback, useEffect, useRef, useState, type FocusEvent, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { ReviewPanel } from '@/features/ai/review-panel';
import { useInterfaceLocale } from '@/features/interface-language/provider';
import { interfaceLanguageTag } from '@/features/interface-language/locale';
import { copy } from './editor-copy';
import { StudioStepNavigation, useStudioStep, type EditorStep } from './studio-steps';
import type { Revision, RevisionInput } from './types';
import { deleteDraftAction, renderMarkdownAction, saveWorkingArticleAction } from './actions';
import { publishGate } from '@/features/publishing/publish-gate';
import { ArticlePreview } from './article-preview';

type Props = {
  initial: RevisionInput; current: Revision | null; history: Revision[]; archivedEditions?: ReactNode; articleDiagnostics?: ReactNode;
  workingToken?: string | null; savedAt?: string | null; recoveredConflict?: boolean;
};
const AUTOSAVE_IDLE_MS = 3000;
const MAX_UNSAVED_MS = 15000;

function HistoryRevisionContent({ revision, archived }: { revision: Revision; archived: boolean }) {
  const labels = copy[useInterfaceLocale()];
  const [preview, setPreview] = useState('');
  const [previewFailed, setPreviewFailed] = useState(false);
  const [copyStatus, setCopyStatus] = useState<'clipboardCopied' | 'clipboardFailed' | ''>('');
  useEffect(() => {
    let active = true;
    void renderMarkdownAction(revision.body).then((html) => { if (active) setPreview(html); })
      .catch(() => { if (active) setPreviewFailed(true); });
    return () => { active = false; };
  }, [revision.body]);

  async function copyMarkdown() {
    try {
      await navigator.clipboard.writeText(revision.body);
      setCopyStatus('clipboardCopied');
    } catch {
      setCopyStatus('clipboardFailed');
    }
  }

  return <div className="studio-flow">
    <h3 lang={revision.locale}>{revision.title}</h3>
    <p>Slug: <code>{revision.slug}</code></p>
    {archived && <p className="studio-meta">{labels.archiveInfo}</p>}
    <div className="studio-actions">
      <button className="studio-button" type="button" onClick={() => void copyMarkdown()}>{labels.copyMarkdown}</button>
      <span role="status">{copyStatus && labels[copyStatus]}</span>
    </div>
    <label className="studio-field">{labels.revisionMarkdown}
      <textarea className="studio-control studio-control--code" readOnly value={revision.body} lang={revision.locale} rows={8} />
    </label>
    <h4>{labels.revisionPreview}</h4>
    {previewFailed
      ? <p>{labels.previewFailed}</p>
      : <article className="markdown studio-article-preview" lang={revision.locale} dangerouslySetInnerHTML={{ __html: preview }} />}
  </div>;
}

function HistoryRevisionDetails({ revision, archived }: { revision: Revision; archived: boolean }) {
  const labels = copy[useInterfaceLocale()];
  const [open, setOpen] = useState(false);
  return <details className="studio-history-details" onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary>{labels.viewRevision}</summary>
    {open && <HistoryRevisionContent revision={revision} archived={archived} />}
  </details>;
}

export function ArticleEditor({ initial, current, history: initialHistory, archivedEditions, articleDiagnostics, workingToken = null, savedAt: initialSavedAt = null, recoveredConflict = false }: Props) {
  const interfaceLocale = useInterfaceLocale();
  const labels = copy[interfaceLocale];
  const revisionTime = new Intl.DateTimeFormat(interfaceLanguageTag(interfaceLocale), {
    dateStyle: 'short', timeStyle: 'medium', timeZone: 'UTC',
  });
  function keepFocusedControlVisible(event: FocusEvent<HTMLElement>) {
    const target = event.target;
    if (!(target instanceof HTMLElement) || stickyHeaderRef.current?.contains(target)) return;
    requestAnimationFrame(() => {
      const stickyBottom = stickyHeaderRef.current?.getBoundingClientRect().bottom ?? 0;
      if (target.isConnected && document.activeElement === target && target.getBoundingClientRect().top < stickyBottom + 12) {
        target.scrollIntoView({ behavior: 'instant', block: 'start' });
      }
    });
  }
  const router = useRouter();
  const { step, navigate } = useStudioStep();
  const titleRef = useRef<HTMLHeadingElement>(null);
  const stickyHeaderRef = useRef<HTMLDivElement>(null);
  const [draft, setDraft] = useState(initial);
  const [tagText, setTagText] = useState(initial.tags.join(', '));
  const [head, setHead] = useState(current);
  const [publishedVersion, setPublishedVersion] = useState<string | null | undefined>(current ? undefined : null);
  const [localHistory, setHistory] = useState(initialHistory);
  const history = [...new Map([...initialHistory, ...localHistory].map((item) => [item.id, item])).values()]
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const refreshPublication = useCallback(() => router.refresh(), [router]);
  const updatePublishedVersion = useCallback((revisionId: string | null) => setPublishedVersion(revisionId), []);
  const [status, setStatus] = useState<keyof typeof labels>(recoveredConflict ? 'recoveredConflict' : workingToken ? 'draftSaved' : 'noChanges');
  const [busy, setBusy] = useState(false);
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false);
  const [applyingReview, setApplyingReview] = useState(false);
  const [draftToken, setDraftToken] = useState(workingToken);
  const [savedAt, setSavedAt] = useState(initialSavedAt);
  const [writingView, setWritingView] = useState<'text' | 'preview' | 'both'>('both');
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const selection = useRef<{ start: number; end: number; top: number } | null>(null);
  const [needsReconciliation, setNeedsReconciliation] = useState(recoveredConflict);
  const unsavedSince = useRef<number | null>(null);
  const newArticleId = useRef<string | null>(null);
  const saving = useRef(false);
  const conflicting = useRef(false);
  const dirty = useRef(false);
  const editVersion = useRef(0);
  const failedVersion = useRef<number | null>(null);
  const retryCheckpoint = useRef(false);
  const validCheckpoint = Boolean(draft.title.trim());
  const needsCheckpoint = hasUnsavedChanges || draftToken !== null;
  const save = useCallback(async (checkpoint: boolean) => {
    if (saving.current || busy || applyingReview || conflicting.current ||
      (!checkpoint && !dirty.current) || (checkpoint && !validCheckpoint)) return false;
    const version = editVersion.current;
    const articleId = draft.articleId || (newArticleId.current ??= crypto.randomUUID());
    retryCheckpoint.current = checkpoint;
    saving.current = true;
    setBusy(true); setStatus(checkpoint ? 'savingVersion' : 'saving');
    try {
      const result = await saveWorkingArticleAction({ ...draft, articleId }, head?.id ?? null, draftToken, checkpoint);
      if (!result.ok) {
        failedVersion.current = version;
        conflicting.current = result.code === 'CONFLICT';
        setStatus(conflicting.current ? 'saveConflict' : 'saveFailed');
        if (conflicting.current) router.refresh();
        return false;
      }
      setDraftToken(result.token);
      if (version === editVersion.current) setSavedAt(result.savedAt);
      if (result.revision) {
        const revision = result.revision;
        setHead(revision);
        setHistory((items) => [revision, ...items]);
      }
      if (checkpoint) setNeedsReconciliation(false);
      setDraft((value) => ({ ...value, articleId, slug: result.revision && version === editVersion.current ? result.revision.slug : value.slug }));
      dirty.current = version !== editVersion.current;
      unsavedSince.current = dirty.current ? Date.now() : null;
      setHasUnsavedChanges(dirty.current);
      failedVersion.current = null;
      setStatus(dirty.current ? 'unsaved' : result.token ? 'draftSaved' : 'versionSaved');
      if (!draft.articleId) {
        const url = new URL(window.location.href);
        url.pathname = `/studio/articles/${articleId}`;
        window.history.replaceState(window.history.state, '', url);
      }
      return !dirty.current;
    } catch {
      retryCheckpoint.current = checkpoint;
      failedVersion.current = version;
      setStatus('saveFailed');
      return false;
    } finally { saving.current = false; setBusy(false); }
  }, [applyingReview, busy, draft, head, draftToken, router, validCheckpoint]);

  useEffect(() => {
    if (!hasUnsavedChanges || busy || needsReconciliation || conflicting.current || failedVersion.current === editVersion.current) return;
    const since = (unsavedSince.current ??= Date.now());
    const delay = Math.min(AUTOSAVE_IDLE_MS, Math.max(0, MAX_UNSAVED_MS - (Date.now() - since)));
    const timer = window.setTimeout(() => void save(false), delay);
    return () => window.clearTimeout(timer);
  }, [busy, hasUnsavedChanges, needsReconciliation, save]);

  useEffect(() => {
    const flush = () => {
      if (document.visibilityState === 'hidden' && !needsReconciliation && failedVersion.current !== editVersion.current) void save(false);
    };
    document.addEventListener('visibilitychange', flush);
    return () => document.removeEventListener('visibilitychange', flush);
  }, [needsReconciliation, save]);

  useEffect(() => {
    // Next links stay inside the SPA, so beforeunload cannot protect them.
    const confirmLeave = (event: MouseEvent) => {
      if (!dirty.current || event.defaultPrevented || event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const link = (event.target instanceof Element ? event.target.closest('a[href]') : null) as HTMLAnchorElement | null;
      if (!link || link.target === '_blank' || link.hasAttribute('download') || link.pathname === location.pathname) return;
      if (!window.confirm(labels.confirmLeave)) { event.preventDefault(); event.stopPropagation(); }
    };
    document.addEventListener('click', confirmLeave, true);
    return () => document.removeEventListener('click', confirmLeave, true);
  }, [labels.confirmLeave]);
  useEffect(() => {
    titleRef.current?.focus({ preventScroll: true });
  }, [step]);
  useEffect(() => {
    const element = stickyHeaderRef.current;
    if (!element) return;
    const updateHeight = () => document.documentElement.style.setProperty('--studio-sticky-height', `${element.getBoundingClientRect().height}px`);
    updateHeight();
    const observer = new ResizeObserver(updateHeight);
    observer.observe(element);
    return () => { observer.disconnect(); document.documentElement.style.removeProperty('--studio-sticky-height'); };
  }, []);

  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => { if (dirty.current) { event.preventDefault(); event.returnValue = ''; } };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, []);

  function markDirty() {
    editVersion.current += 1;
    setHasUnsavedChanges(true);
    dirty.current = true; setStatus(conflicting.current ? 'saveConflict' : 'unsaved');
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
  function toggleWritingView(view: 'text' | 'preview') {
    const editor = bodyRef.current;
    if (editor && view === 'preview') selection.current = { start: editor.selectionStart, end: editor.selectionEnd, top: editor.scrollTop };
    setWritingView(view);
    if (view === 'text') requestAnimationFrame(() => {
      const target = bodyRef.current;
      if (target && selection.current) { target.scrollTop = selection.current.top; target.focus({ preventScroll: true }); target.setSelectionRange(selection.current.start, selection.current.end); }
    });
  }
  function isArchived(revision: Revision) {
    return revision.locale !== draft.locale || revision.sourceRevisionId !== null;
  }

  function restore(revision: Revision) {
    if (busy || applyingReview || isArchived(revision)) return;
    if (needsCheckpoint && !window.confirm(labels.confirmRestore)) return;
    markDirty();
    setTagText(revision.tags.join(', '));
    setDraft({ ...revision, sourceRevisionId: null });
    setStatus('restorePending');
  }

  function applyReviewedRevision(revision: Revision) {
    if (dirty.current || draftToken !== null) {
      setStatus('reviewAppliedDirty');
      return;
    }
    setHead(revision);
    setDraft((current) => ({ ...current, body: revision.body }));
    setHistory((items) => [revision, ...items]);
    setStatus('reviewApplied');
    navigate('review');
  }

  async function deleteDraft() {
    if (busy || applyingReview || dirty.current || !window.confirm(labels.confirmRemove)) return;
    setBusy(true);
    try {
      await deleteDraftAction(draft.articleId);
      router.replace('/studio');
    } catch {
      setStatus('removeFailed');
    } finally {
      setBusy(false);
    }
  }

  const stepLabels: Record<EditorStep, string> = { write: labels.stepWrite, review: labels.stepReview, publish: labels.stepPublish };
  const nextStep: Record<EditorStep, EditorStep> = { write: 'review', review: 'publish', publish: 'write' };
  const nextAction: Record<EditorStep, string> = { write: labels.goReview, review: labels.continuePublish, publish: labels.backToWriting };
  const gate = publishGate({ conflict: needsReconciliation || status === 'saveConflict', dirty: hasUnsavedChanges,
    active: busy || applyingReview, pending: draftToken !== null, live: false });
  const saveBeforeContinue = step !== 'write' && (gate === 'save' || gate === 'confirm');
  const savedTime = savedAt ? new Intl.DateTimeFormat(interfaceLanguageTag(interfaceLocale), {
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'America/Sao_Paulo',
  }).format(new Date(savedAt)) : null;
  const statusLabel = status === 'draftSaved' ? draft.title.trim()
      ? savedTime ? labels.draftSavedAt.replace('{time}', interfaceLocale === 'pt' ? savedTime.replace(':', 'h') : savedTime) : labels.draftSavedLegacy
      : savedTime ? labels.draftSavedUntitled.replace('{time}', interfaceLocale === 'pt' ? savedTime.replace(':', 'h') : savedTime) : labels.draftSavedUntitledLegacy
    : status === 'unsaved' && !draft.title.trim() ? labels.unsavedUntitled : labels[status];
  const comparisonRevision = status === 'saveConflict' || needsReconciliation ? current : head;
  const originalVersions = [...new Map([...(head ? [head] : []), ...history]
    .filter((revision) => revision.locale === draft.locale && revision.sourceRevisionId === null)
    .map((revision) => [revision.id, revision])).values()]
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const versionLabel = (id: string | null) => {
    if (!id) return labels.noPublicVersion;
    const index = originalVersions.findIndex((revision) => revision.id === id);
    return index < 0 ? id.slice(0, 8) : labels.revisionNumber.replace('{number}', String(index + 1));
  };
  return <main className="studio-main studio-flow" id="studio-content" tabIndex={-1} onFocusCapture={keepFocusedControlVisible}>
    <div className="studio-editor-sticky" ref={stickyHeaderRef}>
    <header className="studio-editor-header">
      <div><h1 ref={titleRef} tabIndex={-1}>{labels.heading}</h1>
        <p>{labels.editingVersion}: <span className="studio-editing-title" title={draft.title || labels.untitled} lang={draft.locale}>{draft.title || labels.untitled}</span> · {versionLabel(head?.id ?? null)}</p>
        <p>{labels.publicVersion}: {publishedVersion === undefined ? labels.loadingVersion : versionLabel(publishedVersion)}</p>
        <p className="studio-save-status" role="status">{statusLabel}</p>
      </div>
      <button className="studio-button studio-button--primary" type="button"
        disabled={busy || applyingReview || gate === 'conflict' || (saveBeforeContinue && !validCheckpoint)}
        onClick={() => saveBeforeContinue ? void save(true) : navigate(nextStep[step])}>
        {saveBeforeContinue ? labels.saveVersionContinue : nextAction[step]}
      </button>
    </header>
    <StudioStepNavigation step={step} onChange={navigate} labels={stepLabels} />
    </div>
    <>
    <section hidden={step !== 'write'}>
    <div className="studio-write-layout">
    <div className={`studio-panel studio-write-fields ${writingView === 'preview' ? 'studio-writing-hidden-mobile' : ''}`}>
      <div className="studio-editor-fields">
        <label className="studio-field studio-field--wide">{labels.title}
          <input className="studio-control" disabled={applyingReview} value={draft.title} lang={draft.locale} maxLength={1000} onChange={(e) => change('title', e.target.value)} />
        </label>
        {!draft.articleId && <label className="studio-field">{labels.originalLanguage}
            <select className="studio-control" disabled={busy} value={draft.locale}
              onChange={(event) => {
                if (dirty.current) markDirty();
                setDraft((old) => ({ ...old, locale: event.target.value === 'en' ? 'en' : 'pt' }));
              }}>
              <option value="pt">{labels.portuguese}</option>
              <option value="en">{labels.english}</option>
            </select>
          </label>}
        <label className="studio-field studio-field--wide">Markdown
          <textarea ref={bodyRef} className="studio-control studio-control--code" disabled={applyingReview} value={draft.body} lang={draft.locale} maxLength={100000} rows={18} onChange={(e) => change('body', e.target.value)} />
        </label>
        <details className="studio-field studio-field--wide"><summary>{labels.details}</summary>
          <div className="studio-editor-fields studio-details-fields"><label className="studio-field">Slug
            <input className="studio-control" disabled={applyingReview} value={draft.slug} maxLength={200} onChange={(e) => change('slug', e.target.value)} />
          </label><label className="studio-field">Tags
            <input className="studio-control" disabled={applyingReview} value={tagText} onChange={(e) => changeTags(e.target.value)} />
          </label></div>
        </details>
      </div>
      <div className="studio-actions studio-panel-divider">
        <button className={needsCheckpoint ? "studio-button studio-button--primary" : "studio-button"} type="button" disabled={applyingReview || busy || !needsCheckpoint || !validCheckpoint || status === 'saveConflict'}
          onClick={() => void save(true)}>{status === 'savingVersion' ? labels.savingVersion : labels.save}</button>
        {needsCheckpoint && !validCheckpoint && <p className="studio-feedback" role="status">{labels.noTitle}</p>}
        {status === 'saveFailed' && <button className="studio-button" type="button" disabled={busy || applyingReview}
          onClick={() => void save(retryCheckpoint.current)}>{labels.retrySave}</button>}
        {draft.articleId && <details className="studio-secondary-menu"><summary>{labels.moreActions}</summary><button className="studio-button studio-button--danger" type="button" disabled={applyingReview || busy || hasUnsavedChanges} onClick={() => void deleteDraft()}>{labels.remove}</button></details>}
      </div>
    </div>
    <section className={`studio-panel studio-writing-preview ${writingView === 'text' ? 'studio-writing-hidden-mobile studio-preview-hidden-desktop' : ''} ${writingView === 'preview' ? 'studio-writing-visible-mobile' : ''}`} aria-labelledby="article-preview-title">
      <h2 id="article-preview-title">{labels.preview}</h2>
      <ArticlePreview body={draft.body} source={labels.editingVersion} locale={draft.locale} />
    </section>
    <div className="studio-writing-toggle" aria-label={labels.writingView}>
      <button className="studio-button" type="button" aria-pressed={writingView === 'text'} onClick={() => toggleWritingView('text')}>{labels.textView}</button>
      <button className="studio-button" type="button" aria-pressed={writingView === 'preview'} onClick={() => toggleWritingView('preview')}>{labels.preview}</button>
    </div>
    </div>
    </section>
    {needsCheckpoint && <p className="studio-feedback">{labels.reviewCheckpointHint}</p>}
    {(needsReconciliation || status === 'saveConflict') && <details className="studio-panel">
      <summary>{labels.compareVersions}</summary>
      <div className="studio-flow"><h2>{labels.localVersion}</h2><pre className="studio-plain-preview" lang={draft.locale}>{draft.body}</pre>
        <h2>{labels.currentVersion}</h2>{comparisonRevision ? <pre className="studio-plain-preview" lang={comparisonRevision.locale}>{comparisonRevision.body}</pre> : <p>{labels.saved}</p>}</div>
    </details>}
    {head && <ReviewPanel key={head.id} revision={head} editorBusy={applyingReview || busy || needsCheckpoint}
      revisionNumber={id => {
        const revisions = history.filter(item => !isArchived(item));
        const index = revisions.findIndex(item => item.id === id);
        return index < 0 ? null : revisions.length - index;
      }}
      onRevision={applyReviewedRevision} onApplyingChange={setApplyingReview}
      onPublicationChange={refreshPublication} step={step} dirty={needsCheckpoint}
      conflict={needsReconciliation || status === 'saveConflict'} onPublicationVersion={updatePublishedVersion} />}
    </>
    {archivedEditions}
    {history.length > 0 && <details className="studio-panel studio-history-details">
      <summary>{labels.history}</summary>
      <ol className="studio-history">{history.map((revision) => <li key={revision.id}>
        <span><span lang={revision.locale}>{revision.title}</span> · {revision.locale.toUpperCase()} · <time className="studio-meta" dateTime={revision.createdAt}>{revisionTime.format(new Date(revision.createdAt))} UTC</time></span>
        {!isArchived(revision) && <button className="studio-button" type="button" disabled={applyingReview || busy || revision.id === head?.id} onClick={() => restore(revision)}>{labels.restore}</button>}
        <HistoryRevisionDetails revision={revision} archived={isArchived(revision)} />
      </li>)}</ol>
    </details>}
    {articleDiagnostics}
  </main>;
}
