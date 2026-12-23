import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { ApiError } from '@google/genai';
import { buildChannelCopy, generateDistributionPreview, runNextDistributionPreview } from '@/features/distribution/preview';
import { copyWordCount, validateCopy } from '@/features/distribution/copy-validation';
import type { PublicationEvent } from '@/features/distribution/event-schema';
import type { GeminiTransport } from '@/features/ai/gemini';
import type { SelectedChannel } from '@/features/distribution/types';

const fake = vi.hoisted(() => ({ rpc: vi.fn(), generate: vi.fn() }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => ({ rpc: fake.rpc }) }));
vi.mock('@google/genai', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@google/genai')>()),
  GoogleGenAI: class { models = { generateContent: fake.generate }; },
}));

const event: PublicationEvent = {
  schemaVersion: 1, eventId: '63d4f984-465f-46d2-ac07-8326306f4fa3', eventType: 'article.published',
  articleId: 'fd2416a2-f7d0-45c4-b322-779361fa916e', publicationId: '9f454ca2-412a-475e-9634-bdb1265df64f',
  revisionId: '980fa999-c161-43a1-8fa9-c20f33260c21', publicationVersion: 1,
  publishedAt: '2026-12-15T01:02:03+00:00', contentHash: 'a'.repeat(64), locale: 'pt', title: 'Public title',
  bodyMarkdown: 'Public body', tags: ['public tag'], canonicalUrl: 'https://blog.example.org/pt/artigos/publico', imageUrl: null,
};
const x: SelectedChannel = { channelId: 'x', service: 'twitter', mode: 'draft', generation: 2, accountId: 'account', organizationId: 'org' };
const li: SelectedChannel = { ...x, channelId: 'li', service: 'linkedin' };
const goodCopy = [{ channelId: 'li', summary: 'LinkedIn summary', hook: 'LinkedIn hook' }, { channelId: 'x', summary: 'X summary', hook: 'X hook', takeaway: 'Check each stage.' }];
const job = { id: 'job', owner_id: 'owner', revision_id: event.revisionId, publication_event_id: event.eventId, status: 'running',
  lease_token: 'lease', kind: 'distribution_preview', attempts: 1, payload: {}, checkpoint: {} };
const claimed = { job, event: { ...event, canonicalUrl: undefined }, slug: 'publico', channels: [x, li] };
const usageMetadata = { promptTokenCount: 10, candidatesTokenCount: 6, thoughtsTokenCount: 1 };
const rpcCalls = () => fake.rpc.mock.calls.map(call => call[0]);
const finish = () => fake.rpc.mock.calls.find(call => call[0] === 'finish_buffer_preview')?.[1];

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv('SITE_URL', 'https://blog.example.org');
  vi.stubEnv('BUFFER_API_KEY', 'fake-buffer-key');
  vi.stubEnv('GEMINI_API_KEY', 'fake-gemini-key');
  vi.stubEnv('GEMINI_MODEL', 'gemini-3-flash');
  vi.stubEnv('AI_MONTHLY_BUDGET_MICROUSD', '1000000');
  vi.stubEnv('AI_INPUT_MICROUSD_PER_MILLION', '1000000');
  vi.stubEnv('AI_OUTPUT_MICROUSD_PER_MILLION', '1000000');
  fake.rpc.mockImplementation(async (name: string) => ({
    data: ({ claim_buffer_preview: claimed, buffer_preview_is_current: true, reserve_ai_usage: 'reservation',
      finish_buffer_preview: true } as Record<string, unknown>)[name],
    error: null,
  }));
  fake.generate.mockResolvedValue({ text: JSON.stringify(goodCopy), usageMetadata });
});
afterEach(() => { vi.unstubAllEnvs(); });

