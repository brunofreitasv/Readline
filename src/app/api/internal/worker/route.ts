import { createHash, timingSafeEqual } from 'node:crypto';
import { after } from 'next/server';
import { runPublicationOutbox } from '@/features/distribution/outbox';
import { runArticleRemovalCleanup, pruneArticleRemovalReceipts } from '@/features/distribution/removal-worker';
import { runNext } from '@/features/jobs/runner';
import { createDiagnosticIds, withDiagnosticRun } from '@/features/observability/events';
import { emitEvent } from '@/features/observability/logger';
import { pruneDiagnostics } from '@/features/observability/storage';

export const runtime = 'nodejs';
export const maxDuration = 60;

function digest(value: string): Buffer {
  return createHash('sha256').update(value).digest();
}

let nextPruneAt = 0;

function scheduleRetention(): void {
  const now = Date.now();
  if (now < nextPruneAt) return;
  try {
    after(async () => {
      await Promise.allSettled([pruneDiagnostics(), pruneArticleRemovalReceipts()]);
    });
    nextPruneAt = now + 3_600_000;
  } catch {
    // Retention is optional when no post-response lifecycle is available.
  }
}

export async function POST(request: Request) {
  const secret = process.env.WORKER_SECRET;
  const supplied = request.headers.get('authorization') ?? '';
  if (!secret || !timingSafeEqual(digest(supplied), digest(`Bearer ${secret}`))) {
    return Response.json({ error: 'UNAUTHORIZED' }, { status: 401 });
  }
  return withDiagnosticRun(async () => {
    scheduleRetention();
    const started = performance.now();
    // Keep the review slot independent of Buffer preview, dispatch and health.
    const [jobs, outbox, removal] = await Promise.allSettled([runNext(), runPublicationOutbox(), runArticleRemovalCleanup()]);
    if (jobs.status === 'rejected' || outbox.status === 'rejected' || removal.status === 'rejected') {
      const code = jobs.status === 'rejected'
        ? (outbox.status === 'rejected' ? 'WORKER_QUEUES_FAILED' : 'REVIEW_QUEUE_FAILED')
        : outbox.status === 'rejected' ? 'OUTBOX_QUEUE_FAILED' : 'ARTICLE_REMOVAL_QUEUE_FAILED';
      emitEvent({
        ...createDiagnosticIds(), workflow: 'worker', stage: 'cycle', outcome: 'failed',
        code, durationMs: performance.now() - started, httpStatus: 500,
      });
      return Response.json({ error: 'WORKER_FAILED' }, { status: 500 });
    }
    const processed = jobs.value.processed || outbox.value.processed || removal.value.processed;
    if (processed) {
      emitEvent({
        ...createDiagnosticIds(), workflow: 'worker', stage: 'cycle', outcome: 'ok',
        code: 'WORKER_PROCESSED', durationMs: performance.now() - started, httpStatus: 200,
      });
    }
    return Response.json({ processed });
  });
}
