import { describe, expect, it, vi } from 'vitest';
import { readBufferConfig } from '@/features/distribution/config';
import { BufferClient } from '@/features/distribution/buffer-client';

const key = 'private-Buffer-credential-123';
const timestamp = '2026-12-16T03:00:00Z';
const post = { id: 'post-1', channelId: 'channel-1', status: 'draft', text: 'Exact draft',
  createdAt: timestamp, dueAt: null, sentAt: null, externalLink: null };
const input = { channelId: post.channelId, text: post.text, mode: 'draft' } as const;
const channel = { id: 'channel-1', organizationId: 'org-1', name: 'name', displayName: 'Display',
  service: 'twitter', isDisconnected: false, isLocked: false, isQueuePaused: false,
  allowedActions: ['scheduleUpdates', 'readUpdates'] };
const json = (data: unknown) => Response.json({ data });
const receipt = (value: unknown) => json({ createPost: { __typename: 'PostActionSuccess', post: value } });

function setup(mode: 'draft' | 'live' = 'draft', timeoutMs?: number) {
  const fetch = vi.fn<typeof globalThis.fetch>();
  return { fetch, client: new BufferClient({ apiKey: key, mode }, { fetch, timeoutMs }) };
}

describe('Buffer config', () => {
  it('requires a nonblank key', () => {
    expect(readBufferConfig({})).toBeNull();
    expect(readBufferConfig({ BUFFER_API_KEY: '   ' })).toBeNull();
  });

  it.each([
    [{}, 'draft'],
    [{ NODE_ENV: 'production', BUFFER_LIVE_ENABLED: 'true' }, 'draft'],
    [{ VERCEL_ENV: 'production', NODE_ENV: 'production', BUFFER_LIVE_ENABLED: 'true' }, 'draft'],
    [{ APP_ENV: 'prodution', NODE_ENV: 'production', BUFFER_LIVE_ENABLED: 'true' }, 'draft'],
    [{ APP_ENV: 'preview', NODE_ENV: 'development', BUFFER_LIVE_ENABLED: 'true', BUFFER_ALLOW_LOCAL_LIVE: 'true' }, 'draft'],
    [{ APP_ENV: 'production', NODE_ENV: 'production', BUFFER_LIVE_ENABLED: 'TRUE' }, 'draft'],
    [{ APP_ENV: 'production', NODE_ENV: 'production', BUFFER_LIVE_ENABLED: 'true' }, 'live'],
    [{ APP_ENV: 'production', NODE_ENV: 'development', BUFFER_LIVE_ENABLED: 'true' }, 'draft'],
    [{ APP_ENV: 'development', NODE_ENV: 'development', BUFFER_LIVE_ENABLED: 'true' }, 'draft'],
    [{ APP_ENV: 'development', NODE_ENV: 'development', BUFFER_ALLOW_LOCAL_LIVE: 'true' }, 'draft'],
    [{ APP_ENV: 'development', NODE_ENV: 'production', BUFFER_LIVE_ENABLED: 'true', BUFFER_ALLOW_LOCAL_LIVE: 'true' }, 'draft'],
    [{ APP_ENV: 'development', NODE_ENV: 'development', BUFFER_LIVE_ENABLED: 'true', BUFFER_ALLOW_LOCAL_LIVE: 'true' }, 'live'],
  ])('selects the expected delivery mode for %j', (env, mode) => {
    expect(readBufferConfig({ BUFFER_API_KEY: key, ...env })).toEqual({ apiKey: key, mode });
  });
});