it('validates shared copy rules and weighted counts', () => {
  const validate = (summary: string, service: 'twitter' | 'linkedin' | 'substack' = 'twitter') =>
    validateCopy({ hook: 'Node.js', summary }, service, event.canonicalUrl, 'pt');
  expect(validate('Node.js e ASP.NET').reason).toBeNull();
  expect(validate('Node.js.example.org').reason).not.toBeNull();
  for (const technicalLookalike of ['foo.Node.js', 'Node.js/path', 'ASP.NET:8080', 'Node.js.com']) {
    expect(validate(technicalLookalike).reason).not.toBeNull();
  }
  expect(validate('Use Node.js.').reason).toBeNull();
  expect(validate('https://example.org').reason).toBe('prohibited_copy');
  const atLimit = validateCopy({ hook: 'h', summary: 'a'.repeat(227) }, 'twitter', 'https://x.com', 'pt');
  expect(atLimit.units).toBe(280);
  const overLimit = validateCopy({ hook: 'h', summary: 'a'.repeat(228) }, 'twitter', 'https://x.com', 'pt');
  expect(overLimit.reason).toBe('copy_too_long');
  expect(validateCopy({ hook: 'h', summary: 's' }, 'twitter', 'http://localhost:3000/path', 'pt').local).toBe(true);
  for (const url of [
    'http://127.0.0.2:3000/path', 'http://127.42.9.8/path', 'http://[0:0:0:0:0:0:0:1]:3000/path',
    'http://preview.localhost:3000/path', 'http://a.preview.localhost/path',
  ]) {
    expect(validateCopy({ hook: 'h', summary: 's' }, 'twitter', url, 'pt').local).toBe(true);
  }
  const loopbackUnits = validateCopy({ hook: 'h', summary: 's' }, 'twitter', 'http://127.0.0.2:3000/aaaaaa', 'pt').units;
  const publicUnits = validateCopy({ hook: 'h', summary: 's' }, 'twitter', 'https://example.org/path', 'pt').units;
  expect(loopbackUnits).toBeGreaterThan(publicUnits);
  const baseUrl = 'https://x.com/';
  const baseText = validateCopy({ hook: 'h', summary: 's' }, 'twitter', baseUrl, 'pt').text;
  const urlAt1500 = baseUrl + 'a'.repeat(1_500 - [...baseText].length);
  const urlAt1501 = baseUrl + 'a'.repeat(1_501 - [...baseText].length);
  const pointLimit = validateCopy({ hook: 'h', summary: 's' }, 'twitter', urlAt1500, 'pt');
  expect([...pointLimit.text]).toHaveLength(1_500);
  expect(pointLimit.units).toBeLessThan(280);
  expect(pointLimit.reason).toBeNull();
  expect(validateCopy({ hook: 'h', summary: 's' }, 'twitter', urlAt1501, 'pt').reason).toBe('copy_too_long');
  const english = validateCopy({ hook: 'one two three four five six seven eight nine ten', summary: '🧪' }, 'linkedin', 'https://x.com', 'en');
  expect(english.reason).toBeNull();
  expect(english.text).toContain('Read the full post:');
  expect(validateCopy({ hook: 'one two three four five six seven eight nine ten eleven', summary: 'ok' }, 'linkedin', 'https://x.com', 'en').reason).toBe('hook_too_long');
  for (const service of ['linkedin', 'substack'] as const) {
    expect(validateCopy({ hook: 'h', summary: 'a'.repeat(962) }, service, 'https://x.com', 'en').units).toBe(1_000);
    expect(validateCopy({ hook: 'h', summary: 'a'.repeat(963) }, service, 'https://x.com', 'en').reason).toBe('copy_too_long');
  }
});
it('appends only one canonical URL and computes the PostgreSQL-compatible immutable hash', () => {
  const copy = buildChannelCopy(event, x, ' Um resumo é útil. ', ' Hook 🧪 ', ' Confira cada etapa. ');
  expect(copy.text).toBe('Hook 🧪\n\nUm resumo é útil.\n\nA lição que fica: Confira cada etapa.\n\nVeja o post completo em:\n' + event.canonicalUrl);
  expect(copy.previewHash).toBe(createHash('sha256').update(JSON.stringify([
    'readline-buffer-v1', event.eventId, 'account', 'org', 'x', 'twitter', '2', 'draft', copy.text,
  ])).digest('hex'));
  for (const c of [{ ...x, channelId: 'x2' }, { ...x, accountId: 'a2' }, { ...x, organizationId: 'o2' },
    { ...x, mode: 'live' as const }, { ...x, generation: 3 }, { ...x, service: 'substack' as const }]) {
    expect(buildChannelCopy(event, c, copy.summary, copy.hook).previewHash).not.toBe(copy.previewHash);
  }
  expect(buildChannelCopy({ ...event, eventId: '68b8980c-508d-4bc2-b8f4-26d04c35fbbd' }, x, copy.summary, copy.hook).previewHash).not.toBe(copy.previewHash);
  expect(buildChannelCopy(event, x, 'Outro resumo.', copy.hook).previewHash).not.toBe(copy.previewHash);
});

it.each(['**negrito**', '*itálico*', '`inline`', 'https://evil.test', 'evil.test/path', 'mailto:somebody', 'www．evil．test', '[link](/other)', '@person', '＃hashtag', '192.0.2.1'])(
  'rejects prohibited generated content %s', (text) => {
    expect(() => buildChannelCopy(event, x, 'Safe', text)).toThrow('INVALID_PREVIEW');
  },
);

