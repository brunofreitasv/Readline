import { interfaceLanguageTag, type InterfaceLocale } from '@/features/interface-language/locale';
import { formatStudioTime } from '@/lib/studio-time';

export const diagnosticPageSize = 20;

export function normalizeDiagnosticPage<T>(rows: T[]) {
  return { rows: rows.slice(0, diagnosticPageSize), hasMore: rows.length > diagnosticPageSize };
}

export function formatDiagnosticTime(value: string, locale: InterfaceLocale) {
  return new Intl.DateTimeFormat(interfaceLanguageTag(locale), {
    dateStyle: 'short', timeStyle: 'short', timeZone: 'UTC',
  }).format(new Date(value)) + ' UTC';
}

export function formatDiagnosticRetry(value: string | null, locale: InterfaceLocale) {
  return value ? formatStudioTime(value, locale) :
    locale === 'en' ? 'No retry recorded' : 'Sem nova tentativa registrada';
}

export function timelineCopy(locale: InterfaceLocale) {
  return locale === 'en' ? {
    reviewTitle: 'Review diagnostics', publishTitle: 'Publishing and distribution diagnostics', blog: 'Blog', distribution: 'Distribution',
    publication: 'Publication', channel: 'Channel', copyFallback: 'Select and copy the full ID:', empty: 'No diagnostics recorded in the last 30 days.',
    error: 'Could not load diagnostics.', loading: 'Loading diagnostics…', more: 'Load older events',
    retry: 'Reload diagnostics', attempt: 'Attempt', next: 'Next attempt', copy: 'Copy ID', copied: 'Copied',
    revision: 'Revision', unknownRevision: 'Revision not recorded', status: 'Active failure', latest: 'Latest recorded event', unknown: 'Other operational event',
    outcomes: { ok: 'Completed', failed: 'Failed', retry: 'Retry recorded', blocked: 'Blocked' },
  } : {
    reviewTitle: 'Diagnósticos de revisão', publishTitle: 'Diagnósticos de publicação e distribuição', blog: 'Blog', distribution: 'Distribuição',
    publication: 'Publicação', channel: 'Canal', copyFallback: 'Selecione e copie o ID completo:', empty: 'Nenhum diagnóstico registrado nos últimos 30 dias.',
    error: 'Não foi possível carregar os diagnósticos.', loading: 'Carregando diagnósticos…', more: 'Carregar eventos anteriores',
    retry: 'Recarregar diagnósticos', attempt: 'Tentativa', next: 'Próxima tentativa', copy: 'Copiar ID', copied: 'Copiado',
    revision: 'Revisão', unknownRevision: 'Revisão não registrada', status: 'Falha ativa', latest: 'Último evento registrado', unknown: 'Outro evento operacional',
    outcomes: { ok: 'Concluído', failed: 'Falha', retry: 'Nova tentativa registrada', blocked: 'Bloqueado' },
  };
}

export function summarizeDiagnosticRun<T extends { runId: string; outcome: string }>(rows: T[]) {
  const first = rows.at(0);
  return first && (rows.find(row => row.runId === first.runId && row.outcome !== 'ok') ?? first);
}

export function activeDiagnosticError<T extends { runId: string; outcome: string }>(rows: T[]) {
  const latest = summarizeDiagnosticRun(rows);
  return latest && latest.outcome !== 'ok' ? latest : null;
}

export function currentDiagnosticEventId(events: { eventId: string; current: boolean }[]) {
  return events.find(event => event.current)?.eventId ?? '';
}


// The cursor reads newest events first. Preserve that order both between and
// within revisions, even when a revision's events span several pages.
export function groupReviewDiagnostics<T extends { revisionId?: string | null }>(rows: readonly T[]) {
  const byRevision = new Map<string | null, T[]>();
  for (const row of rows) {
    const revisionId = row.revisionId ?? null;
    const group = byRevision.get(revisionId);
    if (group) group.push(row);
    else byRevision.set(revisionId, [row]);
  }
  return Array.from(byRevision, ([revisionId, rows]) => ({ revisionId, rows }));
}
