import 'server-only';
import { sanitizeDiagnosticEvent, type DiagnosticEvent } from './events';

function warn(code: 'TELEMETRY_INVALID' | 'TELEMETRY_LOG_FAILED') {
  try {
    console.warn(JSON.stringify({ level: 'warn', code }));
  } catch {
    // A failed telemetry sink must not affect the operation.
  }
}

export function emitEvent(event: DiagnosticEvent): void {
  try {
    const safe = sanitizeDiagnosticEvent(event);
    if (!safe) {
      warn('TELEMETRY_INVALID');
      return;
    }
    const level = safe.outcome === 'ok' ? 'info' : safe.outcome === 'failed' ? 'error' : 'warn';
    const record = JSON.stringify({ timestamp: new Date().toISOString(), level, ...safe });
    // Best-effort synchronous runtime console call; there is no remote log transport.
    console[level](record);
  } catch {
    warn('TELEMETRY_LOG_FAILED');
  }
}