it('accepts room for a substantive Portuguese summary and counts the final X post', () => {
  // Heading and line breaks weigh 29; a public URL weighs 23; É weighs one.
  expect(() => buildChannelCopy(event, x, 'á'.repeat(227), 'É')).not.toThrow();
  expect(() => buildChannelCopy(event, x, 'á'.repeat(228), 'É')).toThrow('INVALID_PREVIEW');
  expect(() => buildChannelCopy(event, x, '漢'.repeat(113), 'É')).not.toThrow();
  expect(() => buildChannelCopy(event, x, '漢'.repeat(114), 'É')).toThrow('INVALID_PREVIEW');
});

it('reserves the raw length of a localhost link on X', () => {
  const local = { ...event, canonicalUrl: 'http://localhost:3000/pt/artigos/publico' };
  expect(() => buildChannelCopy(local, x, 'a'.repeat(210), 'H')).not.toThrow();
  expect(() => buildChannelCopy(local, x, 'a'.repeat(211), 'H')).toThrow('INVALID_PREVIEW');
});

it('rejects a hook over ten words and unsafe text in a takeaway', () => {
  expect(() => buildChannelCopy(event, x, 'Resumo concreto.', 'Um dois três quatro cinco seis sete oito nove dez onze')).toThrow('INVALID_PREVIEW');
  expect(() => buildChannelCopy(event, x, 'Resumo concreto.', 'Gancho.', 'https://evil.test')).toThrow('INVALID_PREVIEW');
});

it('omits the takeaway when absent and uses English labels for English originals', () => {
  const english = { ...event, locale: 'en' as const, canonicalUrl: 'https://blog.example.org/en/articles/publico' };
  expect(buildChannelCopy(english, li, 'I compared the two worker states.', 'A draft is not live.').text)
    .toBe('A draft is not live.\n\nI compared the two worker states.\n\nRead the full post:\n' + english.canonicalUrl);
  expect(buildChannelCopy(english, li, 'I compared the two worker states.', 'A draft is not live.', 'Check the receipt.').text)
    .toContain('The takeaway: Check the receipt.');
});

it('passes only the immutable published content and channel instructions to Gemini, meters before calling and settles before saving', async () => {
  await expect(runNextDistributionPreview('draft')).resolves.toEqual({ processed: true });
  const [request] = fake.generate.mock.calls[0];
  expect(JSON.parse(request.contents)).toEqual({
    title: event.title, bodyMarkdown: event.bodyMarkdown, tags: event.tags, locale: 'pt',
    channels: [{ channelId: 'x', service: 'twitter', maxCopyUnits: expect.any(Number), maxCopyUnitsWithTakeaway: expect.any(Number), compactMaxCopyUnits: expect.any(Number) }, { channelId: 'li', service: 'linkedin', maxCopyUnits: expect.any(Number), maxCopyUnitsWithTakeaway: expect.any(Number) }],
  });
  expect(request.config.systemInstruction).toContain('original language: Brazilian Portuguese.');
  expect(fake.generate).toHaveBeenCalledTimes(1);
  expect(request.config.systemInstruction).toContain('problem, action, and result');
  expect(request.config.systemInstruction).toContain('X (twitter):');
  expect(request.config.systemInstruction).toContain('LinkedIn (linkedin):');
  expect(request.config.systemInstruction).not.toContain('Substack Notes (substack):');
  expect(request.config.systemInstruction).toContain('Omit takeaway');
  expect(request.config.systemInstruction).toContain('inserts the exact article link');
  expect(request.config.responseJsonSchema.items.properties.channelId.enum).toEqual(['x', 'li']);
  expect(request.config.tools).toBeUndefined();
  expect(fake.rpc.mock.invocationCallOrder[rpcCalls().indexOf('reserve_ai_usage')]).toBeLessThan(fake.generate.mock.invocationCallOrder[0]);
  expect(fake.rpc.mock.calls.find(call => call[0] === 'reserve_ai_usage')?.[1]).toMatchObject({ p_job_id: 'job', p_attempt_key: 'lease:distribution:preview' });
  expect(fake.rpc.mock.calls).toContainEqual(['settle_metered_ai_usage', {
    p_reservation_id: 'reservation', p_actual_microusd: '17', p_input_tokens: 10, p_output_tokens: 7, p_search_requests: 0,
  }]);
  expect(finish()).toEqual({ p_job_id: 'job', p_lease_token: 'lease', p_retry: false, p_error_code: null,
    p_validation_reason: null, p_validation_channel_id: null, p_validation_field: null,
    p_copies: [{ channelId: 'x', text: 'X hook\n\nX summary\n\nA lição que fica: Check each stage.\n\nVeja o post completo em:\n' + event.canonicalUrl, previewHash: expect.any(String),
      fields: { hook: 'X hook', summary: 'X summary', takeaway: 'Check each stage.' } },
      { channelId: 'li', text: 'LinkedIn hook\n\nLinkedIn summary\n\nVeja o post completo em:\n' + event.canonicalUrl, previewHash: expect.any(String), fields: { hook: 'LinkedIn hook', summary: 'LinkedIn summary' } }] });
});

