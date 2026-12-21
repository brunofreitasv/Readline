'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useInterfaceLocale } from '@/features/interface-language/provider';
import { formatStudioTime } from '@/lib/studio-time';
import type { DistributionEvent } from '@/features/distribution/types';
import { distributionRefreshEvent, readArticleDistributionShared } from '@/features/distribution/article-panel';
import { readStudioDiagnosticsAction } from './studio-actions';
import { activeDiagnosticError, currentDiagnosticEventId, formatDiagnosticRetry, groupReviewDiagnostics, summarizeDiagnosticRun, timelineCopy } from './studio-copy';
import { diagnosticCodeLabel, diagnosticStageLabel, isKnownDiagnosticCode } from './studio-labels';
import type { DiagnosticsInput, StudioDiagnostic } from './studio-read';

type DiagnosticScope = DiagnosticsInput['scope'];

export function ArticleDiagnostics({ articleId, step }: { articleId: string; step: 'review' | 'publish' }) {
  const t = timelineCopy(useInterfaceLocale());
  const [open, setOpen] = useState(false);
  const [refresh, setRefresh] = useState(0);
  return <details id={step === 'review' ? 'article-diagnostics' : 'article-publishing-diagnostics'}
    className="studio-panel studio-history-details" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{step === 'review' ? t.reviewTitle : t.publishTitle}</summary>
    {open && <div className="studio-flow">
      {step === 'review' ? <div className="studio-stack">
        <DiagnosticList articleId={articleId} scope="review" events={[]} />
      </div> : <>
        <section className="studio-stack" aria-label={t.blog}>
          <h3>{t.blog}</h3>
          <DiagnosticList articleId={articleId} scope="publication" events={[]} refresh={refresh} />
        </section>
        <section className="studio-stack studio-panel-divider" aria-label={t.distribution}>
          <h3>{t.distribution}</h3>
          <DistributionDiagnostics articleId={articleId} refresh={refresh} />
        </section>
        <div><button className="studio-button" type="button" onClick={() => {
          setRefresh(value => value + 1);
          window.dispatchEvent(new CustomEvent(distributionRefreshEvent, { detail: articleId }));
        }}>{t.retry}</button></div>
      </>}
    </div>}
  </details>;
}

function DistributionDiagnostics({ articleId, refresh }: { articleId: string; refresh: number }) {
  const t = timelineCopy(useInterfaceLocale());
  const [events, setEvents] = useState<DistributionEvent[] | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    let active = true;
    void readArticleDistributionShared(articleId, refresh > 0).then(result => {
      if (!active) return;
      if (result.ok) { setEvents(result.distribution.events); setError(false); }
      else setError(true);
    }).catch(() => { if (active) setError(true); });
    return () => { active = false; };
  }, [articleId, refresh]);
  return <>
    {error && <p className="studio-feedback" role="status">{t.error}</p>}
    {!events && !error && <p className="studio-meta" role="status">{t.loading}</p>}
    {events && <DiagnosticList articleId={articleId} scope="distribution" events={events} refresh={refresh} />}
  </>;
}

