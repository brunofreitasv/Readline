'use client';

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type FocusEvent, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { saveEditorialDraftAction } from '@/features/ai/editorial-draft-actions';
import { requestScopedReviewAction } from '@/features/ai/review-actions';
import { renderEditorialDraft } from '@/features/ai/editorial-draft';
import { ReviewPanel } from '@/features/ai/review-panel';
import { RevisionReviewHistory } from '@/features/ai/revision-review-history';
import { useInterfaceLocale } from '@/features/interface-language/provider';
import { interfaceLanguageTag } from '@/features/interface-language/locale';
import { copy } from './editor-copy';
import { StudioStepNavigation, useStudioStep, type EditorStep } from './studio-steps';
import type { ArticleDraftSnapshot, Revision } from './types';
import { changeArticleLifecycle, loadArticleDraftAction, renderMarkdownAction, saveWorkingArticleAction } from './actions';
import { publishGate } from '@/features/publishing/publish-gate';
import { ArticlePreview } from './article-preview';
import { ArticleDiagnostics } from '@/features/observability/diagnostic-timeline';

type Props = Pick<ArticleDraftSnapshot, 'initial' | 'current'> & Partial<Omit<ArticleDraftSnapshot, 'initial' | 'current'>> & {
  history: Revision[]; archivedEditions?: ReactNode;
};
const AUTOSAVE_IDLE_MS = 1200;
const MAX_UNSAVED_MS = 15000;
const readEditClock = () => Date.now();
const subscribeToHydration = () => () => {};
const clientReady = () => true;
const serverNotReady = () => false;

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
    <RevisionReviewHistory revisionId={revision.id} locale={revision.locale} />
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