it('builds English instructions and an event-bound English link on an updated release', async () => {
  fake.rpc.mockImplementation(async (name: string) => ({ data: name === 'claim_buffer_preview'
    ? { ...claimed, event: { ...claimed.event, locale: 'en', eventType: 'article.updated' } }
    : name === 'reserve_ai_usage' ? 'reservation' : true, error: null }));
  await runNextDistributionPreview('draft');
  expect(fake.generate.mock.calls[0][0].config.systemInstruction).toContain('original language: English.');
  expect(finish().p_copies[0].text).toContain('/en/articles/publico');
});

it.each([
  '{', JSON.stringify([]), JSON.stringify([goodCopy[0], goodCopy[0]]),
  JSON.stringify([goodCopy[0], { ...goodCopy[1], channelId: 'third' }]),
  JSON.stringify([...goodCopy, goodCopy[0]]),
  JSON.stringify([goodCopy[0], { ...goodCopy[1], summary: 42 }]),
  JSON.stringify([goodCopy[0], { ...goodCopy[1], extra: 'unexpected' }]),
  JSON.stringify([goodCopy[0], { ...goodCopy[1], summary: 'https://evil.test' }]),
])('settles metered invalid output and stores no copy: %s', async (text) => {
  fake.generate.mockResolvedValue({ text, usageMetadata });
  await runNextDistributionPreview('draft');
  expect(rpcCalls()).toContain('settle_metered_ai_usage');
  expect(finish()).toMatchObject({ p_copies: null, p_error_code: 'INVALID_PREVIEW', p_retry: false });
});

it.each([
  [{ takeaway: 'https://extra.test' }, 'prohibited_copy', 'takeaway'],
  [{ summary: 42 }, 'invalid_shape', 'summary'],
] as const)('attributes a generated field failure to the matching channel', async (badField, reason, field) => {
  fake.generate.mockResolvedValue({ text: JSON.stringify([{ ...goodCopy[0], ...badField }, goodCopy[1]]), usageMetadata });
  await runNextDistributionPreview('draft');
  expect(finish()).toMatchObject({ p_copies: null, p_error_code: 'INVALID_PREVIEW',
    p_validation_reason: reason, p_validation_channel_id: 'li', p_validation_field: field });
});

it('keeps the diagnostic at batch level when copy IDs do not match', async () => {
  fake.generate.mockResolvedValue({ text: JSON.stringify([{ ...goodCopy[0], channelId: 'other' }, goodCopy[1]]), usageMetadata });
  await runNextDistributionPreview('draft');
  expect(finish()).toMatchObject({ p_copies: null, p_error_code: 'INVALID_PREVIEW',
    p_validation_reason: 'channel_mismatch', p_validation_channel_id: null, p_validation_field: null });
});

it('never claims or spends when no Buffer key is configured', async () => {
  vi.stubEnv('BUFFER_API_KEY', ' ');
  await expect(runNextDistributionPreview('draft')).resolves.toEqual({ processed: false });
  expect(fake.rpc).not.toHaveBeenCalled();
  expect(fake.generate).not.toHaveBeenCalled();
});

it.each(['missing lease', 'no destination', 'stale lease', 'wrong mode', 'no Gemini key', 'untrusted canonical origin', 'budget exhausted'])(
  'never calls Gemini for %s', async (condition) => {
    if (condition === 'no Gemini key') vi.stubEnv('GEMINI_API_KEY', '');
    if (condition === 'untrusted canonical origin') vi.stubEnv('SITE_URL', 'https://user@blog.example.org');
    fake.rpc.mockImplementation(async (name: string) => {
      if (name === 'claim_buffer_preview') return { error: null, data: condition === 'missing lease' ? null
        : condition === 'no destination' ? { ...claimed, channels: [] } : claimed };
      if (name === 'reserve_ai_usage' && condition === 'budget exhausted') return { data: null, error: { message: 'BUDGET_EXCEEDED' } };
      return { error: null, data: name === 'buffer_preview_is_current' && condition === 'stale lease' ? false : true };
    });
    await runNextDistributionPreview(condition === 'wrong mode' ? 'live' : 'draft');
    expect(fake.generate).not.toHaveBeenCalled();
    if (condition !== 'budget exhausted') expect(rpcCalls()).not.toContain('reserve_ai_usage');
    if (condition === 'budget exhausted') expect(finish()).toMatchObject({ p_error_code: 'BUDGET_EXCEEDED', p_retry: false });
  },
);