describe('Buffer GraphQL transport', () => {
  it('cancels only the requested Buffer ID and requires a matching success receipt', async () => {
    const { client, fetch } = setup();
    fetch.mockResolvedValueOnce(json({ deletePost: { __typename: 'DeletePostSuccess', id: 'post-1' } }))
      .mockResolvedValueOnce(json({ deletePost: { __typename: 'DeletePostSuccess', id: 'other' } }))
      .mockResolvedValueOnce(json({ deletePost: { __typename: 'NotFoundError' } }));
    await expect(client.deletePost('post-1')).resolves.toBeUndefined();
    expect(JSON.parse(fetch.mock.calls[0][1]!.body as string)).toMatchObject({
      query: expect.stringContaining('deletePost(input: $input)'), variables: { input: { id: 'post-1' } },
    });
    await expect(client.deletePost('post-1')).rejects.toMatchObject({ code: 'unknown_effect' });
    await expect(client.deletePost('post-1')).rejects.toMatchObject({ code: 'unknown_effect' });
  });
  it('discovers organization channels with fixed HTTPS, Bearer, and no redirects', async () => {
    const { client, fetch } = setup();
    fetch.mockResolvedValueOnce(json({ account: { id: 'account-1', organizations: [{ id: 'org-1', name: 'Org' }] } }))
      .mockResolvedValueOnce(json({ channels: [channel, { ...channel, id: 'other', service: 'instagram' }] }));
    const account = await client.discover();
    expect(account).toEqual({ id: 'account-1', organizations: [{ id: 'org-1', name: 'Org', channels: [channel] }] });
    const [url, request] = fetch.mock.calls[1];
    expect(url).toBe('https://api.buffer.com');
    expect(request).toMatchObject({ method: 'POST', redirect: 'error', headers: { Authorization: `Bearer ${key}` } });
    expect(JSON.parse(request!.body as string)).toMatchObject({
      query: expect.stringContaining('channels(input: $input)'), variables: { input: { organizationId: 'org-1' } },
    });
    expect(request!.body).not.toContain(key);
    expect(JSON.stringify(account)).not.toContain(key);
    expect(JSON.stringify(client)).not.toContain(key);
  });

  it.each([
    [{ ...channel, service: 'unrecognized' }],
    [{ ...channel, organizationId: 'wrong-org' }],
    [{ ...channel, allowedActions: ['unrecognized'] }],
    [{ ...channel, displayName: key }],
  ])('fails closed on malformed or leaking channel discovery', async (unexpected) => {
    const { client, fetch } = setup();
    fetch.mockResolvedValueOnce(json({ account: { id: 'account-1', organizations: [{ id: 'org-1', name: 'Org' }] } }))
      .mockResolvedValueOnce(json({ channels: [unexpected] }));
    await expect(client.discover()).rejects.toMatchObject({ code: 'invalid_response' });
  });

  it.each([[401, 'invalid_key'], [403, 'insufficient_scope'], [429, 'rate_limited'],
    [503, 'unavailable'], [302, 'invalid_response']])('classifies HTTP %s for a read', async (status, code) => {
    const { client, fetch } = setup();
    fetch.mockResolvedValueOnce(new Response(key, { status, headers: { Location: 'https://elsewhere.example' } }));
    await expect(client.discover()).rejects.toMatchObject({ code, message: expect.not.stringContaining(key) });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each([['UNAUTHORIZED', 'invalid_key'], ['FORBIDDEN', 'insufficient_scope'],
    ['RATE_LIMIT_EXCEEDED', 'rate_limited'], ['UNEXPECTED', 'unavailable'],
    ['OTHER', 'invalid_response']])('rejects GraphQL errors even with HTTP 200 and partial data', async (error, code) => {
    const { client, fetch } = setup();
    fetch.mockResolvedValueOnce(Response.json({ data: {}, errors: [{ message: key, extensions: { code: error } }] }));
    await expect(client.discover()).rejects.toMatchObject({ code, message: expect.not.stringContaining(key) });
  });

  it('surfaces the throttling signal for a GraphQL mutation without treating it as a definite rejection', async () => {
    const { client, fetch } = setup();
    fetch.mockResolvedValueOnce(Response.json({
      data: { createPost: null }, errors: [{ extensions: { code: 'RATE_LIMIT_EXCEEDED' } }],
    }));
    await expect(client.createPost(input)).rejects.toMatchObject({ code: 'rate_limited' });
    expect(client.rateLimited).toBe(true);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('retains only verified account and organization IDs if a later channel query fails', async () => {
    const { client, fetch } = setup();
    fetch.mockResolvedValueOnce(json({ account: { id: 'new-account', organizations: [{ id: 'new-org', name: 'Private organization' }] } }))
      .mockResolvedValueOnce(new Response('raw provider error', { status: 403 }));
    await expect(client.discover()).rejects.toMatchObject({
      code: 'insufficient_scope', verifiedIdentity: { id: 'new-account', organizations: [{ id: 'new-org' }] },
    });
  });

  it('sets explicit draft and live queue inputs without treating acceptance as publication', async () => {
    for (const mode of ['draft', 'live'] as const) {
      const { client, fetch } = setup(mode);
      const status = mode === 'draft' ? 'draft' : 'scheduled';
      fetch.mockResolvedValueOnce(receipt({ ...post, status }));
      expect(await client.createPost({ ...input, mode })).toMatchObject({ id: post.id, status });
      expect(JSON.parse(fetch.mock.calls[0][1]!.body as string).variables.input).toEqual({
        channelId: post.channelId, text: post.text, assets: [], needsApproval: false, aiAssisted: true,
        mode: 'addToQueue', schedulingType: 'automatic', saveToDraft: mode === 'draft',
      });
    }
  });

  it('never upgrades drafts and does not allow live calls under a draft-only config', async () => {
    const draft = setup();
    await expect(draft.client.createPost({ ...input, mode: 'live' })).rejects.toMatchObject({ code: 'rejected' });
    expect(draft.fetch).not.toHaveBeenCalled();
    const live = setup('live');
    live.fetch.mockResolvedValueOnce(receipt(post));
    await live.client.createPost(input);
    expect(JSON.parse(live.fetch.mock.calls[0][1]!.body as string).variables.input.saveToDraft).toBe(true);
  });

  it.each([['InvalidInputError', 'rejected'], ['UnauthorizedError', 'insufficient_scope'],
    ['LimitReachedError', 'rejected'], ['MutationError', 'unknown_effect'],
    ['RestProxyError', 'unknown_effect'], ['UnexpectedError', 'unknown_effect']])('classifies the %s union response without echoing it', async (typename, code) => {
    const { client, fetch } = setup();
    fetch.mockResolvedValueOnce(json({ createPost: { __typename: typename, message: key, link: key } }));
    await expect(client.createPost(input)).rejects.toMatchObject({ code, message: expect.not.stringContaining(key) });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    { ...post, id: '' }, { ...post, channelId: 'wrong' }, { ...post, status: 'nope' }, { ...post, status: 'scheduled' },
    { ...post, text: `${post.text} ` },
  ])('never retries an invalid mutation receipt with possible side effects', async (invalidPost) => {
    const { client, fetch } = setup();
    fetch.mockResolvedValueOnce(receipt(invalidPost));
    await expect(client.createPost(input)).rejects.toMatchObject({ code: 'unknown_effect' });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('marks post writes with uncertain HTTP/GraphQL results as unknown', async () => {
    for (const response of [new Response(null, { status: 502 }), Response.json({ data: { createPost: {
      __typename: 'PostActionSuccess', post } }, errors: [{ extensions: { code: 'FORBIDDEN' }, path: ['createPost','post'] }] })]) {
      const { client, fetch } = setup();
      fetch.mockResolvedValueOnce(response);
      await expect(client.createPost(input)).rejects.toMatchObject({ code: 'unknown_effect' });
      expect(fetch).toHaveBeenCalledTimes(1);
    }
  });

  it.each(['UNAUTHORIZED', 'UNEXPECTED'])(
    'does not retry a mutation with an HTTP 200 %s GraphQL error',
    async code => {
      const { client, fetch } = setup();
      fetch.mockResolvedValueOnce(Response.json({ data: null, errors: [{ extensions: { code } }] }));
      await expect(client.createPost(input)).rejects.toMatchObject({ code: 'unknown_effect' });
      expect(fetch).toHaveBeenCalledTimes(1);
    },
  );

  it('times out both a hanging request and a hanging response body', async () => {
    const a = setup('draft', 10);
    a.fetch.mockImplementationOnce(() => new Promise(() => {}));
    await expect(a.client.createPost(input)).rejects.toMatchObject({ code: 'unknown_effect' });
    expect(a.fetch.mock.calls[0][1]?.signal?.aborted).toBe(true);
    const b = setup('draft', 10);
    b.fetch.mockResolvedValueOnce(new Response(new ReadableStream()));
    await expect(b.client.discover()).rejects.toMatchObject({ code: 'unavailable' });
  });

  it.each(['not json', 'X'.repeat(300_000)])('rejects a malformed or oversized response without a trusted length', async (body) => {
    const { client, fetch } = setup();
    fetch.mockResolvedValueOnce(new Response(body));
    await expect(client.discover()).rejects.toMatchObject({ code: 'invalid_response' });
  });

  it.each(['draft', 'needs_approval', 'scheduled', 'sending', 'sent', 'error'])('reads and preserves post status %s by ID', async (status) => {
    const { client, fetch } = setup();
    fetch.mockResolvedValueOnce(json({ post: { ...post, status, externalLink: 'javascript:alert(1)' } }));
    await expect(client.getPost(post.id)).resolves.toMatchObject({ status, externalLink: null });
    expect(JSON.parse(fetch.mock.calls[0][1]!.body as string).variables).toEqual({ input: { id: post.id } });
  });

  it('returns only trusted external HTTPS links and rejects mismatched post IDs', async () => {
    const { client, fetch } = setup();
    fetch.mockResolvedValueOnce(json({ post: { ...post, status: 'sent', externalLink: 'https://x.com/name/status/123' } }))
      .mockResolvedValueOnce(json({ post: { ...post, id: 'wrong' } }));
    await expect(client.getPost(post.id)).resolves.toMatchObject({ externalLink: 'https://x.com/name/status/123' });
    await expect(client.getPost(post.id)).rejects.toMatchObject({ code: 'invalid_response' });
  });

  it('only returns a bounded, complete recent set from the exact channel for reconciliation', async () => {
    const { client, fetch } = setup();
    const payload = (hasNextPage: boolean) => json({ posts: { edges: [{ node: post }], pageInfo: { hasNextPage } } });
    fetch.mockResolvedValueOnce(payload(false)).mockResolvedValueOnce(payload(true));
    await expect(client.listRecentPosts(post.channelId, timestamp, 'org-1')).resolves.toEqual([post]);
    expect(JSON.parse(fetch.mock.calls[0][1]!.body as string).variables.input).toEqual({
      organizationId: 'org-1', filter: { channelIds: [post.channelId], createdAt: { start: timestamp } },
    });
    await expect(client.listRecentPosts(post.channelId, timestamp, 'org-1')).rejects.toMatchObject({ code: 'invalid_response' });
  });
  it.each([
    { reason: 'wrong channel', nodes: [{ ...post, channelId: 'wrong' }] },
    { reason: 'old post', nodes: [{ ...post, createdAt: '2026-12-16T02:59:59.999Z' }] },
    { reason: 'duplicate ID', nodes: [post, { ...post, text: 'different' }] },
  ])('rejects a recent results page with $reason', async ({ nodes }) => {
    const { client, fetch } = setup();
    fetch.mockResolvedValueOnce(json({
      posts: { edges: nodes.map(node => ({ node })), pageInfo: { hasNextPage: false } },
    }));
    await expect(client.listRecentPosts(post.channelId, timestamp, 'org-1'))
      .rejects.toMatchObject({ code: 'invalid_response' });
  });

});
