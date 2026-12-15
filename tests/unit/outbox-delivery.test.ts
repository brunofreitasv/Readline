import { createServer } from 'node:http';
import { once } from 'node:events';
import { expect, test, vi } from 'vitest';
import { deliverPublicationEvent, loadDistributionConfig, type OutboxGateway } from '@/features/distribution/delivery';
import { GET } from '@/app/api/internal/publication-event/[eventId]/route';

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => ({ rpc }) }));

const eventId = 'db74046c-84e4-42f8-8c2c-d8da9f680ee8';
const event = {
  schemaVersion: 1 as const, eventId, eventType: 'article.published' as const,
  articleId: '1416e958-6d42-4780-8d3e-b532694c64d5',
  publicationId: '60cc275d-d52b-421c-b12d-c7eafa37353b',
  revisionId: '5ef2dd98-24d9-4648-9d03-131548d47bd7',
  publicationVersion: 1, publishedAt: '2026-12-15T12:00:00Z', contentHash: 'a'.repeat(64),
  locale: 'pt' as const, title: 'Article', bodyMarkdown: 'Frozen public text', tags: ['test'], imageUrl: null,
};
const endpointSecret = 'a'.repeat(32);
const statusSecret = 'b'.repeat(32);
const site = 'https://blog.example';
const environment = { SITE_URL: site, N8N_WEBHOOK_SECRET: endpointSecret, PUBLICATION_STATUS_SECRET: statusSecret };
const canonicalUrl = site + '/pt/artigos/original';

function mockGateway(): OutboxGateway {
  return {
    claim: vi.fn(async () => ({ leaseToken: 'lease', event, slug: 'original' })),
    prepare: vi.fn(async () => ({ ...event, canonicalUrl })),
    finish: vi.fn(async () => true),
  };
}

test('loads only explicit webhook and public site URLs with a dedicated header credential', () => {
  const allowed = 'https://automation.example/webhook/readline';
  expect(loadDistributionConfig({ ...environment, N8N_WEBHOOK_URL: allowed })?.webhookUrl).toBe(allowed);
  expect(loadDistributionConfig({ ...environment, N8N_WEBHOOK_URL: allowed, PUBLICATION_STATUS_SECRET: undefined })).toBeNull();
  expect(loadDistributionConfig({ ...environment, N8N_WEBHOOK_URL: allowed, PUBLICATION_STATUS_SECRET: 'short' })).toBeNull();
  for (const url of ['https://bob@automation.example/test', 'https://automation.example/a/../webhook',
    allowed + '#', allowed + '?token=x', 'http://automation.example/webhook', 'http://localhost:5678/webhook']) {
    expect(loadDistributionConfig({ ...environment, N8N_WEBHOOK_URL: url })).toBeNull();
  }
  expect(loadDistributionConfig({ ...environment, N8N_WEBHOOK_URL: allowed, PUBLICATION_STATUS_SECRET: endpointSecret })).toBeNull();
  expect(loadDistributionConfig({ ...environment, N8N_WEBHOOK_URL: allowed, SITE_URL: site + '/blog' })).toBeNull();
});

test('lost ACK is retried with identical native URL, byte envelope and event ID', async () => {
  const requests: Array<{ body: string; auth?: string }> = [];
  const durable = new Set<string>();
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString();
    requests.push({ body, auth: req.headers.authorization });
    const message = JSON.parse(body);
    const duplicate = durable.has(message.eventId);
    durable.add(message.eventId);
    if (!duplicate) return req.socket.destroy();
    res.writeHead(202, { 'content-type': 'application/json' }).end(JSON.stringify({ accepted: true, eventId: message.eventId }));
  });
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (typeof address === 'string' || !address) throw new Error('missing loopback address');
    const webhook = `http://127.0.0.1:${address.port}/webhook`;
    const config = loadDistributionConfig({ ...environment, N8N_WEBHOOK_URL: webhook }, { testLoopback: true })!;
    const gateway = mockGateway();
    await expect(deliverPublicationEvent(gateway, config)).resolves.toBe(true);
    await expect(deliverPublicationEvent(gateway, { ...config, siteOrigin: 'https://moved.example' })).resolves.toBe(true);
    expect(gateway.prepare).toHaveBeenNthCalledWith(1, eventId, 'lease', canonicalUrl);
    expect(gateway.prepare).toHaveBeenNthCalledWith(2, eventId, 'lease', 'https://moved.example/pt/artigos/original');
    expect(requests).toHaveLength(2);
    expect(requests[1]).toEqual(requests[0]);
    expect(requests[0].auth).toBe('Bearer ' + endpointSecret);
    expect(durable.size).toBe(1);
    expect(gateway.finish).toHaveBeenNthCalledWith(1, eventId, 'lease', 'WEBHOOK_UNCERTAIN');
    expect(gateway.finish).toHaveBeenNthCalledWith(2, eventId, 'lease', 'accepted');
  } finally { server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve())); }
});