it('rechecks eligibility after reserving and settles zero if the event went stale before the model call', async () => {
  fake.rpc.mockResolvedValueOnce({ data: claimed, error: null })
    .mockResolvedValueOnce({ data: true, error: null })
    .mockResolvedValueOnce({ data: 'reservation', error: null })
    .mockResolvedValueOnce({ data: false, error: null });
  await runNextDistributionPreview('draft');
  expect(fake.generate).not.toHaveBeenCalled();
  expect(fake.rpc.mock.calls).toContainEqual(['settle_ai_usage', { p_reservation_id: 'reservation', p_actual_microusd: '0' }]);
});

it.each([1, 3])('encumbers unknown transient usage, retrying only within the bounded attempt limit (%i)', async (attempts) => {
  fake.rpc.mockResolvedValueOnce({ data: { ...claimed, job: { ...job, attempts } }, error: null });
  fake.generate.mockRejectedValue(Object.assign(new Error('untrusted provider details'), { status: 503 }));
  await runNextDistributionPreview('draft');
  expect(fake.rpc.mock.calls).toContainEqual(['settle_ai_usage', { p_reservation_id: 'reservation', p_actual_microusd: null }]);
  expect(finish()).toMatchObject({ p_copies: null, p_error_code: 'PREVIEW_FAILED', p_retry: attempts < 3 });
});

it('holds the estimate rather than recording zero spend if provider metadata omits token counts', async () => {
  fake.generate.mockResolvedValue({ text: JSON.stringify(goodCopy), usageMetadata: {} });
  await runNextDistributionPreview('draft');
  expect(fake.rpc.mock.calls).toContainEqual(['settle_ai_usage', { p_reservation_id: 'reservation', p_actual_microusd: null }]);
  expect(finish()).toMatchObject({ p_copies: null, p_error_code: 'PREVIEW_FAILED' });
});

it('rejects identical text suggested for different services', async () => {
  fake.generate.mockResolvedValue({ text: JSON.stringify([goodCopy[0], { ...goodCopy[0], channelId: 'x' }]), usageMetadata });
  await runNextDistributionPreview('draft');
  expect(finish()).toMatchObject({ p_copies: null, p_error_code: 'INVALID_PREVIEW' });
});

it('does not accept a valid snapshot if the claim binds another event from the same revision', async () => {
  fake.rpc.mockResolvedValueOnce({ data: { ...claimed,
    job: { ...job, publication_event_id: '2b408d98-ff16-4e16-835c-a35f01744bc6' } }, error: null });
  await runNextDistributionPreview('draft');
  expect(rpcCalls()).not.toContain('reserve_ai_usage');
  expect(fake.generate).not.toHaveBeenCalled();
});

it('treats a lease lost during reservation as normal stale work without calling the model', async () => {
  fake.rpc.mockResolvedValueOnce({ data: claimed, error: null })
    .mockResolvedValueOnce({ data: true, error: null })
    .mockResolvedValueOnce({ data: null, error: { message: 'STALE_LEASE' } });
  await expect(runNextDistributionPreview('draft')).resolves.toEqual({ processed: true });
  expect(fake.generate).not.toHaveBeenCalled();
  expect(finish()).toBeUndefined();
});

it.each(['http://localhost:3000', 'http://127.0.0.1:3000', 'http://[::1]:3000'])(
  'uses a deterministic %s canonical link for isolated local drafts', async site => {
    vi.stubEnv('SITE_URL', site);
    await runNextDistributionPreview('draft');
    expect(finish().p_copies[0].text).toContain(site + '/pt/artigos/publico');
  },
);

it.each(['http://localhost:3000', 'http://127.0.0.1:3000', 'http://[::1]:3000'])(
  'generates live test copy from %s only with local live enabled', async site => {
    vi.stubEnv('SITE_URL', site);
    vi.stubEnv('APP_ENV', 'development');
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('BUFFER_LIVE_ENABLED', 'true');
    vi.stubEnv('BUFFER_ALLOW_LOCAL_LIVE', 'true');
    fake.rpc.mockResolvedValueOnce({ data: { ...claimed, channels: [{ ...x, mode: 'live' }] }, error: null });
    fake.generate.mockResolvedValueOnce({ text: JSON.stringify(goodCopy.filter(copy => copy.channelId === 'x')), usageMetadata });
    await runNextDistributionPreview('live');
    expect(fake.generate).toHaveBeenCalledOnce();
    expect(finish().p_copies[0].text).toBe('X hook\n\nX summary\n\nA lição que fica: Check each stage.\n\nVeja o post completo em:\n' + site + '/pt/artigos/publico');
  },
);