function DiagnosticList({ articleId, scope, events, refresh = 0 }: { articleId: string; scope: DiagnosticScope; events: DistributionEvent[]; refresh?: number }) {
  const locale = useInterfaceLocale();
  const t = timelineCopy(locale);
  const [rows, setRows] = useState<StudioDiagnostic[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [more, setMore] = useState(false);
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(false);
  const [copyState, setCopyState] = useState<{ id: string; copied: boolean } | null>(null);
  const [eventId, setEventId] = useState(() => currentDiagnosticEventId(events));
  const selectedEventId = (events.some(event => event.eventId === eventId) ? eventId : null) || currentDiagnosticEventId(events) || events[0]?.eventId || '';

  async function copyId(id: string) {
    try {
      await navigator.clipboard.writeText(id);
      setCopyState({ id, copied: true });
    } catch {
      setCopyState({ id, copied: false });
    }
  }
  const busy = useRef(false);
  const generation = useRef(0);
  const first = summarizeDiagnosticRun(rows);
  const activeError = activeDiagnosticError(rows);

  const load = useCallback(async (cursor?: StudioDiagnostic) => {
    if (scope === 'distribution' && !selectedEventId) { setRows([]); setLoaded(true); setMore(false); setError(false); return; }
    if (busy.current && cursor) return;
    busy.current = true;
    const request = ++generation.current;
    setLoading(true);
    setError(false);
    try {
      const result = await readStudioDiagnosticsAction({
        articleId, scope, eventId: scope === 'distribution' && selectedEventId ? selectedEventId : undefined,
        before: cursor ? { at: cursor.createdAt, id: cursor.diagnosticId } : undefined,
      });
      if (!result.ok) throw new Error();
      if (request !== generation.current) return;
      setRows(previous => cursor ? [...previous, ...result.rows] : result.rows);
      setMore(result.hasMore);
      setLoaded(true);
    } catch {
      if (request === generation.current) setError(true);
    } finally {
      if (request === generation.current) { busy.current = false; setLoading(false); }
    }
  }, [articleId, selectedEventId, scope]);

  useEffect(() => {
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
  }, [load, refresh]);

  function renderRows(items: StudioDiagnostic[]) {
    return <ol className="studio-distribution-list">{items.map(row => {
      const title = <><strong>{diagnosticStageLabel(row.stage, locale)}</strong> · {t.outcomes[row.outcome]}</>;
      const metadata = <><p>{diagnosticCodeLabel(row.code, locale)}</p>
        <p className="studio-meta"><time dateTime={row.createdAt}>{formatStudioTime(row.createdAt, locale)}</time>
          {row.attempt !== null && <> · {t.attempt} {row.attempt}</>}
          {scope !== 'review' && row.revisionId && <> · {t.revision} <code title={row.revisionId}>{row.revisionId.slice(0, 8)}</code></>}
          {row.publicationVersion !== undefined ? <> · {t.publication} {row.publicationVersion}</>
            : row.eventId && <> · {t.publication} <code>{row.eventId.slice(0, 8)}</code></>}
          {row.channelName ? <> · {row.channelName}</>
            : row.channelId && <> · {t.channel} <code>{row.channelId.slice(0, 8)}</code></>}
        </p>
        {(row.nextRetryAt || row.outcome !== 'ok') && <p className="studio-meta">
          {row.nextRetryAt ? <>{t.next}: <time dateTime={row.nextRetryAt}>{formatDiagnosticRetry(row.nextRetryAt, locale)}</time></>
            : formatDiagnosticRetry(null, locale)}
        </p>}
        {isKnownDiagnosticCode(row.code) && <p className="studio-meta"><code>{row.code}</code></p>}
        <p className="studio-diagnostic-id studio-meta">
          <span>ID <code title={row.diagnosticId}>{row.diagnosticId.slice(0, 8)}</code></span>
          <button className="studio-button" type="button" onClick={() => void copyId(row.diagnosticId)}>
            {copyState?.id === row.diagnosticId && copyState.copied ? t.copied : t.copy}
          </button>
        </p>
        {copyState?.id === row.diagnosticId && !copyState.copied && <p className="studio-meta" role="status">
          {t.copyFallback} <code>{row.diagnosticId}</code>
        </p>}</>;
      return <li className="studio-inset" key={row.diagnosticId}>
        {scope === 'review' ? <><p>{title}</p>{metadata}</> : <details className="studio-history-details">
          <summary>{title} · <time dateTime={row.createdAt}>{formatStudioTime(row.createdAt, locale)}</time></summary>
          <div className="studio-stack">{metadata}</div>
        </details>}
      </li>;
    })}</ol>;
  }

  return <>
    {first && <p className="studio-meta">{activeError ? t.status : t.latest}: {diagnosticStageLabel(first.stage, locale)} · {t.outcomes[first.outcome]}</p>}
    {scope === 'distribution' && events.length > 0 && <label className="studio-field"><span className="studio-meta">{t.publication}</span>
      <select className="studio-control" value={selectedEventId} onChange={event => {
        generation.current++; busy.current = false;
        setRows([]); setLoaded(false); setMore(false); setError(false); setLoading(false);
        setEventId(event.currentTarget.value);
      }}>
        {events.map(item => <option key={item.eventId} value={item.eventId}>{t.publication} {item.publicationVersion}</option>)}
      </select></label>}
    {loading && <p className="studio-meta" role="status">{t.loading}</p>}
    {error && <p className="studio-feedback" role="status">{t.error}</p>}
    {loaded && !rows.length && !error && <p className="studio-meta">{t.empty}</p>}
    {rows.length > 0 && (scope === 'review' ? groupReviewDiagnostics(rows).map(({ revisionId, rows: groupRows }) =>
      <details className="studio-inset studio-history-details" key={revisionId ?? 'unknown'}>
        <summary>{revisionId ? <>{t.revision} <code title={revisionId}>{revisionId.slice(0, 8)}</code></> : t.unknownRevision}</summary>
        {renderRows(groupRows)}
      </details>) : renderRows(rows))}
    {!loading && more && <button className="studio-button" type="button" onClick={() => void load(rows.at(-1))}>{t.more}</button>}
    {scope === 'review' && (loaded || error || loading && rows.length > 0) && <button className="studio-button" type="button"
      aria-disabled={loading || undefined} onClick={() => { if (!loading) void load(); }}>{t.retry}</button>}
  </>;
}
