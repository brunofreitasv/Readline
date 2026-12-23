'use client';

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { diagnosticCodeLabel, isKnownDiagnosticCode } from '@/features/observability/studio-labels';
import { useInterfaceLocale } from '@/features/interface-language/provider';
import { EvidenceList } from './review-evidence';
import { copy } from './review-copy';
import { inspectReviewSourceHints } from './review-source-hints';
import type { Revision } from '@/features/articles/types';
import { ApprovalPanel, ConfirmedPublicationStatus, type ConfirmedPublication } from '@/features/publishing/approval-panel';
import { publicationPreviewAction } from '@/features/publishing/actions';
import type { PublicationPreview } from '@/features/publishing/service';
import { applyReviewSuggestionsAction, cancelReviewAction, loadPreviousPhaseAction, loadReviewAction, requestScopedReviewAction, recheckClaimAction } from './review-actions';
import { applyEditorialEdits, reviewEditPreview } from './review';
import { claimRechecks, withoutSupersededFindings } from './review-continuity';
import { isCurrentReviewFinding, type ReviewPhase } from './review-attempts';
import { coherentReviewSnapshot, editorialSnapshotKey } from './editorial-snapshot';
import type { EditorStep } from '@/features/articles/studio-steps';
import type { EditorialDraftReceipt } from './editorial-draft-receipt';
import { deriveEditorialJourney, type ReviewIntent, type RevisionKey } from './editorial-journey';
import { publishGate } from '@/features/publishing/publish-gate';

type Props = {
  revision: Revision; editorBusy: boolean; onRevision: (revision: Revision) => void;
  onApplyingChange: (applying: boolean) => void;
  onPublicationChange: () => void;
  revisionNumber?: (id: string) => number | null;
  onPublicationVersion?: (revisionId: string | null) => void;
  step?: EditorStep; onReviewStep?: () => void;
  dirty?: boolean; conflict?: boolean; focusAppliedResult?: boolean;
  editorialDraft?: EditorialDraftReceipt | null;
  canRevertEditorial?: boolean;
  editorMutationBusy?: boolean;
  factualStarted?: number;
  onEditorialDraft?: (jobId: string, hunk?: string | null, checkpoint?: boolean) => Promise<'' | 'conflict' | 'actionFailed'>;
  onFinalizeEditorial?: (options?: { sources: string; recheck: boolean }) => Promise<boolean>;
};
type ReviewState = Awaited<ReturnType<typeof loadReviewAction>>;
type Finding = ReviewState['findings'][number];
type Snapshot = { revision: RevisionKey; state: ReviewState; publication: PublicationPreview | null } | 'loading' | 'error';

function PreviousPhase({ revision, phase, title }: { revision: Revision; phase: ReviewPhase; title: string }) {
  const labels = copy[useInterfaceLocale()];
  const [findings, setFindings] = useState<Finding[] | 'error' | null>(null);
  return <details className="studio-inset studio-history-details" onToggle={event => {
    if (event.currentTarget.open && (findings === null || findings === 'error')) {
      void loadPreviousPhaseAction(revision.id, phase).then(setFindings, () => setFindings('error'));
    }
  }}>
    <summary>{title}</summary>
    <p>{labels.priorNotice}</p>
    {findings === null ? <p role="status">{labels.loadingRevisionEvidence}</p>
      : findings === 'error' ? <p role="status">{labels.revisionEvidenceFailed}</p>
      : findings.length === 0 ? <p>{labels.noPhaseFindings}</p>
      : <ul className="studio-findings">{findings.map(finding => <li key={finding.id}>
        <blockquote lang={revision.locale}>{finding.quote}</blockquote>
        <p lang={revision.locale}>{finding.explanation}</p>
        {finding.suggestion && <p lang={revision.locale}>{finding.suggestion}</p>}
        <EvidenceList finding={finding} />
      </li>)}</ul>}
  </details>;
}