test('missing configuration, stale lease and malformed stored tags never call the network', async () => {
  const config = loadDistributionConfig({ ...environment, N8N_WEBHOOK_URL: 'https://automation.example/webhook' })!;
  const gateway = mockGateway();
  const request = vi.fn<typeof fetch>();
  await expect(deliverPublicationEvent(gateway, null, request)).resolves.toBe(false);
  expect(gateway.claim).not.toHaveBeenCalled();
  vi.mocked(gateway.prepare).mockResolvedValueOnce(null);
  await deliverPublicationEvent(gateway, config, request);
  vi.mocked(gateway.prepare).mockResolvedValueOnce({ ...event, canonicalUrl, tags: ['okay', null] });
  await deliverPublicationEvent(gateway, config, request);
  expect(request).not.toHaveBeenCalled();
  expect(gateway.finish).toHaveBeenCalledExactlyOnceWith(eventId, 'lease', 'INVALID_PUBLICATION_EVENT');
});

test('requires a bounded and exact 202 acknowledgement and does not follow redirects', async () => {
  const config = loadDistributionConfig({ ...environment, N8N_WEBHOOK_URL: 'https://automation.example/webhook' })!;
  const gateway = mockGateway();
  const request = vi.fn<typeof fetch>().mockImplementationOnce(async () => Response.redirect('https://cross.example/webhook'))
    .mockImplementationOnce(async () => Response.json({ accepted: true, eventId }, { status: 200 }))
    .mockImplementationOnce(async () => Response.json({ accepted: true, eventId: event.articleId }, { status: 202 }))
    .mockImplementationOnce(async () => Response.json({ accepted: true, eventId, extra: true }, { status: 202 }))
    .mockImplementationOnce(async () => new Response(' '.repeat(2048) + '{}', { status: 202 }));
  for (let i = 0; i < 5; i++) await deliverPublicationEvent(gateway, config, request);
  for (const call of request.mock.calls) {
    expect(call[0]).toBe(config.webhookUrl);
    expect(call[1]?.redirect).toBe('error');
    expect(call[1]?.signal).toBeInstanceOf(AbortSignal);
  }
  expect(vi.mocked(gateway.finish).mock.calls.map(call => call[2])).toEqual(Array(5).fill('WEBHOOK_UNCERTAIN'));
});

test('event status checks use a separate bearer and expose only exact current status', async () => {
  vi.stubEnv('PUBLICATION_STATUS_SECRET', statusSecret);
  vi.stubEnv('WORKER_SECRET', endpointSecret);
  vi.stubEnv('N8N_WEBHOOK_SECRET', endpointSecret);
  try {
    const request = (token: string, id = eventId) => GET(new Request(site + '/api/internal/publication-event/' + id,
      { headers: { authorization: 'Bearer ' + token } }), { params: Promise.resolve({ eventId: id }) });
    await expect(request(endpointSecret)).resolves.toMatchObject({ status: 401 });
    await expect(request(statusSecret, 'invalid')).resolves.toMatchObject({ status: 400 });
    expect(rpc).not.toHaveBeenCalled();
    rpc.mockResolvedValueOnce({ data: false, error: null });
    const result = await request(statusSecret);
    expect(result.status).toBe(200);
    expect(result.headers.get('cache-control')).toBe('no-store');
    await expect(result.json()).resolves.toEqual({ eventId, current: false });
    expect(rpc).toHaveBeenCalledExactlyOnceWith('publication_event_is_current', { p_event_id: eventId });
  } finally { vi.unstubAllEnvs(); }
});

test('a valid legacy tag can exceed the UTF-8 envelope budget without making an outbound request', async () => {
  const config = loadDistributionConfig({ ...environment, N8N_WEBHOOK_URL: 'https://automation.example/webhook' })!;
  const gateway = mockGateway();
  vi.mocked(gateway.prepare).mockResolvedValueOnce({ ...event, canonicalUrl, tags: ['é'.repeat(600_000)] });
  const request = vi.fn<typeof fetch>();
  await deliverPublicationEvent(gateway, config, request);
  expect(request).not.toHaveBeenCalled();
  expect(gateway.finish).toHaveBeenCalledExactlyOnceWith(eventId, 'lease', 'INVALID_PUBLICATION_EVENT');
});
