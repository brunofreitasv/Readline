import 'server-only';

import { parseExpectedOrigin, parsePublicationEvent, publicationCanonicalUrl } from './event-schema';

export type OutboxClaim = { leaseToken: string; event: { eventId: string; locale: unknown }; slug: string };
export type DeliveryOutcome = 'accepted' | 'WEBHOOK_UNCERTAIN' | 'INVALID_PUBLICATION_EVENT';
export type OutboxGateway = {
  claim(): Promise<OutboxClaim | null>;
  prepare(eventId: string, leaseToken: string, canonicalUrl: string): Promise<unknown>;
  finish(eventId: string, leaseToken: string, outcome: DeliveryOutcome): Promise<boolean>;
};
const PUBLICATION_WEBHOOK_MAX_BYTES = 1024 * 1024;

type DistributionConfig = { webhookUrl: string; webhookSecret: string; siteOrigin: string };

export function validPublicationSecret(value: string | undefined): value is string {
  return typeof value === 'string' && /^[\x21-\x7e]{32,512}$/u.test(value);
}

export function loadDistributionConfig(environment: Partial<NodeJS.ProcessEnv> = process.env,
  options: { testLoopback?: boolean } = {}): DistributionConfig | null {
  const { N8N_WEBHOOK_URL: webhookUrl, N8N_WEBHOOK_SECRET: webhookSecret, SITE_URL: siteUrl,
    PUBLICATION_STATUS_SECRET: statusSecret, WORKER_SECRET: workerSecret } = environment;
  if (!webhookUrl || !siteUrl || !validPublicationSecret(webhookSecret)
    || !validPublicationSecret(statusSecret) || statusSecret === workerSecret
    || webhookSecret === statusSecret || webhookSecret === workerSecret) return null;
  try {
    const endpoint = new URL(webhookUrl);
    const loopback = options.testLoopback === true && process.env.NODE_ENV === 'test'
      && endpoint.protocol === 'http:' && (endpoint.hostname === '127.0.0.1' || endpoint.hostname === '[::1]');
    if (!(endpoint.protocol === 'https:' || loopback) || endpoint.pathname === '/'
      || webhookUrl !== endpoint.origin + endpoint.pathname || webhookUrl.length > 2048) return null;
    return { webhookUrl, webhookSecret, siteOrigin: parseExpectedOrigin(siteUrl) };
  } catch {
    return null;
  }
}

async function isAcknowledged(response: Response, eventId: string): Promise<boolean> {
  if (response.status !== 202 || !response.body) {
    void response.body?.cancel().catch(() => {});
    return false;
  }
  const maxBytes = 1024;
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let bytes = 0;
  let text = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) return false;
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
    const json = JSON.parse(text);
    return Boolean(json && typeof json === 'object' && !Array.isArray(json)
      && Object.keys(json).length === 2 && json.accepted === true && json.eventId === eventId);
  } finally {
    void reader.cancel().catch(() => {});
  }
}

export async function deliverPublicationEvent(
  gateway: OutboxGateway, config: DistributionConfig | null, request: typeof fetch = fetch,
): Promise<boolean> {
  if (!config) return false;
  const claim = await gateway.claim();
  if (!claim) return false;
  const { event: { eventId, locale }, leaseToken, slug } = claim;
  let url: string;
  try {
    url = publicationCanonicalUrl(config.siteOrigin, locale, slug);
  } catch {
    await gateway.finish(eventId, leaseToken, 'INVALID_PUBLICATION_EVENT');
    return true;
  }
  const stored = await gateway.prepare(eventId, leaseToken, url);
  if (stored === null) return true; // changed/withdrawn publication or expired lease
  let body: string;
  try {
    // On retry the trusted SQL-once canonical may still use the previous origin.
    const event = parsePublicationEvent(stored);
    if (event.eventId !== eventId) throw new Error('MISMATCHED_EVENT_ID');
    body = JSON.stringify(event);
    if (Buffer.byteLength(body, 'utf8') > PUBLICATION_WEBHOOK_MAX_BYTES) {
      throw new Error('PUBLICATION_EVENT_TOO_LARGE');
    }
  } catch {
    await gateway.finish(eventId, leaseToken, 'INVALID_PUBLICATION_EVENT');
    return true;
  }
  let outcome: DeliveryOutcome = 'WEBHOOK_UNCERTAIN';
  try {
    const response = await request(config.webhookUrl, {
      method: 'POST',
      headers: { 'authorization': `Bearer ${config.webhookSecret}`, 'content-type': 'application/json' },
      body,
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(8_000),
    });
    if (await isAcknowledged(response, eventId)) outcome = 'accepted';
  } catch {
    // Receiver may already have committed. Never expose its reply, URL or secret.
  }
  await gateway.finish(eventId, leaseToken, outcome);
  return true;
}
