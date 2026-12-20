'use client';

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { diagnosticCodeLabel, isKnownDiagnosticCode } from '@/features/observability/studio-labels';
import { useInterfaceLocale } from '@/features/interface-language/provider';
import { EvidenceList } from './review-evidence';
import { copy } from './review-copy';
import type { Revision } from '@/features/articles/types';
import { ApprovalPanel, ConfirmedPublicationStatus, type ConfirmedPublication } from '@/features/publishing/approval-panel';
import { publicationPreviewAction } from '@/features/publishing/actions';
import type { PublicationPreview } from '@/features/publishing/service';
import { applyReviewSuggestionsAction, cancelReviewAction, loadReviewAction, requestReviewAction, retryPhaseAction, recheckClaimAction } from './review-actions';
import { applyEditorialEdits, reviewEditPreview } from './review';
import { claimRechecks, withoutSupersededFindings } from './review-continuity';
import { isCurrentReviewFinding, type ReviewPhase } from './review-attempts';
import { coherentReviewSnapshot, editorialSnapshotKey } from './editorial-snapshot';
import type { EditorStep } from '@/features/articles/studio-steps';
import { publishGate } from '@/features/publishing/publish-gate';

type Props = {
  revision: Revision; editorBusy: boolean; onRevision: (revision: Revision) => void;
  onApplyingChange: (applying: boolean) => void;
  onPublicationChange: () => void;
  revisionNumber?: (id: string) => number | null;
  onPublicationVersion?: (revisionId: string | null) => void;
  step?: EditorStep;
  dirty?: boolean; conflict?: boolean; focusAppliedResult?: boolean;
};
type ReviewState = Awaited<ReturnType<typeof loadReviewAction>>;
type Finding = ReviewState['findings'][number];
type Snapshot = { state: ReviewState; publication: PublicationPreview | null } | 'loading' | 'error';

