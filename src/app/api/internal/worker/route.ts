import { createHash, timingSafeEqual } from 'node:crypto';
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
  try {
    return Response.json(await runNext());
  } catch {
    return Response.json({ error: 'WORKER_FAILED' }, { status: 500 });
  }
}
