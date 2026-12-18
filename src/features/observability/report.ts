import 'server-only';

import { AsyncLocalStorage } from 'node:async_hooks';
import { createDiagnosticIds, getDiagnosticRunId, sanitizeDiagnosticEvent, withDiagnosticRun, type DiagnosticEvent } from './events';
import { emitEvent } from './logger';
import { persistDiagnostic } from './storage';

const pending = new AsyncLocalStorage<DiagnosticEvent[]>();

function warnDiagnosticWrite(): void {
  emitEvent({ ...createDiagnosticIds(), workflow: 'worker', stage: 'cycle', outcome: 'failed', code: 'TELEMETRY_WRITE_FAILED' });
}

/** Log immediately; defer writes until the operation no longer needs its lease. */
export function reportDiagnostic(event: DiagnosticEvent): void {
  try {
    const safe = sanitizeDiagnosticEvent(event);
    if (!safe) return;
    emitEvent(safe);
    if (safe.jobId || safe.revisionId || safe.eventId || safe.destinationId) pending.getStore()?.push(safe);
  } catch {
    warnDiagnosticWrite();
  }
}

async function flush(events: readonly DiagnosticEvent[]): Promise<void> {
  if (events.length === 0) return;

  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      Promise.all(events.map(event => persistDiagnostic(event))).then(() => {}),
      new Promise<void>(resolve => {
        timeout = setTimeout(() => { warnDiagnosticWrite(); resolve(); }, 1_000);
      }),
    ]);
  } catch {
    warnDiagnosticWrite();
  } finally {
    if (timeout !== undefined) clearTimeout(timeout);
  }
}

export function withDiagnosticReports<T>(operation: () => Promise<T>): Promise<T> {
  if (pending.getStore()) return operation();
  const events: DiagnosticEvent[] = [];
  const run = () => pending.run(events, async () => {
    try { return await operation(); }
    finally { await flush(events); }
  });
  return getDiagnosticRunId() ? run() : withDiagnosticRun(run);
}
