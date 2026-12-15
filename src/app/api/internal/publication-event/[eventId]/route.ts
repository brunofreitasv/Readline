import { createHash, timingSafeEqual } from 'node:crypto';
import { validPublicationSecret } from '@/features/distribution/delivery';
import { isPublicationEventCurrent, publicationEventIdPattern } from '@/features/distribution/outbox';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const digest = (value: string) => createHash('sha256').update(value).digest();
const json = (body: unknown, status = 200) => Response.json(body, {
  status, headers: { 'cache-control': 'no-store' },
});

export async function GET(request: Request, context: { params: Promise<{ eventId: string }> }) {
  const { PUBLICATION_STATUS_SECRET: secret, N8N_WEBHOOK_SECRET, WORKER_SECRET } = process.env;
  const supplied = request.headers.get('authorization') ?? '';
  if (!validPublicationSecret(secret) || secret === N8N_WEBHOOK_SECRET || secret === WORKER_SECRET
    || !timingSafeEqual(digest(supplied), digest(`Bearer ${secret}`))) {
    return json({ error: 'UNAUTHORIZED' }, 401);
  }
  const { eventId } = await context.params;
  if (!publicationEventIdPattern.test(eventId)) return json({ error: 'INVALID_EVENT_ID' }, 400);
  try {
    return json({ eventId, current: await isPublicationEventCurrent(eventId) });
  } catch {
    return json({ error: 'OUTBOX_STATUS_FAILED' }, 503);
  }
}