export function ReviewPanel({ revision, editorBusy, onRevision, onApplyingChange, onPublicationChange, onPublicationVersion, revisionNumber, step = 'review', dirty = false, conflict = false, focusAppliedResult = false }: Props) {
  const locale = useInterfaceLocale();
  const labels = copy[locale];
  const [snapshot, setSnapshot] = useState<Snapshot>('loading');
  const [refreshing, setRefreshing] = useState(false);
  const [confirmed, setConfirmed] = useState<ConfirmedPublication | null>(null);
  const state = typeof snapshot === 'object' ? snapshot.state : null;
  const publication = typeof snapshot === 'object' ? snapshot.publication : null;
  const [message, setMessage] = useState<Exclude<keyof typeof labels, 'reviewedVersion'> | ''>('');
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [showDiff, setShowDiff] = useState(false);
  const sourceFieldId = useId();
  const sourceHelpId = sourceFieldId + '-help';
  const [sourceHints, setSourceHints] = useState('');
  const [recheck, setRecheck] = useState(false);
  const request = useRef(0);
  const previousKey = useRef<string | null>(null);
  const activeJobId = state?.active ? state.job?.id : null;
  const active = Boolean(state?.active);
  const failureCode = state?.job?.status === 'failed' ? state.job.errorCode : null;
  const draftGate = publishGate({ conflict, dirty, active: editorBusy || busy || active, pending: false, live: false });

  const refresh = useCallback(async () => {
    const version = ++request.current;
    setRefreshing(true);
    const [review, preview] = await Promise.allSettled([loadReviewAction(revision.id), publicationPreviewAction(revision.id)]);
    if (version !== request.current) return;
    const details = review.status === 'fulfilled' ? review.value : null;
    const candidate = preview.status === 'fulfilled' && preview.value.ok ? preview.value.preview : null;
    const ready = details && candidate && candidate.id === revision.id && candidate.hash === revision.hash
      && coherentReviewSnapshot(details, candidate);
    const nextKey = ready ? editorialSnapshotKey(candidate) : null;
    if (!ready || previousKey.current !== nextKey) {
      setSelected(new Set());
      setShowDiff(false);
    }
    previousKey.current = nextKey;
    setSnapshot(details ? { state: details, publication: ready ? candidate : null } : 'error');
    if (ready) {
      setConfirmed(current => current?.lifecycleToken === candidate.lifecycleToken ? current : null);
      onPublicationVersion?.(candidate.publishedRevisionId);
    }
    setRefreshing(false);
  }, [revision.id, revision.hash, onPublicationVersion]);

  useEffect(() => {
    const timer = window.setTimeout(() => void refresh(), 0);
    return () => { window.clearTimeout(timer); request.current += 1; };
  }, [refresh]);
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => void refresh(), 5000);
    return () => window.clearInterval(timer);
  }, [active, refresh]);

  function confirmPublication(result: ConfirmedPublication | null) {
    setConfirmed(result);
    onPublicationVersion?.(result?.id ?? null);
  }

  const currentConfirmation = confirmed?.articleId === revision.articleId ? confirmed : null;
  const continuity = state?.continuity ?? [];
  const current = withoutSupersededFindings(
    state?.findings.filter(finding => isCurrentReviewFinding(finding, state.results)) ?? [], continuity);
  const editorial = current.filter(({ phase }) => phase === 'editorial');
  const factual = current.filter(({ phase }) => phase === 'factual');
  const scoped = continuity.filter(finding => finding.claimScoped && finding.sourceRevisionId === revision.id);
  const prior = continuity.filter(finding => !scoped.includes(finding));
  const applied = state?.appliedEdits ?? [];
  const appliedHeading = useRef<HTMLHeadingElement>(null);
  const didFocusAppliedResult = useRef(false);
  const hasAppliedEdits = applied.length > 0;
  useEffect(() => {
    if (!focusAppliedResult || !hasAppliedEdits || didFocusAppliedResult.current) return;
    didFocusAppliedResult.current = true;
    if (step !== 'review') return;
    // Applying edits replaces the old revision (and the button that held focus).
    const heading = appliedHeading.current;
    heading?.focus({ preventScroll: true });
    heading?.scrollIntoView({ block: 'nearest', behavior: 'instant' });
  }, [focusAppliedResult, hasAppliedEdits, step]);
  const checks = claimRechecks(applied);
  const appliedSourceVersion = applied[0] ? revisionNumber?.(applied[0].sourceRevisionId) : null;
  const legacy = current.filter(({ phase }) => phase === null);
  const displayedIds = new Set([...current, ...continuity.filter(finding => finding.claimScoped)].map(finding => finding.id));
  const historical = state?.findings.filter(finding => !displayedIds.has(finding.id)) ?? [];
  const edits = [...editorial, ...factual, ...scoped].filter(f => f.decision === null && selected.has(f.id) && typeof f.suggestion === 'string')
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
      await refresh();
    } catch (error) {
      const code = error instanceof Error ? error.message : '';
      setMessage(code === 'REVISION_RELOAD_FAILED' ? 'reloadFailed'
        : code === 'INVALID_REVIEW_OPTIONS' ? 'invalidOptions'
        : code === 'REVIEW_SEARCH_DISABLED' ? 'searchDisabled'
        : code === 'REVIEW_ACTIVE' ? 'reviewActive'
        : code === 'STALE' || code === 'INVALID_SELECTION' ? 'conflict'
        : 'actionFailed');
      await refresh();
    } finally {
      setBusy(false);
    }
  }

  function phaseStatus(phase: ReviewPhase) {
    const displayStatus = phase === 'editorial' ? state?.editorialStatus : state?.factualStatus;
    const status = state?.phases[phase]?.status;
    if (displayStatus === 'pending' && (status === 'queued' || status === 'running')) return status;
    return displayStatus ?? 'not_started';
  }

  const factualPhaseStatus = phaseStatus('factual');

  function retryButton(phase: ReviewPhase) {
    const ref = state?.phases[phase];
    if (!ref || !ref.generation || !state.enabled || (phase === 'factual' && !state.searchEnabled)
      || ref.status === 'not_started' || ref.status === 'queued' || ref.status === 'running') return null;
    return <button type="button" className="studio-button" disabled={busy || editorBusy || active || refreshing || dirty || conflict}
      onClick={() => void perform(async () => { await retryPhaseAction(revision.id, phase, ref.generation); })}>
      {phase === 'editorial' ? labels.retryEditorial : labels.retryFactual}
    </button>;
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
          <input type="checkbox" checked={selected.has(finding.id)} disabled={busy || editorBusy || active || refreshing || dirty || conflict}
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
      {state?.searchEnabled && <details className="studio-inset studio-history-details">
        <summary>{labels.factualOptions}</summary>
        <div className="studio-stack">
          <p id={sourceHelpId}>{labels.sourceHelp}</p>
          <div className="studio-field">
            <label htmlFor={sourceFieldId}>{labels.sources}</label>
            <textarea id={sourceFieldId} aria-describedby={sourceHelpId} className="studio-control"
              value={sourceHints} rows={3} maxLength={1056} onChange={event => setSourceHints(event.target.value)}
              disabled={busy || active || editorBusy || refreshing} />
          </div>
          <label className="studio-check">
            <input type="checkbox" checked={recheck} onChange={event => setRecheck(event.target.checked)}
              disabled={busy || active || editorBusy || refreshing} />
            <span>{labels.recheck}</span>
          </label>
        </div>
      </details>}
      <div className="studio-actions">
        <button className="studio-button" type="button" disabled={draftGate !== 'ready' || refreshing || !state?.enabled}
          onClick={() => void perform(async () => {
            const result = await requestReviewAction(revision.id, { sources: sourceHints, recheck });
            if (!result.ok) throw new Error(result.code);
            setSelected(new Set());
            setShowDiff(false);
            setSourceHints('');
            setRecheck(false);
          })}>{labels.request}</button>
        {activeJobId && <button className="studio-button" type="button" disabled={busy || refreshing}
          onClick={() => void perform(() => cancelReviewAction(activeJobId))}>{labels.cancel}</button>}
      </div>
      {active && <p className="studio-feedback" role="status">{labels.ongoing}</p>}
      {message && <p className="studio-feedback" role="status">{labels[message]}</p>}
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

      <div className="studio-stack studio-panel-divider">
        <h3>{labels.editorialReview}</h3>
        <p className="studio-meta" role="status">{state ? labels[phaseStatus('editorial')] : labels.reviewUnavailable}
          {state?.editorialStatus === 'completed' && !editorial.length ? ' · ' + labels.noSuggestions : ''}</p>
        {retryButton('editorial')}
        {editorial.length > 0 && <ol className="studio-findings">{editorial.map(finding => <li key={finding.id}>
          <p>{finding.editorialCategory ? labels[finding.editorialCategory] : labels.suggestion}</p>
          <blockquote lang={revision.locale}>{finding.quote}</blockquote>
          <p lang={revision.locale}>{finding.explanation}</p>
          <p>{finding.suggestion === '' ? labels.removeSuggestion : <>{labels.suggestion}: <span lang={revision.locale}>{finding.suggestion}</span></>}</p>
          {finding.decision === 'accepted' ? <p className="studio-meta">{labels.applied}</p>
            : finding.decision === null && <label className="studio-check">
              <input type="checkbox" checked={selected.has(finding.id)} disabled={busy || editorBusy || active || refreshing}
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
      </div>

      <div className="studio-stack studio-panel-divider">
        <h3>{labels.factCheck}</h3>
        {(!checks.length || (state?.phases.factual && factualPhaseStatus !== 'not_started')) && <p className="studio-meta" role="status">{!state ? labels.factStatusUnavailable
          : state.factualStatus !== 'completed' ? labels[factualPhaseStatus]
          : !factual.length && !prior.length && !scoped.length ? labels.noClaims
          : labels.limitedCoverage}</p>}
        {checks.map(check => <p key={check.id} className="studio-meta" role="status">
          {labels.claimOnly} · {labels[check.recheckStatus]}{check.suggestion && <> · <span lang={revision.locale}>{check.suggestion}</span></>}
        </p>)}
        {state?.observedSearch && <p className="studio-meta">{labels.searchObserved}</p>}
        {retryButton('factual')}
        {factual.length + scoped.length > 0 && <ol className="studio-findings">{[...factual, ...scoped].map(finding => <li key={finding.id}>
          <p>{finding.outcome ? labels[finding.outcome] : labels.inconclusive}</p>
          <blockquote lang={revision.locale}>{finding.quote}</blockquote>
          <p lang={revision.locale}>{finding.explanation}</p>
          <EvidenceList finding={finding} />
          {correction(finding, true)}
        </li>)}</ol>}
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
      </div>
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
      {publication && <ApprovalPanel preview={publication} publishDisabled={editorBusy || busy || refreshing}
        justPublished={currentConfirmation?.id === publication.id && currentConfirmation.lifecycleToken === publication.lifecycleToken}
        reviewActive={active} checks={checks} dirty={dirty} conflict={conflict} onPublicationConfirmed={confirmPublication}
        onPublicationChange={onPublicationChange} onFindingsChange={refresh} />}
      {!publication && currentConfirmation && <ConfirmedPublicationStatus publication={currentConfirmation} />}
      {snapshot === 'loading' && <p className="studio-meta" role="status">{labels.loadingPublication}</p>}
      {snapshot !== 'loading' && !publication && <div className="studio-feedback"><p role="status">{labels.syncFailed}</p>
        <button className="studio-button" type="button" disabled={refreshing} onClick={() => void refresh()}>{labels.refresh}</button>
      </div>}
    </section>
  </>;
}
