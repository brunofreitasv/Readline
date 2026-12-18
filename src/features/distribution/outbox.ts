import 'server-only';

import { withDiagnosticReports } from '@/features/observability/report';
import { BufferClient } from './buffer-client';
import { readBufferConfig } from './config';
import * as gateway from './repository';
import { runNextDistributionPreview } from './preview';
import { dispatchNextBufferDestination, reconcileNextBufferPost, refreshBufferHealth } from './worker';

export function runPublicationOutbox(): Promise<{ processed: boolean }> {
  return withDiagnosticReports(runOutboxTick);
}

async function runOutboxTick(): Promise<{ processed: boolean }> {
  // Recover records even with no provider key; a lost receipt still must
  // become uncertain and must never re-enter the send queue.
  const recovered = (await gateway.recoverBufferWork()) > 0;
  const config = readBufferConfig();
  if (!config || !(await gateway.bufferWorkDue())) return { processed: recovered };

  const client = new BufferClient(config);
  const providerTick = async () => {
    let processed = false;
    let failed = false;
    // Use separate bounded slots, sequentially so daily health does not
    // compete with the newer generation/timestamp check before a send arm.
    for (const phase of [dispatchNextBufferDestination, reconcileNextBufferPost, refreshBufferHealth]) {
      if (client.rateLimited) break;
      try {
        processed = (await phase(config, gateway, client)) || processed;
      } catch {
        failed = true;
      }
    }
    if (failed) throw new Error('BUFFER_WORKER_FAILED');
    return processed;
  };
  const [preview, provider] = await Promise.allSettled([runNextDistributionPreview(config.mode), providerTick()]);
  if (preview.status === 'rejected' || provider.status === 'rejected') throw new Error('BUFFER_WORKER_FAILED');
  return { processed: recovered || preview.value.processed || provider.value };
}
