import { createHash, timingSafeEqual } from 'node:crypto';
import { runPublicationOutbox } from '@/features/distribution/outbox';
import { runNext } from '@/features/jobs/runner';

export const runtime = 'nodejs';
export const maxDuration = 60;

function digest(value: string): Buffer {
  return createHash('sha256').update(value).digest();
}

export async function POST(request: Request) {
  const secret = process.env.WORKER_SECRET;
  const supplied = request.headers.get('authorization') ?? '';
  if (!secret || !timingSafeEqual(digest(supplied), digest(`Bearer ${secret}`))) {
    return Response.json({ error: 'UNAUTHORIZED' }, { status: 401 });
  }
  // Give each queue its own work slot and isolate failures. A slow or failing
  // webhook cannot consume the review slot (or vice versa).
  const [jobs, outbox] = await Promise.allSettled([runNext(), runPublicationOutbox()]);
  if (jobs.status === 'rejected' || outbox.status === 'rejected') {
    return Response.json({ error: 'WORKER_FAILED' }, { status: 500 });
  }
  return Response.json({ processed: jobs.value.processed || outbox.value.processed });
}