it.each(['http://blog.example.org', 'http://192.168.0.20:3000', 'http://test.localhost:3000', 'http://127.0.0.2:3000'])(
  'never extends the local live HTTP exception to %s', async site => {
    vi.stubEnv('SITE_URL', site);
    vi.stubEnv('APP_ENV', 'development');
    vi.stubEnv('NODE_ENV', 'development');
    vi.stubEnv('BUFFER_LIVE_ENABLED', 'true');
    vi.stubEnv('BUFFER_ALLOW_LOCAL_LIVE', 'true');
    fake.rpc.mockResolvedValueOnce({ data: { ...claimed, channels: [{ ...x, mode: 'live' }] }, error: null });
    await runNextDistributionPreview('live');
    expect(rpcCalls()).not.toContain('reserve_ai_usage');
    expect(fake.generate).not.toHaveBeenCalled();
  },
);

it.each(['http://localhost:3000', 'https://localhost:444', 'https://127.0.0.2', 'http://blog.example.org'])(
  'never generates live copy for a loopback or HTTP origin %s', async site => {
    vi.stubEnv('SITE_URL', site);
    fake.rpc.mockResolvedValueOnce({ data: { ...claimed, channels: [{ ...x, mode: 'live' }] }, error: null });
    await runNextDistributionPreview('live');
    expect(rpcCalls()).not.toContain('reserve_ai_usage');
    expect(fake.generate).not.toHaveBeenCalled();
  },
);

it.each([
  ['missing candidate and total counts', { promptTokenCount: 10 }],
  ['zero candidate count with nonempty text', { promptTokenCount: 10, candidatesTokenCount: 0, thoughtsTokenCount: 1 }],
  ['negative candidates masked by positive thoughts', { promptTokenCount: 10, candidatesTokenCount: -2, thoughtsTokenCount: 4 }],
  ['fractional components whose sum is an integer', { promptTokenCount: 10, candidatesTokenCount: 2.5, thoughtsTokenCount: 0.5 }],
  ['malformed candidate count despite an aggregate total', { promptTokenCount: 10, candidatesTokenCount: null, totalTokenCount: 17 }],
  ['non-finite thought count', { promptTokenCount: 10, candidatesTokenCount: 6, thoughtsTokenCount: Infinity }],
  ['total smaller than declared component counts', { ...usageMetadata, totalTokenCount: 16 }],
  ['total covering thinking but no candidate output', { promptTokenCount: 10, thoughtsTokenCount: 7, totalTokenCount: 17 }],
])('encumbers the estimate and never saves copy with %s', async (_label, metadata) => {
  fake.generate.mockResolvedValue({ text: JSON.stringify(goodCopy), usageMetadata: metadata });
  await runNextDistributionPreview('draft');
  expect(rpcCalls()).not.toContain('settle_metered_ai_usage');
  expect(fake.rpc.mock.calls).toContainEqual(['settle_ai_usage', { p_reservation_id: 'reservation', p_actual_microusd: null }]);
  expect(finish()).toMatchObject({ p_copies: null, p_error_code: 'PREVIEW_FAILED' });
});

it('derives output tokens from documented total even if the candidate breakdown is unavailable', async () => {
  fake.generate.mockResolvedValue({ text: JSON.stringify(goodCopy), usageMetadata: { promptTokenCount: 10, totalTokenCount: 17 } });
  await runNextDistributionPreview('draft');
  expect(fake.rpc.mock.calls).toContainEqual(['settle_metered_ai_usage', {
    p_reservation_id: 'reservation', p_actual_microusd: '17', p_input_tokens: 10, p_output_tokens: 7, p_search_requests: 0,
  }]);
  expect(finish()).toMatchObject({ p_error_code: null });
});

it('settles known metered usage for empty output with explicit zero candidates', async () => {
  fake.generate.mockResolvedValue({ text: '', usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 0 } });
  await runNextDistributionPreview('draft');
  expect(fake.rpc.mock.calls).toContainEqual(['settle_metered_ai_usage', {
    p_reservation_id: 'reservation', p_actual_microusd: '10', p_input_tokens: 10, p_output_tokens: 0, p_search_requests: 0,
  }]);
  expect(finish()).toMatchObject({ p_error_code: 'INVALID_PREVIEW' });
});

