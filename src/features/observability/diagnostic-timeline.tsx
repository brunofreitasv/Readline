'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useInterfaceLocale } from '@/features/interface-language/provider';
import { formatStudioTime } from '@/lib/studio-time';
import type { DistributionEvent } from '@/features/distribution/types';
import { readArticleDistributionShared } from '@/features/distribution/article-panel';
import { readStudioDiagnosticsAction } from './studio-actions';
import { activeDiagnosticError, currentDiagnosticEventId, formatDiagnosticRetry, summarizeDiagnosticRun, timelineCopy } from './studio-copy';
import { diagnosticCodeLabel, diagnosticStageLabel, isKnownDiagnosticCode } from './studio-labels';
import type { DiagnosticsInput, StudioDiagnostic } from './studio-read';

type DiagnosticScope = DiagnosticsInput['scope'];

export function ArticleDiagnostics({ articleId, events: suppliedEvents }: { articleId: string; events?: DistributionEvent[] }) {
  const t = timelineCopy(useInterfaceLocale());
  const [open, setOpen] = useState(false);
  const [scope, setScope] = useState<DiagnosticScope>('editorial');
  const [readEvents, setReadEvents] = useState<DistributionEvent[]>([]);
  useEffect(() => {
    if (suppliedEvents || !open) return;
    let active = true;
    void readArticleDistributionShared(articleId).then(result => {
      if (active && result.ok) setReadEvents(result.distribution.events);
    });
    return () => { active = false; };
  }, [articleId, open, suppliedEvents]);
  const events = suppliedEvents ?? readEvents;
  return <details id="article-diagnostics" className="studio-panel studio-history-details" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{t.title}</summary>
    {open && <div className="studio-stack">
      <label className="studio-field">
        <span className="studio-meta">{t.filter}</span>
        <select className="studio-control" value={scope} onChange={event => setScope(event.currentTarget.value === 'distribution' ? 'distribution' : 'editorial')}>
          <option value="editorial">{t.editorial}</option>
          <option value="distribution">{t.distribution}</option>
        </select>
      </label>
      <DiagnosticList key={scope} articleId={articleId} scope={scope} events={events} />
    </div>}
  </details>;
}

function DiagnosticList({ articleId, scope, events }: { articleId: string; scope: DiagnosticScope; events: DistributionEvent[] }) {
  const locale = useInterfaceLocale();
  const t = timelineCopy(locale);
  const [rows, setRows] = useState<StudioDiagnostic[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [more, setMore] = useState(false);
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(false);
  const [copyState, setCopyState] = useState<{ id: string; copied: boolean } | null>(null);
  const [eventId, setEventId] = useState(() => currentDiagnosticEventId(events));
  const selectedEventId = eventId || currentDiagnosticEventId(events);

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
    if (busy.current) return;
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
  }, [load]);

  return <>
    {first && <p className="studio-meta">{activeError ? t.status : t.latest}: {diagnosticStageLabel(first.stage, locale)} · {t.outcomes[first.outcome]}</p>}
    {scope === 'distribution' && <label className="studio-field"><span className="studio-meta">{t.publication}</span>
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
    {rows.length > 0 && <ol className="studio-distribution-list">{rows.map(row => <li className="studio-inset" key={row.diagnosticId}>
      <p><strong>{diagnosticStageLabel(row.stage, locale)}</strong> · {t.outcomes[row.outcome]}</p>
      <p>{diagnosticCodeLabel(row.code, locale)}</p>
      <p className="studio-meta"><time dateTime={row.createdAt}>{formatStudioTime(row.createdAt, locale)}</time>
        {row.attempt !== null && <> · {t.attempt} {row.attempt}</>}
        {row.revisionId && <> · {t.revision} <code title={row.revisionId}>{row.revisionId.slice(0, 8)}</code></>}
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
      </p>}
    </li>)}</ol>}
    {!loading && more && <button className="studio-button" type="button" onClick={() => void load(rows.at(-1))}>{t.more}</button>}
    {!loading && (loaded || error) && <button className="studio-button" type="button" onClick={() => void load()}>{t.retry}</button>}
  </>;
}