export function ArticleEditor({ initial, current, history: initialHistory, archivedEditions, workingToken = null, savedAt: initialSavedAt = null, recoveredConflict = false, editorialReview: initialEditorialReview = null }: Props) {
  const interfaceLocale = useInterfaceLocale();
  // Keep server-rendered fields read-only until React can preserve edits.
  const hydrated = useSyncExternalStore(subscribeToHydration, clientReady, serverNotReady);
  const labels = copy[interfaceLocale];
  const revisionTime = useMemo(() => new Intl.DateTimeFormat(interfaceLanguageTag(interfaceLocale), {
    dateStyle: 'short', timeStyle: 'medium', timeZone: 'UTC',
  }), [interfaceLocale]);
  const pointerFocus = useRef(false);
  function keepFocusedControlVisible(event: FocusEvent<HTMLElement>) {
    // A clickable control is already reachable. Only reveal focus reached without a pointer.
    if (pointerFocus.current) return;
    const target = event.target;
    if (!(target instanceof HTMLElement) || target.id === step + '-heading' || target.closest('dialog')
      || stickyHeaderRef.current?.contains(target)) return;
    requestAnimationFrame(() => {
      const stickyBottom = stickyHeaderRef.current?.getBoundingClientRect().bottom ?? 0;
      if (!pointerFocus.current && target.isConnected && document.activeElement === target && target.getBoundingClientRect().top < stickyBottom + 12) {
        target.scrollIntoView({ behavior: 'instant', block: 'start' });
      }
    });
  }
  const router = useRouter();
  const { step, navigate } = useStudioStep();
  const mainRef = useRef<HTMLElement>(null);
  const stickyHeaderRef = useRef<HTMLDivElement>(null);
  const removeDialogRef = useRef<HTMLDialogElement>(null);
  const [removalIntent, setRemovalIntent] = useState<'archive' | 'delete'>('archive');
  const [removeFailed, setRemoveFailed] = useState(false);
  const [draft, setDraft] = useState(initial);
  const [tagText, setTagText] = useState(initial.tags.join(', '));
  const [head, setHead] = useState(current);
  const [publishedVersion, setPublishedVersion] = useState<string | null | undefined>(current ? undefined : null);
  const [localHistory, setHistory] = useState(initialHistory);
  const history = useMemo(() => [...new Map([...initialHistory, ...localHistory].map((item) => [item.id, item])).values()]
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt)), [initialHistory, localHistory]);
  const refreshPublication = useCallback(() => router.refresh(), [router]);
  const updatePublishedVersion = useCallback((revisionId: string | null) => setPublishedVersion(revisionId), []);
  const [status, setStatus] = useState<keyof typeof labels>(recoveredConflict ? 'recoveredConflict' : workingToken ? 'draftSaved' : 'noChanges');
  const [busy, setBusy] = useState(false);
  const [activeSave, setActiveSave] = useState<'draft' | 'version' | null>(null);
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false);
  const [applyingReview, setApplyingReview] = useState(false);
  const [editorialReview, setEditorialReview] = useState(initialEditorialReview);
  const [draftToken, setDraftToken] = useState(workingToken);
  const [savedAt, setSavedAt] = useState(initialSavedAt);
  const [writingView, setWritingView] = useState<'text' | 'preview' | 'both'>('both');
  const bodyRef = useRef<HTMLTextAreaElement>(null);
  const selection = useRef<{ start: number; end: number; top: number } | null>(null);
  const [needsReconciliation, setNeedsReconciliation] = useState(recoveredConflict);
  const [competingDraft, setCompetingDraft] = useState<(ArticleDraftSnapshot & { showsHead?: boolean }) | null | undefined>(() =>
    recoveredConflict ? { initial: current ?? initial, current, workingToken, savedAt: null, recoveredConflict, showsHead: true } : null);
  const recoveringServerCopy = needsReconciliation && busy;
  const unsavedSince = useRef<number | null>(null);
  const lastEditAt = useRef<number | null>(null);
  const firstEditDuringSave = useRef<number | null>(null);
  const newArticleId = useRef<string | null>(null);
  const saving = useRef(false);
  const conflicting = useRef(recoveredConflict);
  const dirty = useRef(false);
  const editVersion = useRef(0);
  const failedVersion = useRef<number | null>(null);
  const retryCheckpoint = useRef(false);
  const validCheckpoint = Boolean(draft.title.trim());
  const needsCheckpoint = hasUnsavedChanges || draftToken !== null;
  const loadCompetingDraft = useCallback(async (articleId: string) => {
    setCompetingDraft(undefined);
    try {
      setCompetingDraft(await loadArticleDraftAction(articleId));
    } catch {
      setCompetingDraft(null);
    }
  }, []);
  const save = useCallback(async (checkpoint: boolean, baseline?: ArticleDraftSnapshot, useServer = false) => {
    if (saving.current || busy || applyingReview || (conflicting.current !== Boolean(baseline)) ||
      (!checkpoint && !dirty.current && !baseline) || (checkpoint && !validCheckpoint)) return false;
    const version = editVersion.current;
    firstEditDuringSave.current = null;
    const content = useServer && baseline ? baseline.initial : draft;
    const articleId = content.articleId || (newArticleId.current ??= crypto.randomUUID());
    retryCheckpoint.current = checkpoint;
    saving.current = true;
    setBusy(true);
    setActiveSave(checkpoint ? 'version' : 'draft');
    setStatus(checkpoint ? 'savingVersion' : 'saving');
    try {
      const expectedHead = baseline ? baseline.current : head;
      const expectedToken = baseline ? baseline.workingToken : draftToken;
      const result = await saveWorkingArticleAction({ ...content, articleId }, expectedHead?.id ?? null, expectedToken, checkpoint);
      if (!result.ok) {
        failedVersion.current = version;
        if (result.code === 'CONFLICT') {
          conflicting.current = true;
          setNeedsReconciliation(true);
          setStatus('saveConflict');
          await loadCompetingDraft(articleId);
        } else {
          setStatus('saveFailed');
        }
        return false;
      }
      setDraftToken(result.token);
      setSavedAt(result.savedAt);
      const nextHead = result.revision ?? expectedHead;
      if (nextHead?.id !== head?.id) {
        setHead(nextHead);
        if (nextHead) setHistory((items) => [nextHead, ...items]);
      }
      if (checkpoint || !result.token) setEditorialReview(null);
      else if (useServer && baseline) setEditorialReview(baseline.editorialReview ?? null);
      if (baseline) {
        conflicting.current = false;
        setNeedsReconciliation(false);
        setCompetingDraft(null);
      }
      const unchanged = version === editVersion.current;
      if (useServer && unchanged) setTagText(content.tags.join(', '));
      setDraft((value) => {
        const next = useServer && unchanged ? content : value;
        return { ...next, articleId, slug: result.revision && unchanged ? result.revision.slug : next.slug };
      });
      dirty.current = !unchanged;
      unsavedSince.current = dirty.current ? firstEditDuringSave.current ?? lastEditAt.current : null;
      setHasUnsavedChanges(dirty.current);
      failedVersion.current = null;
      setStatus(dirty.current ? 'unsaved' : result.token ? 'draftSaved' : useServer ? 'noChanges' : 'versionSaved');
      if (!draft.articleId) {
        const url = new URL(window.location.href);
        url.pathname = `/studio/articles/${articleId}`;
        window.history.replaceState(window.history.state, '', url);
      }
      return !dirty.current && nextHead ? nextHead.id : false;
    } catch {
      retryCheckpoint.current = checkpoint;
      failedVersion.current = version;
      setStatus('saveFailed');
      return false;
    } finally { saving.current = false; setBusy(false); setActiveSave(null); }
  }, [applyingReview, busy, draft, head, draftToken, loadCompetingDraft, validCheckpoint]);

  useEffect(() => {
    if (!hasUnsavedChanges || busy || needsReconciliation || conflicting.current || failedVersion.current === editVersion.current) return;
    const now = Date.now();
    const since = unsavedSince.current ?? now;
    const idleAt = (lastEditAt.current ?? now) + AUTOSAVE_IDLE_MS;
    const delay = Math.max(0, Math.min(idleAt, since + MAX_UNSAVED_MS) - now);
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
    mainRef.current?.querySelector<HTMLElement>('#' + step + '-heading')?.focus({ preventScroll: true });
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
    const now = readEditClock();
    unsavedSince.current ??= now;
    lastEditAt.current = now;
    if (saving.current) firstEditDuringSave.current ??= now;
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
    if (busy || applyingReview || needsReconciliation || isArchived(revision)) return;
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
  }

  const [factualStarted, setFactualStarted] = useState(0);
  const applyEditorialDraft = useCallback(async (jobId: string, hunk?: string | null, checkpoint = false) => {
    if (!head || saving.current || conflicting.current || dirty.current
      || (hunk === undefined ? draftToken !== null : !checkpoint && !draftToken)) return 'conflict' as const;
    saving.current = true;
    setApplyingReview(true);
    try {
      const result = await saveEditorialDraftAction(head.id, jobId,
        hunk !== undefined ? { token: draftToken, hunkId: hunk, checkpoint } : undefined);
      if (!result.ok) {
        if (result.code !== 'CONFLICT') return 'actionFailed' as const;
        conflicting.current = true;
        setNeedsReconciliation(true);
        setStatus('saveConflict');
        await loadCompetingDraft(head.articleId);
        return 'conflict' as const;
      }
      if (dirty.current) return 'conflict' as const;
      setDraft(current => ({ ...current, body: result.body }));
      setDraftToken(result.token);
      setSavedAt(result.savedAt);
      if (result.checkpoint) {
        const checkpoint = result.checkpoint;
        if (checkpoint.id !== head.id) {
          setHead(checkpoint);
          setHistory(items => [checkpoint, ...items]);
        }
        setEditorialReview(null);
        setStatus('versionSaved');
        setFactualStarted(value => value + 1);
      } else {
        if (result.token) setStatus('draftSaved');
        setEditorialReview(result.receipt);
      }
      return '' as const;
    } catch {
      return 'actionFailed' as const;
    } finally {
      saving.current = false;
      setApplyingReview(false);
    }
  }, [head, draftToken, loadCompetingDraft, setApplyingReview]);

  const [factQueueFailed, setFactQueueFailed] = useState(false);
  async function finalizeEditorialReview(options?: { sources: string; recheck: boolean }) {
    setFactQueueFailed(false);
    const id = await save(true);
    if (!id || !options) return Boolean(id);
    try {
      const result = await requestScopedReviewAction(id, 'factual', options);
      setFactQueueFailed(!result.ok);
      if (result.ok) setFactualStarted(value => value + 1);
    } catch { setFactQueueFailed(true); }
    return true;
  }

  const diffMatchesDraft = useMemo(() => {
    if (!editorialReview || !head) return false;
    const source = editorialReview.revisionId === head.id ? head : history.find(item => item.id === editorialReview.revisionId);
    if (!source) return false;
    try { return draft.body === renderEditorialDraft(source.body, editorialReview.hunks, editorialReview.revertedIds); }
    catch { return false; }
  }, [draft.body, editorialReview, head, history]);

  function openRemoveDialog(intent: 'archive' | 'delete') {
    if (dirty.current) return;
    setRemovalIntent(intent);
    setRemoveFailed(false);
    removeDialogRef.current?.showModal();
  }

  async function deleteDraft() {
    const dialog = removeDialogRef.current;
    if (!dialog?.open || step !== 'write' || !draft.articleId || !hydrated || busy || applyingReview
      || needsReconciliation || dirty.current) return;
    setBusy(true);
    setRemoveFailed(false);
    try {
      await changeArticleLifecycle(draft.articleId, removalIntent);
      dialog.close();
      router.refresh();
    } catch {
      setRemoveFailed(true);
    } finally {
      setBusy(false);
    }
  }

  const stepLabels: Record<EditorStep, string> = { write: labels.stepWrite, review: labels.stepReview, publish: labels.stepPublish };
  const nextStep: Record<EditorStep, EditorStep> = { write: 'review', review: 'publish', publish: 'write' };
  const nextAction: Record<EditorStep, string> = { write: labels.goReview, review: labels.continuePublish, publish: labels.backToWriting };
  const gate = publishGate({ conflict: needsReconciliation, dirty: hasUnsavedChanges,
    active: busy || applyingReview, pending: draftToken !== null, live: false });
  const saveBeforeContinue = step !== 'write' && (gate === 'save' || gate === 'confirm');
  const saveInHeader = step === 'write' ? needsCheckpoint : saveBeforeContinue;
  function formatSavedTime(value: string) {
    const formatted = new Intl.DateTimeFormat(interfaceLanguageTag(interfaceLocale), {
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'America/Sao_Paulo',
    }).format(new Date(value));
    return interfaceLocale === 'pt' ? formatted.replace(':', 'h') : formatted;
  }
  const savedTime = savedAt ? formatSavedTime(savedAt) : null;
  const statusLabel = status === 'draftSaved' ? draft.title.trim()
      ? savedTime ? labels.draftSavedAt.replace('{time}', savedTime) : labels.draftSavedLegacy
      : savedTime ? labels.draftSavedUntitled.replace('{time}', savedTime) : labels.draftSavedUntitledLegacy
    : status === 'unsaved' && !draft.title.trim() ? labels.unsavedUntitled : labels[status];
  const originalVersions = useMemo(() => [...new Map([...(head ? [head] : []), ...history]
    .filter((revision) => revision.locale === draft.locale && revision.sourceRevisionId === null)
    .map((revision) => [revision.id, revision])).values()]
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt)), [draft.locale, head, history]);
  const versionLabel = (id: string | null) => {
    if (!id) return labels.noPublicVersion;
    const index = originalVersions.findIndex((revision) => revision.id === id);
    return index < 0 ? id.slice(0, 8) : labels.revisionNumber.replace('{number}', String(index + 1));
  };
  return <main ref={mainRef} className="studio-main studio-flow" id="studio-content" tabIndex={-1}
    onPointerDownCapture={() => { pointerFocus.current = true; }}
    onKeyDownCapture={() => { pointerFocus.current = false; }}
    onFocusCapture={keepFocusedControlVisible}>
    <header className="studio-editor-header">
      <div><h1>{labels.heading}</h1>
        <p>{labels.editingVersion}: <span className="studio-editing-title" title={draft.title || labels.untitled} lang={draft.locale}>{draft.title || labels.untitled}</span> · {versionLabel(head?.id ?? null)}</p>
        <p>{labels.publicVersion}: {publishedVersion === undefined ? labels.loadingVersion : versionLabel(publishedVersion)}</p>
        <p className="studio-save-status" role="status">{statusLabel}</p>
        {saveInHeader && !validCheckpoint && <p>{labels.noTitle}</p>}
      </div>
      <div className="studio-editor-header-actions">
        {!saveInHeader && step !== 'publish' && <button className="studio-button studio-button--primary" type="button"
          disabled={!hydrated || busy || applyingReview || gate === 'conflict'}
          onClick={() => navigate(nextStep[step])}>{nextAction[step]}</button>}
        {step === 'write' && draft.articleId && <>
          <button className="studio-button" type="button" aria-haspopup="dialog"
            disabled={!hydrated || applyingReview || busy || hasUnsavedChanges || needsReconciliation}
            onClick={() => openRemoveDialog('archive')}>{labels.archiveArticle}</button>
          <button className="studio-button studio-button--danger" type="button" aria-haspopup="dialog"
            disabled={!hydrated || applyingReview || busy || hasUnsavedChanges || needsReconciliation}
            onClick={() => openRemoveDialog('delete')}>{labels.remove}</button>
        </>}
      </div>
    </header>
    <div className="studio-editor-sticky" ref={stickyHeaderRef}>
      <StudioStepNavigation step={step} onChange={navigate} labels={stepLabels} />
      {saveInHeader && <button className="studio-button studio-button--primary" type="button"
        disabled={!hydrated || busy || applyingReview || gate === 'conflict' || !validCheckpoint}
        onClick={() => void save(true)}>
        {activeSave === 'draft' ? labels.saving : activeSave === 'version' ? labels.savingVersion
          : step === 'write' ? labels.save : labels.saveVersionContinue}
      </button>}
    </div>
    {step === 'write' && draft.articleId && <dialog ref={removeDialogRef} className="studio-dialog"
      aria-labelledby="remove-article-title" aria-describedby="remove-article-description"
      onCancel={event => { if (busy) event.preventDefault(); }}>
      <div className="studio-dialog-content">
        <h2 id="remove-article-title">{removalIntent === 'archive' ? labels.confirmArchive : labels.confirmRemove}</h2>
        <p><strong lang={draft.locale}>{draft.title || labels.untitled}</strong></p>
        <p id="remove-article-description">{removalIntent === 'archive' ? labels.archiveDescription : labels.removeDescription}</p>
        {removeFailed && <p className="studio-feedback" role="alert">{labels.removeFailed}</p>}
        <div className="studio-actions">
          <button className="studio-button" type="button" disabled={busy}
            onClick={() => removeDialogRef.current?.close()}>{labels.cancelRemove}</button>
          <button className={removalIntent === 'archive' ? 'studio-button studio-button--primary' : 'studio-button studio-button--danger'} type="button"
            disabled={busy || applyingReview || hasUnsavedChanges || needsReconciliation}
            onClick={() => void deleteDraft()}>{busy ? labels.removing : removalIntent === 'archive' ? labels.archiveArticle : labels.deletePermanently}</button>
        </div>
      </div>
    </dialog>}
    {needsReconciliation && <section className="studio-panel studio-flow" aria-labelledby="draft-conflict-heading">
      <h2 id="draft-conflict-heading">{labels.compareVersions}</h2>
      {!competingDraft ? <p role="status">{competingDraft === undefined ? labels.loadingCompetingDraft : labels.competingDraftFailed}</p>
        : <div className="studio-flow">
          {([
            [labels.localVersion, draft],
            [competingDraft.savedAt ? labels.serverDraftAt.replace('{time}', formatSavedTime(competingDraft.savedAt))
              : competingDraft.workingToken && !competingDraft.showsHead ? labels.serverDraft : labels.currentVersion, competingDraft.initial],
          ] as const).map(([title, version]) => <div key={title}>
            <h3>{title}</h3>
            <p lang={version.locale}>{version.title || labels.untitled}</p>
            <p>Slug: <code>{version.slug}</code> · Tags: {version.tags.join(', ')}</p>
            <pre className="studio-plain-preview" lang={version.locale}>{version.body}</pre>
          </div>)}
          <div className="studio-actions">
            <button className="studio-button studio-button--primary" type="button" disabled={busy}
              onClick={() => void save(false, competingDraft)}>{labels.keepLocalDraft}</button>
            <button className="studio-button" type="button" disabled={busy}
              onClick={() => { if (window.confirm(labels.confirmUseServerDraft)) void save(false, competingDraft, true); }}>{labels.useServerDraft}</button>
          </div>
        </div>}
      {competingDraft === null && <button className="studio-button" type="button" disabled={busy}
        onClick={() => void loadCompetingDraft(draft.articleId || newArticleId.current || '')}>{labels.refreshCompetingDraft}</button>}
    </section>}
    <section className="studio-flow" aria-labelledby="write-heading" hidden={step !== 'write'}>
    <h2 id="write-heading" tabIndex={-1}>{labels.stepWrite}</h2>
    <div className="studio-write-layout">
    <div className={`studio-panel studio-write-fields ${writingView === 'preview' ? 'studio-writing-hidden-mobile' : ''}`}>
      <div className="studio-editor-fields">
        <label className="studio-field studio-field--wide">{labels.title}
          <input className="studio-control" disabled={!hydrated || applyingReview || recoveringServerCopy} value={draft.title} lang={draft.locale} maxLength={1000} onChange={(e) => change('title', e.target.value)} />
        </label>
        {!draft.articleId && <label className="studio-field">{labels.originalLanguage}
            <select className="studio-control" disabled={!hydrated || busy} value={draft.locale}
              onChange={(event) => {
                if (dirty.current) markDirty();
                setDraft((old) => ({ ...old, locale: event.target.value === 'en' ? 'en' : 'pt' }));
              }}>
              <option value="pt">{labels.portuguese}</option>
              <option value="en">{labels.english}</option>
            </select>
          </label>}
        <label className="studio-field studio-field--wide">Markdown
          <textarea ref={bodyRef} className="studio-control studio-control--code" disabled={!hydrated || applyingReview || recoveringServerCopy} value={draft.body} lang={draft.locale} maxLength={100000} rows={18} onChange={(e) => change('body', e.target.value)} />
        </label>
        <details className="studio-field studio-field--wide"><summary>{labels.details}</summary>
          <div className="studio-editor-fields studio-details-fields"><label className="studio-field">Slug
            <input className="studio-control" disabled={!hydrated || applyingReview || recoveringServerCopy} value={draft.slug} maxLength={200} onChange={(e) => change('slug', e.target.value)} />
          </label><label className="studio-field">Tags
            <input className="studio-control" disabled={!hydrated || applyingReview || recoveringServerCopy} value={tagText} onChange={(e) => changeTags(e.target.value)} />
          </label></div>
        </details>
      </div>
    </div>
    <section className={`studio-panel studio-writing-preview ${writingView === 'text' ? 'studio-writing-hidden-mobile studio-preview-hidden-desktop' : ''} ${writingView === 'preview' ? 'studio-writing-visible-mobile' : ''}`} aria-labelledby="article-preview-title">
      <h2 id="article-preview-title">{labels.preview}</h2>
      <ArticlePreview body={draft.body} source={labels.editingVersion} locale={draft.locale} enabled={step === 'write' && writingView !== 'text'} />
    </section>
    <div className="studio-writing-toggle" aria-label={labels.writingView}>
      <button className="studio-button" type="button" aria-pressed={writingView === 'text'} onClick={() => toggleWritingView('text')}>{labels.textView}</button>
      <button className="studio-button" type="button" aria-pressed={writingView === 'preview'} onClick={() => toggleWritingView('preview')}>{labels.preview}</button>
    </div>
    </div>
    {archivedEditions}
    {history.length > 0 && <details className="studio-panel studio-history-details">
      <summary>{labels.history}</summary>
      <ol className="studio-history">{history.map((revision) => <li key={revision.id}>
        <span><span lang={revision.locale}>{revision.title}</span> · {revision.locale.toUpperCase()} · <time className="studio-meta" dateTime={revision.createdAt}>{revisionTime.format(new Date(revision.createdAt))} UTC</time></span>
        {!isArchived(revision) && <button className="studio-button" type="button" disabled={applyingReview || busy || needsReconciliation || revision.id === head?.id} onClick={() => restore(revision)}>{labels.restore}</button>}
        <HistoryRevisionDetails revision={revision} archived={isArchived(revision)} />
      </li>)}</ol>
    </details>}
    </section>
    {status === 'saveFailed' && !needsReconciliation && <button className="studio-button" type="button" disabled={busy || applyingReview}
      onClick={() => void save(retryCheckpoint.current)}>{labels.retrySave}</button>}
    {step !== 'write' && needsCheckpoint && !needsReconciliation && <p className="studio-feedback">
      {draftToken && !hasUnsavedChanges ? labels.savedDraftCheckpointHint : labels.reviewCheckpointHint}
    </p>}
    {!head && step !== 'write' && <h2 id={step + '-heading'} tabIndex={-1}>{stepLabels[step]}</h2>}
    {factQueueFailed && step === 'review' && <p className="studio-feedback" role="status">{labels.factualQueueFailed}</p>}
    {head && <ReviewPanel key={head.id} revision={head} editorBusy={applyingReview || busy || needsCheckpoint}
      revisionNumber={id => {
        const revisions = history.filter(item => !isArchived(item));
        const index = revisions.findIndex(item => item.id === id);
        return index < 0 ? null : revisions.length - index;
      }}
      onRevision={applyReviewedRevision} onApplyingChange={setApplyingReview}
      onPublicationChange={refreshPublication} step={step} onReviewStep={() => navigate('review')} dirty={needsCheckpoint} focusAppliedResult={status === 'reviewApplied'}
      editorMutationBusy={busy || applyingReview} editorialDraft={editorialReview} canRevertEditorial={draftToken !== null && diffMatchesDraft && !hasUnsavedChanges && !needsReconciliation}
      factualStarted={factualStarted} onEditorialDraft={applyEditorialDraft} onFinalizeEditorial={finalizeEditorialReview}
      conflict={needsReconciliation} onPublicationVersion={updatePublishedVersion} />}
    {draft.articleId && step !== 'write' && <ArticleDiagnostics
      key={draft.articleId + ':' + step} articleId={draft.articleId} step={step} />}
  </main>;
}