it.each([401, 403])('releases a reservation for an explicit Gemini credential refusal (%i) without automatic retry', async (status) => {
  fake.generate.mockRejectedValue(new ApiError({ message: 'untrusted provider details', status }));
  await runNextDistributionPreview('draft');
  expect(fake.rpc.mock.calls).toContainEqual(['settle_ai_usage', { p_reservation_id: 'reservation', p_actual_microusd: '0' }]);
  expect(finish()).toMatchObject({ p_copies: null, p_error_code: 'AI_UNAVAILABLE', p_retry: false });
});

it('does not assume an arbitrary exception decorated with HTTP status was a Gemini credential refusal', async () => {
  fake.generate.mockRejectedValue(Object.assign(new Error('untrusted provider details'), { status: 401 }));
  await runNextDistributionPreview('draft');
  expect(fake.rpc.mock.calls).toContainEqual(['settle_ai_usage', { p_reservation_id: 'reservation', p_actual_microusd: null }]);
  expect(finish()).toMatchObject({ p_copies: null, p_error_code: 'PREVIEW_FAILED', p_retry: false });
});

it('allows identical copy for separate channels on the same service and binds distinct exact hashes', async () => {
  fake.rpc.mockResolvedValueOnce({ data: { ...claimed, channels: [li, { ...li, channelId: 'li2' }] }, error: null });
  fake.generate.mockResolvedValue({ text: JSON.stringify([goodCopy[0], { ...goodCopy[0], channelId: 'li2' }]), usageMetadata });
  await runNextDistributionPreview('draft');
  const [first, second] = finish().p_copies;
  expect(first.text).toBe(second.text);
  expect(first.previewHash).not.toBe(second.previewHash);
});

it('does not emit preview ready when the persisted lease is lost', async () => {
  const info = vi.spyOn(console, 'info').mockImplementation(() => {});
  try {
    await runNextDistributionPreview('draft');
    expect(info.mock.calls.flat().join(' ')).toContain('PREVIEW_READY');
    info.mockClear();
    const original = fake.rpc.getMockImplementation()!;
    fake.rpc.mockImplementation((name, args) => name === 'finish_buffer_preview'
      ? Promise.resolve({ data: false, error: null }) : original(name, args));
    await runNextDistributionPreview('draft');
    expect(info.mock.calls.flat().join(' ')).not.toContain('PREVIEW_READY');
  } finally { info.mockRestore(); }
});

it('keeps the hook and concrete summary when only the optional takeaway exceeds the local X limit', async () => {
  vi.stubEnv('SITE_URL', 'http://localhost:3000');
  const summary = 'Testei o worker com uma revisão do artigo e comparei o estado registrado no Studio com o que apareceu no Buffer. O pedido só foi aceito depois de atualizar a conexão do canal.';
  const hook = 'Rascunho não é post no ar.';
  const takeaway = 'Confirme cada etapa antes de chamar uma publicação de concluída.';
  fake.rpc.mockResolvedValueOnce({ data: { ...claimed, channels: [x], slug: 'dummy' }, error: null });
  fake.generate.mockResolvedValueOnce({ text: JSON.stringify([{ channelId: 'x', hook, summary, takeaway }]), usageMetadata });

  await runNextDistributionPreview('draft');

  expect(finish()).toMatchObject({ p_error_code: null, p_copies: [{ channelId: 'x',
    text: hook + '\n\n' + summary + '\n\nVeja o post completo em:\nhttp://localhost:3000/pt/artigos/dummy' }] });
});

it('treats an empty optional takeaway as absent', () => {
  expect(buildChannelCopy(event, x, 'Resumo concreto.', 'Gancho.', '  ').text)
    .toBe(buildChannelCopy(event, x, 'Resumo concreto.', 'Gancho.').text);
});

it('logs the exact validation category without logging the model output', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const privateModelText = 'SEGREDO_DE_TESTE ' + 'conteudo '.repeat(35);
  try {
    fake.generate.mockResolvedValueOnce({ text: JSON.stringify([goodCopy[0], { ...goodCopy[1], summary: privateModelText }]), usageMetadata });
    await runNextDistributionPreview('draft');
    expect(finish()).toMatchObject({ p_copies: null, p_error_code: 'INVALID_PREVIEW' });
    expect(log.mock.calls.some(([line]) => typeof line === 'string' && line.includes('"code":"INVALID_PREVIEW"')
      && line.includes('"previewValidation":"copy_too_long"'))).toBe(true);
    expect(JSON.stringify(log.mock.calls)).not.toContain('SEGREDO_DE_TESTE');
  } finally { log.mockRestore(); }
});

