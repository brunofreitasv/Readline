'use client';

import { useRef, useState } from 'react';
import { useInterfaceLocale } from '@/features/interface-language/provider';
import { readStudioDiagnosticsAction } from './studio-actions';
import { formatDiagnosticRetry, formatDiagnosticTime, summarizeDiagnosticRun, timelineCopy } from './studio-copy';
import { diagnosticCodeLabel, diagnosticStageLabel, isKnownDiagnosticCode } from './studio-labels';
import type { DiagnosticsInput, StudioDiagnostic } from './studio-read';

export function DiagnosticTimeline({ filter, channelNames }: {
  filter: Omit<DiagnosticsInput, 'before'>;
  channelNames?: Readonly<Record<string, string>>;
}) {
  const locale = useInterfaceLocale();
  const t = timelineCopy(locale);
  const [rows, setRows] = useState<StudioDiagnostic[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [more, setMore] = useState(false);
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const busy = useRef(false);
  const first = summarizeDiagnosticRun(rows);

  async function load(append = false) {
    if (busy.current) return;
    busy.current = true;
    setLoading(true);
    setError(false);
    const cursor = append ? rows.at(-1) : undefined;
    try {
      const result = await readStudioDiagnosticsAction({
        ...filter, before: cursor ? { at: cursor.createdAt, id: cursor.diagnosticId } : undefined,
      });
      if (!result.ok) throw new Error();
      setRows(previous => append ? [...previous, ...result.rows] : result.rows);
      setMore(result.hasMore);
      setLoaded(true);
    } catch {
      setError(true);
    } finally {
      busy.current = false;
      setLoading(false);
    }
  }

  return <details className="studio-panel-divider" onToggle={event => {
    if (event.currentTarget.open && !loaded && !error) void load();
  }}>
    <summary>{t.title}</summary>
    {first && <p className="studio-meta">{t.status}: {diagnosticStageLabel(first.stage, locale)} · {t.outcomes[first.outcome]}</p>}
    {loading && <p className="studio-meta" role="status">{t.loading}</p>}
    {error && <p className="studio-feedback" role="status">{t.error}</p>}
    {loaded && !rows.length && !error && <p className="studio-meta">{t.empty}</p>}
    {rows.length > 0 && <ol className="studio-distribution-list">{rows.map(row => <li className="studio-inset" key={row.diagnosticId}>
      <p><strong>{diagnosticStageLabel(row.stage, locale)}</strong> · {t.outcomes[row.outcome]}</p>
      <p>{diagnosticCodeLabel(row.code, locale)}</p>
      <p className="studio-meta"><time dateTime={row.createdAt}>{formatDiagnosticTime(row.createdAt, locale)}</time>
        {row.attempt !== null && <> · {t.attempt} {row.attempt}</>}
        {row.revisionId && <> · {t.revision} <code title={row.revisionId}>{row.revisionId.slice(0, 8)}</code></>}
        {row.channelId && channelNames && Object.hasOwn(channelNames, row.channelId) && <> · {channelNames[row.channelId]}</>}
      </p>
      {(row.nextRetryAt || row.outcome !== 'ok') && <p className="studio-meta">
        {row.nextRetryAt ? <>{t.next}: <time dateTime={row.nextRetryAt}>{formatDiagnosticRetry(row.nextRetryAt, locale)}</time></>
          : formatDiagnosticRetry(null, locale)}
      </p>}
      {isKnownDiagnosticCode(row.code) && <p className="studio-meta"><code>{row.code}</code></p>}
      <label className="studio-meta">ID <input type="text" value={row.diagnosticId} readOnly onFocus={event => event.currentTarget.select()} /></label>{' '}
      <button className="studio-button" type="button" onClick={() => {
        void navigator.clipboard?.writeText(row.diagnosticId).then(() => setCopied(row.diagnosticId)).catch(() => setCopied(null));
      }}>{copied === row.diagnosticId ? t.copied : t.copy}</button>
    </li>)}</ol>}
    {!loading && more && <button className="studio-button" type="button" onClick={() => void load(true)}>{t.more}</button>}
    {!loading && (loaded || error) && <button className="studio-button" type="button" onClick={() => void load()}>{t.retry}</button>}
  </details>;
}