export function ReviewPanel({ revision, editorBusy, onRevision, onApplyingChange, onPublicationChange, onPublicationVersion, revisionNumber, step = 'review', dirty = false, conflict = false, focusAppliedResult = false, editorialDraft = null, canRevertEditorial = false, editorMutationBusy = false, factualStarted = 0,
  onEditorialDraft, onFinalizeEditorial, onReviewStep }: Props) {
  const locale = useInterfaceLocale();
  const labels = copy[locale];
  const [snapshot, setSnapshot] = useState<Snapshot>('loading');
  const [refreshing, setRefreshing] = useState(false);
  const [confirmed, setConfirmed] = useState<ConfirmedPublication | null>(null);
  const state = typeof snapshot === 'object' && snapshot.revision.id === revision.id && snapshot.revision.hash === revision.hash ? snapshot.state : null;
  const publication = typeof snapshot === 'object' && snapshot.revision.id === revision.id && snapshot.revision.hash === revision.hash ? snapshot.publication : null;
  const [message, setMessage] = useState<Exclude<keyof typeof labels, 'reviewedVersion' | 'previousEditorial' | 'previousFactual' | 'sourceLine' | 'sourceCount'> | ''>('');
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [showDiff, setShowDiff] = useState(false);
  const sourceFieldId = useId();
  const sourceHelpId = sourceFieldId + '-help';
  const [sourceHints, setSourceHints] = useState('');
  const sourceStatus = inspectReviewSourceHints(sourceHints);
  const sourceError = sourceStatus.issue === 'line' ? labels.sourceLine(sourceStatus.line)
    : sourceStatus.issue === 'limit' ? labels.sourceLimit : sourceStatus.issue === 'field' ? labels.invalidOptions : '';
  const [recheck, setRecheck] = useState(false);
  const [wantEditorial, setWantEditorial] = useState(true);
  const [wantFactual, setWantFactual] = useState(true);
  const request = useRef(0);
  const previousKey = useRef<string | null>(null);
  const activeJobId = state?.active ? state.job?.id : null;
  const [pending, setPending] = useState<ReviewIntent | null>(null);
  const journey = deriveEditorialJourney({
    revision, pending, snapshot: state ? {
      revision, activeJobId: activeJobId ?? null, latestJobId: state.job?.id ?? null, linkedEditorialJobId: state.linkedEditorialJobId, phases: state.phases,
      statuses: { editorial: state.editorialStatus, factual: state.factualStatus },
      origins: {
        editorial: state.results.editorial && state.editorialStatus === 'completed'
          ? { revisionId: revision.id, jobId: state.results.editorial } : state.priorResults?.editorial ?? null,
        factual: state.results.factual && state.factualStatus === 'completed'
          ? { revisionId: revision.id, jobId: state.results.factual } : state.priorResults?.factual ?? null,
      },
      factualAfterEditorial: state.factualAfterEditorial,
    } : null,
  });
  const active = journey.reviewActive;
  const followReview = useRef(false);
  function goToReview() {
    followReview.current = true;
    onReviewStep?.();
  }
  useEffect(() => {
    if (step !== 'review' || !followReview.current) return;
    followReview.current = false;
    const frame = window.requestAnimationFrame(() => {
      const status = document.getElementById('review-active-status') ?? document.getElementById('review-heading');
      status?.focus({ preventScroll: true });
      if (status && (status.getBoundingClientRect().top < (document.querySelector('.studio-editor-sticky')?.getBoundingClientRect().bottom ?? 0)
        || status.getBoundingClientRect().bottom > window.innerHeight)) status.scrollIntoView({ block: 'start' });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [step]);
  const draftJob = state?.editorialDraftJob;
  const linkedEarlierEditorial = Boolean(state?.linkedEarlierEditorial);
  const checkpointDiff = state?.priorResults?.editorialDiff;
  const shownEditorialDiff = editorialDraft ?? checkpointDiff;
  const counts = state?.editorialCounts && state.editorialCounts.jobId === shownEditorialDiff?.jobId ? state.editorialCounts : null;
  const emptyEditorialMessage = counts?.proposed === 0 ? labels.editorialProviderEmpty
    : counts?.accepted === 0 ? labels.editorialRejectedSuggestions : labels.draftSavedNoChanges;
  const canUndoShownDiff = Boolean(!active && (editorialDraft ? canRevertEditorial : checkpointDiff && !dirty && !conflict));
  const attemptedDraft = useRef<string | null>(null);
  const awaitingEditorialDraft = Boolean(draftJob?.ready && !editorialDraft && !dirty && onEditorialDraft);
  const waitingForEditorialDraft = awaitingEditorialDraft && !conflict && !message;
  useEffect(() => {
    if (!draftJob?.ready || editorialDraft?.jobId === draftJob.id
      || attemptedDraft.current === draftJob.id || editorBusy || busy || refreshing || dirty || conflict || !onEditorialDraft) return;
    const timer = window.setTimeout(() => {
      attemptedDraft.current = draftJob.id;
      void onEditorialDraft(draftJob.id).then(setMessage);
    }, 0);
    return () => window.clearTimeout(timer);
  }, [draftJob, editorialDraft?.jobId, editorBusy, busy, refreshing, dirty, conflict, onEditorialDraft]);
  const failureCode = state?.job?.status === 'failed' ? state.job.errorCode : null;
  const draftGate = publishGate({ conflict, dirty, active: editorBusy || busy || active || waitingForEditorialDraft, pending: false, live: false });

  const refresh = useCallback(async (includePublication: boolean) => {
    const version = ++request.current;
    setRefreshing(true);
    // Reading review results must not wait for publication queries or Markdown rendering.
    const pendingPreview = includePublication ? publicationPreviewAction(revision.id).catch(() => null) : null;
    const details = await loadReviewAction(revision.id).catch(() => null);
    if (version !== request.current) return;
    const key = { id: revision.id, hash: revision.hash };
    setSnapshot(current => details ? { revision: key, state: details,
      publication: typeof current === 'object' && current.revision.id === key.id && current.revision.hash === key.hash
        && coherentReviewSnapshot(details, current.publication) ? current.publication : null } : 'error');
    const preview = await pendingPreview;
    if (version !== request.current) return;
    const candidate = preview?.ok ? preview.preview : null;
    const ready = details && candidate && candidate.id === revision.id && candidate.hash === revision.hash
      && coherentReviewSnapshot(details, candidate);
    const nextKey = ready ? editorialSnapshotKey(candidate) : null;
    if (!details || (includePublication && (!ready || previousKey.current !== nextKey))) {
      setSelected(new Set());
      setShowDiff(false);
    }
    if (includePublication) {
      previousKey.current = nextKey;
      setSnapshot(details ? { revision: key, state: details, publication: ready ? candidate : null } : 'error');
    }
    if (ready) {
      setConfirmed(current => current?.lifecycleToken === candidate.lifecycleToken ? current : null);
      onPublicationVersion?.(candidate.publishedRevisionId);
    }
    setRefreshing(false);
  }, [revision.id, revision.hash, onPublicationVersion]);

  const refreshPublication = useCallback(() => refresh(true), [refresh]);
  const viewingPublication = step === 'publish';
  const waitingForReviewMutation = viewingPublication && busy;
  useEffect(() => {
    if (waitingForReviewMutation) return;
    const timer = window.setTimeout(() => void refresh(step !== 'review'), 0);
    return () => { window.clearTimeout(timer); request.current += 1; };
  }, [refresh, factualStarted, step, waitingForReviewMutation]);
  useEffect(() => {
    if (!active || busy) return;
    let stopped = false;
    let timer: number;
    function schedule() {
      timer = window.setTimeout(async () => {
        await refresh(viewingPublication);
        if (!stopped) schedule();
      }, 2500);
    }
    schedule();
    return () => { stopped = true; window.clearTimeout(timer); };
  }, [active, busy, refresh, viewingPublication]);

  function confirmPublication(result: ConfirmedPublication | null) {
    setConfirmed(result);
    onPublicationVersion?.(result?.id ?? null);
  }

  const currentConfirmation = confirmed?.articleId === revision.articleId ? confirmed : null;
  const continuity = state?.continuity ?? [];
  const current = withoutSupersededFindings(
    state?.findings.filter(finding => isCurrentReviewFinding(finding, state.results)) ?? [], continuity);
  const editorial = current.filter(({ phase }) => phase === 'editorial');
  const manualEditorial = draftJob ? [] : editorial;
  const factual = current.filter(({ phase }) => phase === 'factual');
  const scoped = continuity.filter(finding => finding.claimScoped && finding.sourceRevisionId === revision.id);
  const prior = continuity.filter(finding => !scoped.includes(finding));
  const factualFindings = [...factual, ...scoped];
  const supported = factualFindings.filter(finding => finding.outcome === 'supported');
  const needsAttention = factualFindings.filter(finding => finding.outcome !== 'supported')
    .sort((a, b) => Number(b.outcome === 'challenged') - Number(a.outcome === 'challenged'));
  const applied = state?.appliedEdits ?? [];
  const appliedHeading = useRef<HTMLHeadingElement>(null);
  const didFocusAppliedResult = useRef(false);
  const hasAppliedEdits = applied.length > 0;
  useEffect(() => {
    if (!focusAppliedResult || !hasAppliedEdits || didFocusAppliedResult.current) return;
    didFocusAppliedResult.current = true;
    if (step !== 'review') return;
    // Don't pull readers back to the result at the top after a mutation.
    // Focus it only if it's already visible; the save status is a live region.
    const heading = appliedHeading.current;
    const top = heading?.getBoundingClientRect().top;
    const stickyBottom = document.querySelector('.studio-editor-sticky')?.getBoundingClientRect().bottom ?? 0;
    if (top !== undefined && top >= stickyBottom && top < window.innerHeight) heading?.focus({ preventScroll: true });
  }, [focusAppliedResult, hasAppliedEdits, step]);
  const checks = claimRechecks(applied);
  const appliedSourceVersion = applied[0] ? revisionNumber?.(applied[0].sourceRevisionId) : null;
  const legacy = current.filter(({ phase }) => phase === null);
  const displayedIds = new Set([...current, ...continuity.filter(finding => finding.claimScoped)].map(finding => finding.id));
  const historical = state?.findings.filter(finding => !displayedIds.has(finding.id)) ?? [];
  const edits = [...manualEditorial, ...factual, ...scoped].filter(f => f.decision === null && selected.has(f.id) && typeof f.suggestion === 'string')
    .sort((a, b) => revision.body.indexOf(a.quote) - revision.body.indexOf(b.quote));
  let invalidPreview = false;
  if (showDiff && edits.length) {
    try { applyEditorialEdits(revision.body, edits.map(({ quote, suggestion }) => ({ quote, suggestion: suggestion! }))); }
    catch { invalidPreview = true; }
  }

  async function perform(operation: () => Promise<void>) {
    setBusy(true);
    setMessage('');
    try {
      await operation();
      await refresh(false);
    } catch (error) {
      const code = error instanceof Error ? error.message : '';
      setMessage(code === 'REVISION_RELOAD_FAILED' ? 'reloadFailed'
        : code === 'INVALID_REVIEW_OPTIONS' ? 'invalidOptions'
        : code === 'REVIEW_SEARCH_DISABLED' ? 'searchDisabled'
        : code === 'REVIEW_ACTIVE' ? 'reviewActive'
        : code === 'STALE' || code === 'INVALID_SELECTION' ? 'conflict'
        : 'actionFailed');
      await refresh(false);
    } finally {
      setBusy(false);
    }
  }

  const factualPhaseStatus = journey.factual.status;
  function previousTitle(phase: ReviewPhase, revisionId: string) {
    const version = revisionNumber?.(revisionId);
    if (phase === 'editorial') return version ? labels.previousEditorial(version) : labels.previousEditorialFallback;
    return version ? labels.previousFactual(version) : labels.previousFactualFallback;
  }

  async function copyCorrection(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setMessage('copied');
    } catch { setMessage('copyFailed'); }
  }

  function correction(finding: Finding, currentResult: boolean) {
    const text = finding.suggestion;
    if (!text || !finding.evidence.length || (finding.outcome !== 'challenged' && finding.outcome !== 'mixed')) return null;
    return <div className="studio-inset">
      <p>{labels.correction}</p>
      <p>{labels.before}</p><blockquote lang={revision.locale}>{finding.quote}</blockquote>
      <p>{labels.after}</p><blockquote lang={revision.locale}>{text}</blockquote>
      {currentResult && finding.decision === null && reviewEditPreview(revision.body, { quote: finding.quote, suggestion: text }).canApply
        ? <label className="studio-check">
          <input type="checkbox" checked={selected.has(finding.id)} disabled={busy || editorBusy || active || dirty || conflict}
            onChange={event => {
              const checked = event.target.checked;
              setSelected(ids => {
                const next = new Set(ids);
                if (checked) next.add(finding.id); else next.delete(finding.id);
                return next;
              });
              setShowDiff(false);
            }} />
          <span>{labels.selectCorrection}</span>
        </label> : <p>{labels.manualCorrection}</p>}
      <button type="button" className="studio-button" onClick={() => void copyCorrection(text)}>{labels.copyCorrection}</button>
    </div>;
  }

  const editorialFeedback = message === 'hunkReverted' || message === 'hunkRestored' || message === 'reviewUndone';

  async function updateEditorial(hunkId: string | null) {
    if (!shownEditorialDiff || !onEditorialDraft || busy || !canUndoShownDiff) return;
    setBusy(true);
    setMessage('');
    const success = hunkId === null ? 'reviewUndone'
      : shownEditorialDiff.revertedIds.includes(hunkId) ? 'hunkRestored' : 'hunkReverted';
    try {
      const result = await onEditorialDraft(shownEditorialDiff.jobId, hunkId, shownEditorialDiff.revisionId !== revision.id);
      setMessage(result || success);
    }
    finally { setBusy(false); }
  }

  async function requestReview() {
    const factualSelected = Boolean(state?.searchEnabled && wantFactual);
    if ((!wantEditorial && !factualSelected) || (factualSelected && sourceError)) return;
    if (!wantEditorial && factualSelected && editorialDraft?.hunks.length && dirty && onFinalizeEditorial) {
      setBusy(true);
      try { if (!(await onFinalizeEditorial(state?.searchEnabled ? { sources: sourceHints, recheck } : undefined))) setMessage('actionFailed'); }
      finally { setBusy(false); }
      return;
    }
    setPending({ revision, phase: wantEditorial ? 'editorial' : 'factual', factualAfterEditorial: wantEditorial && factualSelected });
    try { await perform(async () => {
      const options = factualSelected ? { sources: sourceHints, recheck } : undefined;
      const result = await requestScopedReviewAction(revision.id, wantEditorial ? 'editorial' : 'factual', options, wantEditorial && factualSelected);
      if (!result.ok) throw new Error(result.code);
      setSelected(new Set());
      setShowDiff(false);
      if (factualSelected) { setSourceHints(''); setRecheck(false); }
    }); } finally { setPending(null); }
  }

  async function apply() {
    if (editorBusy || busy || active || refreshing || dirty || conflict || invalidPreview || !showDiff || !edits.length) return;
    onApplyingChange(true);
    try {
      await perform(async () => {
        const result = await applyReviewSuggestionsAction({ revisionId: revision.id, expectedHash: revision.hash, findingIds: edits.map(({ id }) => id) });
        if (!result.ok) throw new Error(result.code);
        onRevision(result.revision);
      });
    } finally {
      onApplyingChange(false);
    }
  }

  const editActions = <div className="studio-stack">
      {edits.length > 0 && <button type="button" className="studio-button" disabled={editorBusy || busy || active || refreshing || dirty || conflict}
        aria-expanded={showDiff} aria-controls="review-diff" onClick={() => setShowDiff(!showDiff)}>{labels.previewChanges} ({edits.length})</button>}
      {showDiff && edits.length > 0 && <div className="studio-inset studio-review-diff" id="review-diff">
        <h4>{labels.previewSelection}</h4>
        {invalidPreview ? <div role="status"><p>{labels.invalidSelection}</p><p>{labels.manualCorrection}</p></div>
          : <><ol className="studio-findings">{edits.map(edit => <li key={edit.id}>
            <p>{labels.before}</p><pre className="studio-plain-preview"><del lang={revision.locale}>{edit.quote}</del></pre>
            <p>{labels.after}</p><pre className="studio-plain-preview">{edit.suggestion === '' ? labels.removed : <ins lang={revision.locale}>{edit.suggestion}</ins>}</pre>
          </li>)}</ol>
          <button className="studio-button studio-button--primary" type="button" disabled={editorBusy || busy || active || refreshing || dirty || conflict}
            onClick={() => void apply()}>{labels.apply}</button></>}
      </div>}
  </div>;
  const editorialSelection = edits.some(edit => edit.phase === 'editorial');

  return <>
    <section className="studio-panel" aria-labelledby="review-heading" hidden={step !== 'review'}>
      <h2 id="review-heading" tabIndex={-1}>{labels.heading}</h2>
      <p className="studio-meta">{labels.intro}</p>
      {applied.length > 0 && <div className="studio-inset">
        <h3 ref={appliedHeading} tabIndex={-1}>{appliedSourceVersion ? labels.reviewedVersion(appliedSourceVersion) : labels.reviewedPrevious}</h3>
        <p>{labels.appliedNotice}</p>
        <ol className="studio-findings">{applied.map(edit => <li key={edit.id}>
          <p>{labels.before}</p><blockquote lang={revision.locale}>{edit.quote}</blockquote>
          <p>{labels.after}</p><blockquote lang={revision.locale}>{edit.suggestion || labels.removed}</blockquote>
          <EvidenceList finding={edit} />
          {edit.phase === 'factual' && <>
            {edit.canRecheck && <button type="button" className="studio-button"
              disabled={busy || active || editorBusy || refreshing || dirty || conflict || !state?.searchEnabled}
              onClick={() => void perform(async () => { await recheckClaimAction(revision.id, edit.id); })}>
              {labels.recheckClaim}
            </button>}
            {!edit.canRecheck && <p>{labels.manualCorrection}</p>}
          </>}
        </li>)}</ol>
      </div>}
      <fieldset className="studio-inset studio-stack">
        <legend>{labels.reviewSelection}</legend>
        <label className="studio-check">
          <input type="checkbox" checked={wantEditorial} disabled={busy || active || refreshing}
            onChange={event => setWantEditorial(event.target.checked)} />
          <span>{labels.editorialReview}</span>
        </label>
        <label className="studio-check">
          <input type="checkbox" checked={Boolean(state?.searchEnabled && wantFactual)} disabled={!state?.searchEnabled || busy || active || refreshing}
            onChange={event => setWantFactual(event.target.checked)} />
          <span>{labels.factCheck}</span>
        </label>
      </fieldset>
      <div className="studio-actions">
        <button className="studio-button studio-button--primary" type="button"
          disabled={
            (!wantEditorial && !(state?.searchEnabled && wantFactual))
            || (draftGate !== 'ready' && !(dirty && !wantEditorial && state?.searchEnabled && wantFactual
              && editorialDraft?.hunks.length && canRevertEditorial && !conflict && !busy && !active && !editorMutationBusy))
            || refreshing || !state?.enabled || Boolean(state?.searchEnabled && wantFactual && sourceError)
          }
          onClick={() => void requestReview()}>{labels.request}</button>
        {editorialDraft?.hunks.length && dirty && onFinalizeEditorial ? <button type="button" className="studio-button"
          disabled={busy || active || editorMutationBusy || refreshing || conflict || !canRevertEditorial}
          onClick={() => void onFinalizeEditorial()}>{labels.finalizeEditorial}</button> : null}
        {activeJobId && <button className="studio-button" type="button" disabled={busy || refreshing}
          onClick={() => void perform(() => cancelReviewAction(activeJobId))}>{labels.cancel}</button>}
      </div>
      {active && <p id="review-active-status" tabIndex={-1} className="studio-feedback" role="status">{labels.ongoing}</p>}
      {message && (!editorialFeedback || !shownEditorialDiff) && <p className="studio-feedback" role="status">{labels[message]}</p>}
      {state?.job?.status === 'failed' && <p className="studio-feedback">
        {failureCode && isKnownDiagnosticCode(failureCode) ? <>{diagnosticCodeLabel(failureCode, locale)}. </> : null}
        <a href="#article-diagnostics" onClick={event => {
          const details = document.getElementById('article-diagnostics');
          if (!(details instanceof HTMLDetailsElement)) return;
          event.preventDefault();
          details.open = true;
          details.querySelector('summary')?.focus({ preventScroll: true });
          details.scrollIntoView({ block: 'start' });
        }}>{labels.openDiagnostics}</a>
      </p>}

      <section className="studio-stack studio-panel-divider" aria-labelledby="editorial-phase-title">
        <h3 id="editorial-phase-title">{labels.editorialReview}</h3>
        <p className="studio-meta" role="status">{linkedEarlierEditorial ? labels.sameRoundEditorial : state && journey.editorial.status === 'not_started' && state.priorResults?.editorial
          ? labels.editorialFromPrevious : state ? labels[journey.editorial.status] : labels.reviewUnavailable}
          {!linkedEarlierEditorial && journey.editorial.result === 'previous' && journey.editorial.origin?.revisionId === revision.id ? ' · ' + labels.earlierRound : ''}
          {journey.editorial.result === 'current' && !editorial.length && !shownEditorialDiff ? ' · ' + labels.noSuggestions : ''}</p>
        {!linkedEarlierEditorial && state?.priorResults?.editorial && state.editorialStatus !== 'completed' && <PreviousPhase
          key={state.priorResults.editorial.jobId} revision={revision} phase="editorial"
          title={previousTitle('editorial', state.priorResults.editorial.revisionId)} />}
        {waitingForEditorialDraft && <p role="status">{labels.applyingDraft}</p>}
        {draftJob?.ready && !editorialDraft && message === 'actionFailed' && onEditorialDraft
          && <button type="button" className="studio-button" disabled={editorBusy || busy || active || dirty || conflict}
            onClick={() => void onEditorialDraft(draftJob.id).then(setMessage)}>{labels.retryDraft}</button>}
        {shownEditorialDiff && <section className="studio-inset studio-stack" aria-labelledby="editorial-draft-changes">
          <h4 id="editorial-draft-changes">{labels.draftChanges}</h4>
          <p>{shownEditorialDiff.hunks.length ? labels.draftChangesHelp : emptyEditorialMessage}</p>
          <div role="status" aria-atomic="true">
            {editorialFeedback && <p className="studio-feedback">{labels[message]}</p>}
          </div>
          {shownEditorialDiff.deferredCount > 0 && <p role="status">{labels.deferEditorial}</p>}
          {shownEditorialDiff.hunks.length > 0 && <>
            {!canUndoShownDiff && !active && !editorBusy && <p>{labels.editedAfterReview}</p>}
            <ol className="studio-findings">
              {shownEditorialDiff.hunks.map(hunk => {
                const reverted = shownEditorialDiff.revertedIds.includes(hunk.id);
                return <li key={hunk.id}>
                  {reverted && <p role="status">{labels.reverted}</p>}
                  <p>{labels.before}</p><pre className="studio-plain-preview">{reverted ? <span lang={revision.locale}>{hunk.before}</span> : <del lang={revision.locale}>{hunk.before}</del>}</pre>
                  <p>{labels.after}</p><pre className="studio-plain-preview">{hunk.after ? reverted ? <del lang={revision.locale}>{hunk.after}</del> : <ins lang={revision.locale}>{hunk.after}</ins> : labels.removed}</pre>
                  <button type="button" className="studio-button" disabled={!canUndoShownDiff || busy || active || conflict}
                    onClick={() => void updateEditorial(hunk.id)}>{reverted ? labels.restoreHunk : labels.revertHunk}</button>
                </li>;
              })}
            </ol>
            <button type="button" className="studio-button" disabled={!canUndoShownDiff || busy || active || conflict
              || shownEditorialDiff.revertedIds.length === shownEditorialDiff.hunks.length}
              onClick={() => void updateEditorial(null)}>{labels.revertAll}</button>
          </>}
        </section>}
        {manualEditorial.length > 0 && <ol className="studio-findings">{manualEditorial.map(finding => <li key={finding.id}>
          <p>{finding.editorialCategory ? labels[finding.editorialCategory] : labels.suggestion}</p>
          <blockquote lang={revision.locale}>{finding.quote}</blockquote>
          <p lang={revision.locale}>{finding.explanation}</p>
          <p>{finding.suggestion === '' ? labels.removeSuggestion : <>{labels.suggestion}: <span lang={revision.locale}>{finding.suggestion}</span></>}</p>
          {finding.decision === 'accepted' ? <p className="studio-meta">{labels.applied}</p>
            : finding.decision === null && <label className="studio-check">
              <input type="checkbox" checked={selected.has(finding.id)} disabled={busy || editorBusy || active}
                onChange={(event) => {
                  const checked = event.target.checked;
                  setSelected(current => {
                    const next = new Set(current);
                    if (checked) next.add(finding.id); else next.delete(finding.id);
                    return next;
                  });
                  setShowDiff(false);
                }} /> <span>{labels.select} <span lang={revision.locale}>{finding.quote}</span></span>
            </label>}
        </li>)}</ol>}
        {editorialSelection && editActions}
      </section>

      <section className="studio-stack studio-panel-divider" aria-labelledby="factual-phase-title">
        <h3 id="factual-phase-title">{labels.factCheck}</h3>
      {state?.searchEnabled && <details className="studio-inset studio-history-details">
        <summary>{labels.factualOptions}</summary>
        <div className="studio-stack">
          <p id={sourceHelpId}>{labels.sourceHelp}</p>
          <div className="studio-field">
            <label htmlFor={sourceFieldId}>{labels.sources}</label>
            <textarea id={sourceFieldId} aria-describedby={[sourceHelpId, sourceFieldId + '-formats', sourceFieldId + '-count', sourceError && sourceFieldId + '-error'].filter(Boolean).join(' ')}
              aria-invalid={Boolean(sourceError)} className="studio-control"
              value={sourceHints} rows={3} maxLength={1056} onChange={event => setSourceHints(event.target.value)}
              disabled={busy || active || editorMutationBusy} />
            <p id={sourceFieldId + '-formats'} className="studio-meta">{labels.sourceExamples}</p>
            <p id={sourceFieldId + '-count'} className="studio-meta" role="status">{labels.sourceCount(sourceStatus.count)}</p>
            {sourceError && <p id={sourceFieldId + '-error'} className="studio-feedback" role="status">{sourceError}</p>}
          </div>
          <label className="studio-check">
            <input type="checkbox" checked={recheck} onChange={event => setRecheck(event.target.checked)}
              disabled={busy || active || editorMutationBusy} />
            <span>{labels.recheck}</span>
          </label>
        </div>
      </details>}
        {(!checks.length || (state?.phases.factual && factualPhaseStatus !== 'not_started')) && <p className="studio-meta" role="status">{!state ? labels.factStatusUnavailable
          : factualPhaseStatus === 'not_started' && state.priorResults?.factual ? labels.factualFromPrevious
          : factualPhaseStatus !== 'completed' ? labels[factualPhaseStatus]
          : !factual.length && !prior.length && !scoped.length ? labels.noClaims
          : labels.limitedCoverage}
          {journey.factual.result === 'previous' && journey.factual.origin?.revisionId === revision.id ? ' · ' + labels.earlierRound : ''}</p>}
        {dirty && state?.factualStatus === 'completed' && <p className="studio-meta">{labels.factsAboutCheckpoint}</p>}
        {checks.map(check => <p key={check.id} className="studio-meta" role="status">
          {labels.claimOnly} · {labels[check.recheckStatus]}{check.suggestion && <> · <span lang={revision.locale}>{check.suggestion}</span></>}
        </p>)}
        {state?.observedSearch && <p className="studio-meta">{labels.searchObserved}</p>}
        {state?.priorResults?.factual && state.factualStatus !== 'completed' && <PreviousPhase
          key={state.priorResults.factual.jobId} revision={revision} phase="factual"
          title={previousTitle('factual', state.priorResults.factual.revisionId)} />}
        {needsAttention.some(finding => finding.outcome === 'insufficient') && <p className="studio-meta">{labels.optionalFactNotice}</p>}
        {needsAttention.length > 0 && <ol className="studio-findings">{needsAttention.map(finding => <li key={finding.id}>
          <p>{finding.outcome ? labels[finding.outcome] : labels.inconclusive}</p>
          <blockquote lang={revision.locale}>{finding.quote}</blockquote>
          <p lang={revision.locale}>{finding.explanation}</p>
          <EvidenceList finding={finding} />
          {correction(finding, true)}
        </li>)}</ol>}
        {supported.length > 0 && <details className="studio-inset">
          <summary>{labels.supportedClaims} ({supported.length})</summary>
          <ol className="studio-findings">{supported.map(finding => <li key={finding.id}>
            <blockquote lang={revision.locale}>{finding.quote}</blockquote>
            <p lang={revision.locale}>{finding.explanation}</p>
            <EvidenceList finding={finding} />
          </li>)}</ol>
        </details>}
        {prior.length > 0 && <details className="studio-inset" open={prior.some(f => f.outcome !== 'supported') || undefined}>
          <summary>{labels.priorResults} ({prior.length})</summary>
          <p className="studio-meta">{labels.priorNotice}</p>
          <ol className="studio-findings">{prior.map(finding => <li key={finding.id}>
            <p>{labels[finding.outcome]}{finding.contextChanged && ' · ' + labels.contextChanged}</p>
            <blockquote lang={revision.locale}>{finding.quote}</blockquote><p lang={revision.locale}>{finding.explanation}</p>
            <EvidenceList finding={finding} />
            {!finding.contextChanged && correction(finding, false)}
          </li>)}</ol>
        </details>}
        {!editorialSelection && edits.length > 0 && editActions}
      </section>
      {legacy.length > 0 && <div className="studio-stack studio-panel-divider">
        <h3>{labels.legacy}</h3>
        <ul className="studio-findings">{legacy.map(finding => <li key={finding.id}>
          <blockquote lang={revision.locale}>{finding.quote}</blockquote><p lang={revision.locale}>{finding.explanation}</p><EvidenceList finding={finding} />
        </li>)}</ul>
      </div>}
      {historical.length > 0 && <details className="studio-panel-divider">
        <summary>{labels.older}</summary>
        <ul className="studio-findings">{historical.map(finding => <li key={finding.id}>
          <blockquote lang={revision.locale}>{finding.quote}</blockquote><p lang={revision.locale}>{finding.explanation}</p><EvidenceList finding={finding} />
        </li>)}</ul>
      </details>}
    </section>
    <section className="studio-flow" aria-labelledby="publish-heading" hidden={step !== 'publish'}>
      <h2 id="publish-heading" tabIndex={-1}>{labels.publishHeading}</h2>
      {((!publication && active) || waitingForEditorialDraft) && <div className="studio-feedback">
        <p role="status">{waitingForEditorialDraft ? labels.applyingDraft : labels.ongoing}</p>
        {onReviewStep && <button type="button" className="studio-button" onClick={goToReview}>{labels.followReview}</button>}
      </div>}
      {publication && <ApprovalPanel previewVersion={revisionNumber?.(publication.id) ?? null} preview={publication} publishDisabled={editorBusy || busy || refreshing || awaitingEditorialDraft}
        justPublished={currentConfirmation?.id === publication.id && currentConfirmation.lifecycleToken === publication.lifecycleToken}
        reviewActive={active} onReviewStep={onReviewStep ? goToReview : undefined} checks={checks} dirty={dirty} conflict={conflict} onPublicationConfirmed={confirmPublication}
        onPublicationChange={onPublicationChange} onFindingsChange={refreshPublication} />}
      {!publication && currentConfirmation && <ConfirmedPublicationStatus publication={currentConfirmation} />}
      {(snapshot === 'loading' || (refreshing && !publication)) && <p className="studio-meta" role="status">{labels.loadingPublication}</p>}
      {snapshot !== 'loading' && !refreshing && !publication && <div className="studio-feedback"><p role="status">{labels.syncFailed}</p>
        <button className="studio-button" type="button" onClick={() => void refreshPublication()}>{labels.refresh}</button>
      </div>}
    </section>
  </>;
}