it('uses the same ten-word opening rule for copy and editor regardless of total length', () => {
  const hook = 'Um  dois\ttrês quatro cinco seis sete oito nove dez onze'.replace('\t', ' ');
  expect(copyWordCount(hook)).toBe(11);
  expect(copyWordCount('   ')).toBe(0);
  const copy = validateCopy({ hook, summary: 'Resumo curto.' }, 'twitter', 'https://blog.com/artigo', 'pt');
  expect(copy).toMatchObject({ reason: 'hook_too_long', field: 'hook' });
  expect(copy.units).toBeLessThan(copy.limit);
});

it('gives the model the same X space that validation allows for a loopback URL', async () => {
  const local = { ...event, canonicalUrl: 'http://127.0.0.2:3000/pt/artigos/publico' };
  const transport = vi.fn<GeminiTransport>(async () => ({ text: JSON.stringify([goodCopy[1]]), usageMetadata }));
  const config = { apiKey: '', model: 'fake', monthly: BigInt(0), inputPerMillion: BigInt(0), outputPerMillion: BigInt(0), searchPerRequest: null };
  await generateDistributionPreview(local, [x], new AbortController().signal, config, transport);
  // The transport receives the same serialized prompt the real provider gets.
  const payload = JSON.parse(String(transport.mock.calls[0][0].contents));
  const budget = payload.channels[0].maxCopyUnits as number;
  expect(validateCopy({ hook: 'h', summary: 'a'.repeat(budget - 1) }, 'twitter', local.canonicalUrl, 'pt').reason).toBeNull();
  expect(validateCopy({ hook: 'h', summary: 'a'.repeat(budget) }, 'twitter', local.canonicalUrl, 'pt').reason).toBe('copy_too_long');
});

it('can run the frozen prompt baseline without channel profiles', async () => {
  const transport = vi.fn<GeminiTransport>(async () => ({ text: JSON.stringify([goodCopy[1]]), usageMetadata }));
  const config = { apiKey: '', model: 'fake', monthly: BigInt(0), inputPerMillion: BigInt(0), outputPerMillion: BigInt(0), searchPerRequest: null };
  await generateDistributionPreview(event, [x], new AbortController().signal, config, transport, 'baseline');
  const [{ contents, config: requestConfig }] = transport.mock.calls[0];
  expect(requestConfig?.systemInstruction).toContain('what I tried or investigated and what happened');
  expect(requestConfig?.systemInstruction).not.toContain('X (twitter):');
  expect(JSON.parse(String(contents)).channels[0]).not.toHaveProperty('maxCopyUnitsWithTakeaway');
});

it('uses a complete compact X candidate when the primary is too long even without its takeaway', async () => {
  const compact = { hook: 'Fila não é publicação.', summary: 'Conferi o calendário e vi que o post ainda estava agendado.' };
  fake.generate.mockResolvedValueOnce({ text: JSON.stringify([goodCopy[0], {
    ...goodCopy[1], summary: 'Este resumo não cabe no X. '.repeat(18), compact,
  }]), usageMetadata });
  await expect(runNextDistributionPreview('draft')).resolves.toEqual({ processed: true });
  expect(fake.generate).toHaveBeenCalledTimes(1);
  expect(finish()).toMatchObject({ p_error_code: null, p_copies: [
    { channelId: 'x', text: compact.hook + '\n\n' + compact.summary + '\n\nVeja o post completo em:\n' + event.canonicalUrl, fields: compact },
    { channelId: 'li', fields: { hook: goodCopy[0].hook, summary: goodCopy[0].summary } },
  ] });
});

it('keeps the primary when it fits and does not mask unsafe or invalid alternatives', async () => {
  const compact = { hook: 'Compacto', summary: 'Versão curta.' };
  fake.generate.mockResolvedValueOnce({ text: JSON.stringify([goodCopy[0], { ...goodCopy[1], compact }]), usageMetadata });
  await runNextDistributionPreview('draft');
  expect(finish().p_copies[0].fields).toMatchObject({ hook: 'X hook', takeaway: 'Check each stage.' });

  fake.rpc.mockClear();
  fake.generate.mockResolvedValueOnce({ text: JSON.stringify([goodCopy[0], {
    ...goodCopy[1], summary: 'h'.repeat(350), compact: { ...compact, summary: 'https://evil.test' },
  }]), usageMetadata });
  await runNextDistributionPreview('draft');
  expect(finish()).toMatchObject({ p_error_code: 'INVALID_PREVIEW', p_validation_reason: 'copy_too_long' });

  fake.rpc.mockClear();
  fake.generate.mockResolvedValueOnce({ text: JSON.stringify([goodCopy[0], {
    ...goodCopy[1], summary: 'https://evil.test', compact,
  }]), usageMetadata });
  await runNextDistributionPreview('draft');
  expect(finish()).toMatchObject({ p_error_code: 'INVALID_PREVIEW', p_validation_reason: 'prohibited_copy' });
});
