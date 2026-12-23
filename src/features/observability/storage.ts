import 'server-only';

import { createAdminClient } from '@/lib/supabase/admin';
import { sanitizeDiagnosticEvent, type DiagnosticEvent } from './events';
import { emitEvent } from './logger';

export async function persistDiagnostic(event: DiagnosticEvent): Promise<boolean> {
  const safe = sanitizeDiagnosticEvent(event);
  if (!safe || !(safe.revisionId || safe.jobId || safe.eventId)) return false;
  // Extra validation reasons are console-only; keep the database event contract stable.
  delete safe.previewValidation;
  delete safe.reviewValidation;
  try {
    const { data, error } = await createAdminClient().rpc('record_operational_diagnostic', { p_event: safe })
      .abortSignal(AbortSignal.timeout(750));
    if (!error && data === true) return true;
  } catch {
    // Persistence never changes the result of business work.
  }
  emitEvent({ ...safe, outcome: 'failed', code: 'TELEMETRY_WRITE_FAILED' });
  return false;
}

export async function pruneDiagnostics(): Promise<void> {
  try {
    await createAdminClient().rpc('prune_operational_diagnostics').abortSignal(AbortSignal.timeout(750));
  } catch {
    // Retention maintenance is best effort and a future run can retry it.
  }
}
