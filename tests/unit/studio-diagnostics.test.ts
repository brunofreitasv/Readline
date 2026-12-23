import { describe, expect, it } from 'vitest';
import { diagnosticCodeLabel } from '@/features/observability/studio-labels';
import { activeDiagnosticError, currentDiagnosticEventId, formatDiagnosticRetry, groupReviewDiagnostics, normalizeDiagnosticPage, summarizeDiagnosticRun, timelineCopy } from '@/features/observability/studio-copy';
import { formatStudioTime } from '@/lib/studio-time';

describe('Studio diagnostics', () => {
  it('shows real retry timestamps and explicitly distinguishes absent retries in either locale', () => {
    expect(formatDiagnosticRetry(null, 'en')).toBe('No retry recorded');
    expect(formatDiagnosticRetry(null, 'pt')).toBe('Sem nova tentativa registrada');
    expect(formatDiagnosticRetry('2026-12-18T13:37:00Z', 'en')).toContain('10:37');
  });
  it('displays only 20 events and uses an additional row to signal pagination', () => {
    const rows = Array.from({ length: 21 }, (_, i) => ({ i }));
    expect(normalizeDiagnosticPage(rows)).toEqual({ rows: rows.slice(0, 20), hasMore: true });
    expect(normalizeDiagnosticPage([])).toEqual({ rows: [], hasMore: false });
  });
  it('distinguishes load errors from empty history', () => {
    expect(timelineCopy('en').error).not.toBe(timelineCopy('en').empty);
    expect(timelineCopy('pt').empty).toBe('Nenhum diagnóstico registrado nos últimos 30 dias.');
  });
  it('formats diagnostic timestamps in Brasília in both interface locales', () => {
    expect(formatStudioTime('2026-12-19T01:05:00Z', 'pt')).toContain('22h05 (Brasília)');
    expect(formatStudioTime('2026-12-19T01:05:00Z', 'en')).toContain('at 10:05 PM (Brasília)');
  });
  it('selects the current publication and has no default when none exists', () => {
    expect(currentDiagnosticEventId([{ eventId: 'old', current: false }, { eventId: 'current', current: true }])).toBe('current');
    expect(currentDiagnosticEventId([])).toBe('');
  });
});

it('summarizes a failure even if recording it succeeded, and never promotes an older run', () => {
  const persisted = { runId: 'new', outcome: 'ok', stage: 'review.persist' };
  const failure = { runId: 'new', outcome: 'failed', stage: 'review.gemini' };
  const oldFailure = { runId: 'old', outcome: 'failed', stage: 'review.tavily' };
  expect(summarizeDiagnosticRun([persisted, failure, oldFailure])).toEqual(failure);
  expect(summarizeDiagnosticRun([persisted, oldFailure])).toEqual(persisted);
  expect(activeDiagnosticError([persisted, oldFailure])).toBeNull();
});

it('describes a known Buffer status retry as a read, not a new send', () => {
  expect(diagnosticCodeLabel('BUFFER_POLL_RETRY', 'pt')).toBe('O post já existe no Buffer. O Readline vai consultar o status novamente.');
  expect(diagnosticCodeLabel('BUFFER_POLL_RETRY', 'en')).toBe('The post already exists in Buffer. Readline will check its status again.');
});


it('groups the newest-first review timeline by full revision ID across pages', () => {
  const latest = { revisionId: 'add89ccb-0a00-4000-8000-000000000001', event: 'latest' };
  const prior = { revisionId: 'add89ccb-0a00-4000-8000-000000000002', event: 'prior' };
  const paged = { revisionId: latest.revisionId, event: 'older attempt for latest revision' };
  const unattached = { revisionId: null, event: 'no revision recorded' };
  expect(groupReviewDiagnostics([latest, prior, unattached, paged])).toEqual([
    { revisionId: latest.revisionId, rows: [latest, paged] },
    { revisionId: prior.revisionId, rows: [prior] },
    { revisionId: null, rows: [unattached] },
  ]);
  expect(groupReviewDiagnostics([])).toEqual([]);
});
