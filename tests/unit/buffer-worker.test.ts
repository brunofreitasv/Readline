import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BufferError, type BufferAccount, type BufferPostReceipt } from '@/features/distribution/buffer-client';
import type { BufferConfig } from '@/features/distribution/config';
import { dispatchNextBufferDestination, reconcileNextBufferPost, refreshBufferHealth,
  type BufferWorkerClient, type BufferWorkerGateway } from '@/features/distribution/worker';
const mockStorage = vi.hoisted(() => ({ rpc: vi.fn().mockImplementation(() => ({ abortSignal: async () => ({ data: true, error: null }) })) }));
vi.mock('@/lib/supabase/admin', () => ({createAdminClient: () => ({rpc: mockStorage.rpc})}));

const draft: BufferConfig = { apiKey: 'fixture', mode: 'draft' };
const live: BufferConfig = { apiKey: 'fixture', mode: 'live' };
const now = new Date('2026-12-16T12:00:00.000Z');
const expiration = '2026-12-16T12:01:00.000Z';
const destination: NonNullable<Awaited<ReturnType<BufferWorkerGateway['claimBufferDestination']>>> = {
  ownerId: 'owner', eventId: 'event', accountId: 'account', organizationId: 'org',
  channelId: 'channel', channelName: 'channel', service: 'twitter', generation: 2, mode: 'draft',
  requiresApproval: true, approvedAt: now.toISOString(), status: 'ready',
  previewVersion: 1, previewFields: null, validationReason: null, validationField: null, canEditPreview: false,
  previewHash: 'a'.repeat(64), previewText: 'Exact approved copy\nhttps://blog.example/pt/artigos/verificacao',
  armedAt: null, checkedAt: null, dueAt: null, sentAt: null, canConsult: false, providerPostId: null, providerStatus: null, externalUrl: null, errorCode: null,
  leaseToken: 'lease', leaseStartedAt: now.toISOString(), leaseUntil: expiration, attempts: 1, reconcileAttempts: 0, settingsGeneration: 2,
};

const arm = { ...destination, status: 'armed' as const, armedAt: now.toISOString() };
const receipt: BufferPostReceipt = {
  id: 'post', channelId: 'channel', text: destination.previewText!, status: 'draft',
  createdAt: now.toISOString(), dueAt: null, sentAt: null, externalLink: null,
};
const account: BufferAccount = {
  id: 'account', organizations: [{ id: 'org', name: 'Org', channels: [{
    id: 'channel', organizationId: 'org', name: 'Channel', displayName: null,
    service: 'twitter', isDisconnected: false, isLocked: false, isQueuePaused: false,
    allowedActions: ['readUpdates', 'scheduleUpdates'],
  }] }],
};

function setup() {
  const gateway = {
    claimBufferDestination: vi.fn<BufferWorkerGateway['claimBufferDestination']>().mockResolvedValue(destination),
    armBufferDestination: vi.fn<(claimed: typeof destination) => Promise<typeof destination | null>>().mockResolvedValue(arm),
    armBufferDestinationV2: async (claimed: typeof destination) => {
      const armed = await gateway.armBufferDestination(claimed);
      return armed ? {allowed:true as const,destination:armed} : {allowed:false as const,code:'LEASE_LOST' as const};
    },
    deferBufferDestination: vi.fn<BufferWorkerGateway['deferBufferDestination']>().mockResolvedValue(true),
    finishBufferDestination: vi.fn<BufferWorkerGateway['finishBufferDestination']>().mockResolvedValue(true),
    claimBufferReconciliation: vi.fn<BufferWorkerGateway['claimBufferReconciliation']>().mockResolvedValue(null),
    reconcileBufferDestination: vi.fn<BufferWorkerGateway['reconcileBufferDestination']>().mockResolvedValue(true),
    nextBufferHealthCheck: vi.fn<BufferWorkerGateway['nextBufferHealthCheck']>().mockResolvedValue(null),
    storeBufferHealth: vi.fn<BufferWorkerGateway['storeBufferHealth']>().mockResolvedValue(true),
  };
  const client = {
    discover: vi.fn<BufferWorkerClient['discover']>().mockResolvedValue(structuredClone(account)),
    createPost: vi.fn<BufferWorkerClient['createPost']>().mockResolvedValue(receipt),
    getPost: vi.fn<BufferWorkerClient['getPost']>().mockResolvedValue(receipt),
  };
  const run = (config = draft) => dispatchNextBufferDestination(config, gateway, client, () => now);
  return { gateway, client, run };
}

beforeEach(() => {
  vi.stubEnv('SITE_URL', 'https://blog.example');
});
afterEach(() => vi.unstubAllEnvs());

it.each([
  { environment: 'production', runtime: 'production', local: 'false', site: 'http://localhost:3000', sends: false },
  { environment: 'development', runtime: 'development', local: 'false', site: 'http://localhost:3000', sends: false },
  { environment: 'development', runtime: 'development', local: 'true', site: 'http://localhost:3001', sends: false },
  { environment: 'development', runtime: 'development', local: 'true', site: 'http://localhost:3000', sends: true },
])('fences a queued localhost preview in $environment (opt-in $local, site $site)', async ({ environment, runtime, local, site, sends }) => {
  vi.stubEnv('APP_ENV', environment);
  vi.stubEnv('NODE_ENV', runtime);
  vi.stubEnv('BUFFER_LIVE_ENABLED', 'true');
  vi.stubEnv('BUFFER_ALLOW_LOCAL_LIVE', local);
  vi.stubEnv('SITE_URL', site);
  const { gateway, client, run } = setup();
  const previewText = 'Hook\n\nSummary\n\nhttp://localhost:3000/pt/artigos/verificacao';
  const claimed = { ...destination, mode: 'live' as const, previewText };
  gateway.claimBufferDestination.mockResolvedValueOnce(claimed);
  gateway.armBufferDestination.mockResolvedValueOnce({ ...arm, mode: 'live', previewText });
  client.createPost.mockResolvedValueOnce({ ...receipt, status: 'scheduled', text: previewText });
  expect(await run(live)).toBe(true);
  if (sends) {
    expect(client.createPost).toHaveBeenCalledExactlyOnceWith({ channelId: claimed.channelId, mode: 'live', text: previewText });
  } else {
    expect(client.discover).not.toHaveBeenCalled();
    expect(gateway.armBufferDestination).not.toHaveBeenCalled();
    expect(client.createPost).not.toHaveBeenCalled();
  }
});

describe('Buffer one-time dispatch', () => {
  it('uses the exact atomically armed copy and persists actual draft status', async () => {
    const { gateway, client, run } = setup();
    expect(await run()).toBe(true);
    expect(gateway.armBufferDestination).toHaveBeenCalledWith(destination);
    expect(gateway.storeBufferHealth.mock.invocationCallOrder[0]).toBeLessThan(gateway.armBufferDestination.mock.invocationCallOrder[0]);
    expect(gateway.armBufferDestination.mock.invocationCallOrder[0]).toBeLessThan(client.createPost.mock.invocationCallOrder[0]);
    expect(client.createPost).toHaveBeenCalledExactlyOnceWith({ channelId: 'channel', text: arm.previewText, mode: 'draft' });
    expect(gateway.finishBufferDestination).toHaveBeenCalledWith(arm, expect.objectContaining({
      outcome: 'accepted', providerPostId: 'post', providerStatus: 'draft',
    }));
  });

  it.each([-5_500, 6_000])('uses the database lease for dispatch health when the worker clock differs by %d ms', async (offset) => {
    const { gateway, client } = setup();
    // PostgreSQL precision matters: rounding this down to milliseconds also fails the fence.
    const leaseStartedAt = '2026-12-16T12:00:00.000123+00:00';
    const claimed = { ...destination, leaseStartedAt };
    gateway.claimBufferDestination.mockResolvedValueOnce(claimed);
    gateway.armBufferDestination.mockImplementationOnce(async () =>
      gateway.storeBufferHealth.mock.lastCall?.[0].checkedAt === leaseStartedAt ? { ...arm, leaseStartedAt } : null);

    await expect(dispatchNextBufferDestination(draft, gateway, client, () => new Date(now.valueOf() + offset))).resolves.toBe(true);
    expect(gateway.storeBufferHealth).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ checkedAt: leaseStartedAt }));
    expect(client.discover.mock.invocationCallOrder[0]).toBeLessThan(gateway.storeBufferHealth.mock.invocationCallOrder[0]);
    expect(client.createPost).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ mode: 'draft' }));
  });

  it.each(['scheduled', 'sent'] as const)('persists true %s status on matching live intent', async (status) => {
    const { gateway, client, run } = setup();
    gateway.claimBufferDestination.mockResolvedValueOnce({ ...destination, mode: 'live' });
    gateway.armBufferDestination.mockResolvedValueOnce({ ...arm, mode: 'live' });
    client.createPost.mockResolvedValueOnce({ ...receipt, status });
    await run(live);
    expect(client.createPost).toHaveBeenCalledWith(expect.objectContaining({ mode: 'live' }));
    expect(gateway.finishBufferDestination).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ outcome: 'accepted', providerStatus: status }));
  });

  it('never sends when the arm is for another preview version even if the text and hash match', async () => {
    const { gateway, client, run } = setup();
    gateway.armBufferDestination.mockResolvedValueOnce({ ...arm, previewVersion: arm.previewVersion + 1 });
    expect(await run()).toBe(true);
    expect(client.createPost).not.toHaveBeenCalled();
    expect(gateway.finishBufferDestination).not.toHaveBeenCalled();
  });

  it.each(['withdrawn/replaced', 'disabled', 'generation changed', 'approval hash changed'])('never sends if atomic arm denies %s', async () => {
    const { gateway, client, run } = setup();
    gateway.armBufferDestination.mockResolvedValue(null);
    expect(await run()).toBe(true);
    expect(client.createPost).not.toHaveBeenCalled();
  });

  it('does not mutate on a lost arm acknowledgement', async () => {
    const { gateway, client, run } = setup();
    gateway.armBufferDestination.mockRejectedValueOnce(new Error('arm acknowledgement lost'));
    await expect(run()).rejects.toThrow('arm acknowledgement lost');
    expect(client.createPost).not.toHaveBeenCalled();
  });

  it('permits exactly one create even when two workers are handed the same claim', async () => {
    const { gateway, client, run } = setup();
    gateway.armBufferDestination.mockReset().mockResolvedValueOnce(arm).mockResolvedValueOnce(null);
    await Promise.all([run(), run()]);
    expect(client.createPost).toHaveBeenCalledOnce();
  });

  it('never upgrades a draft intent to a live post or sends a live intent with draft configuration', async () => {
    const { gateway, client, run } = setup();
    await run(live);
    gateway.claimBufferDestination.mockResolvedValueOnce({ ...destination, mode: 'live' });
    await run(draft);
    expect(client.discover).not.toHaveBeenCalled();
    expect(client.createPost).not.toHaveBeenCalled();
  });

  it.each([{ mode: 'live' as const }, { previewText: 'changed' }, { previewHash: 'wrong' },
    { leaseToken: 'wrong' }, { leaseUntil: now.toISOString() }])('does not submit a corrupted or expired arm (%j)', async (change) => {
    const { gateway, client, run } = setup();
    gateway.armBufferDestination.mockResolvedValueOnce({ ...arm, ...change });
    await run();
    expect(client.createPost).not.toHaveBeenCalled();
  });

  it('blocks when health observation loses its generation/time comparison', async () => {
    const { gateway, client, run } = setup();
    gateway.storeBufferHealth.mockResolvedValueOnce(false);
    await run();
    expect(gateway.armBufferDestination).not.toHaveBeenCalled();
    expect(client.createPost).not.toHaveBeenCalled();
  });

  it.each(['account', 'org', 'service', 'disconnected', 'locked', 'paused', 'permission'] as const)('blocks %s mismatch', async (case_) => {
    const { gateway, client, run } = setup();
    const current = structuredClone(account);
    const channel = current.organizations[0].channels[0];
    switch (case_) {
      case 'account': current.id = 'other'; break;
      case 'org': current.organizations = []; break;
      case 'service': channel.service = 'linkedin'; break;
      case 'disconnected': channel.isDisconnected = true; break;
      case 'locked': channel.isLocked = true; break;
      case 'paused': channel.isQueuePaused = true; break;
      case 'permission': channel.allowedActions = ['readUpdates']; break;
    }
    client.discover.mockResolvedValueOnce(current);
    await run();
    expect(gateway.armBufferDestination).not.toHaveBeenCalled();
    expect(client.createPost).not.toHaveBeenCalled();
  });

  it.each(['unknown_effect', 'unavailable', 'invalid_response', 'rate_limited'] as const)(
    'marks ambiguous mutation %s uncertain and never retries the create', async (code) => {
      const { gateway, client, run } = setup();
      gateway.claimBufferDestination.mockReset().mockResolvedValueOnce(destination).mockResolvedValueOnce(null);
      client.createPost.mockRejectedValueOnce(new BufferError(code));
      await run();
      expect(gateway.finishBufferDestination).toHaveBeenCalledWith(arm, expect.objectContaining({ outcome: 'uncertain' }));
      expect(await run()).toBe(false);
      expect(client.createPost).toHaveBeenCalledOnce();
    });

  it('allows explicit definite rejection but never retries an armed mutation', async () => {
    const { gateway, client, run } = setup();
    client.createPost.mockRejectedValueOnce(new BufferError('rejected'));
    await run();
    expect(gateway.finishBufferDestination).toHaveBeenCalledWith(arm, expect.objectContaining({ outcome: 'rejected' }));
    expect(gateway.deferBufferDestination).not.toHaveBeenCalled();
  });

  it.each([
    { id: 'replacement-account', organizations: [] },
    { id: account.id, organizations: [] },
    { id: 'replacement-account', organizations: account.organizations },
  ])('invalidates the old binding when discovery successfully observes %j', async (observed) => {
    const { gateway, client, run } = setup();
    client.discover.mockResolvedValueOnce(observed);
    await run();
    expect(gateway.storeBufferHealth).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      health: 'binding_lost', observedAccountId: observed.id, boundOrganizationId: destination.organizationId,
      expectedGeneration: destination.generation,
    }));
    expect(client.createPost).not.toHaveBeenCalled();
  });

  it.each([
    { id: 'changed', orgId: 'other', expected: 'binding_lost' },
    { id: 'account', orgId: 'org', expected: 'rate_limited' },
  ])('uses verified identity even when channel discovery fails: $expected', async ({ id, orgId, expected }) => {
    const { gateway, client, run } = setup();
    const failed = new BufferError('rate_limited', { id, organizations: [{ id: orgId }] });
    client.discover.mockRejectedValueOnce(failed);
    await run();
    expect(gateway.storeBufferHealth).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ health: expected }));
    expect(client.createPost).not.toHaveBeenCalled();
  });

  it('does not clear a binding on an unverified auth/scope failure', async () => {
    const { gateway, client, run } = setup();
    client.discover.mockRejectedValueOnce(new BufferError('insufficient_scope'));
    await run();
    expect(gateway.storeBufferHealth).toHaveBeenCalledWith({
      health: 'insufficient_scope', ownerId: destination.ownerId, expectedGeneration: 2, checkedAt: now.toISOString(),
    });
  });

  it('never trusts a different channel or impossible live status returned for a draft create', async () => {
    const { gateway, client, run } = setup();
    client.createPost.mockResolvedValueOnce({ ...receipt, channelId: 'different' }).mockResolvedValueOnce({ ...receipt, status: 'sent' });
    await run();
    await run();
    expect(gateway.finishBufferDestination.mock.calls.map(call => call[1].outcome)).toEqual(['uncertain', 'uncertain']);
  });

  it('does not redact a known outcome into a second mutation if the receipt write fails', async () => {
    const { gateway, client, run } = setup();
    gateway.armBufferDestination.mockReset().mockResolvedValueOnce(arm).mockResolvedValue(null);
    gateway.finishBufferDestination.mockRejectedValueOnce(new Error('fixture commit failure'));
    await expect(run()).rejects.toThrow('fixture commit failure');
    await run();
    expect(client.createPost).toHaveBeenCalledOnce();
    expect(gateway.finishBufferDestination).toHaveBeenCalledOnce();
  });

  it('uses bounded backoff before arming after a rate-limited discovery', async () => {
    const { gateway, client, run } = setup();
    gateway.claimBufferDestination.mockResolvedValueOnce({ ...destination, attempts: 2 });
    client.discover.mockRejectedValueOnce(new BufferError('rate_limited'));
    await run();
    const delay = gateway.deferBufferDestination.mock.calls[0][2];
    expect(delay).toBeGreaterThanOrEqual(1_800);
    expect(delay).toBeLessThanOrEqual(3_600);
    expect(gateway.armBufferDestination).not.toHaveBeenCalled();
    expect(client.createPost).not.toHaveBeenCalled();
  });
});

describe('read-only Buffer status and health', () => {
  const known = { ...arm, status: 'scheduled' as const, providerPostId: 'post', providerStatus: 'scheduled' as const };
  it('reads known post identity even for a superseded event and never creates', async () => {
    const { gateway, client } = setup();
    const delayed = { ...known, reconcileAttempts: 96 };
    gateway.claimBufferReconciliation.mockResolvedValueOnce(delayed);
    const sent = { ...receipt, status: 'sent' as const };
    client.getPost.mockResolvedValueOnce(sent);
    expect(await reconcileNextBufferPost(draft, gateway, client)).toBe(true);
    expect(client.getPost).toHaveBeenCalledExactlyOnceWith('post');
    expect(gateway.reconcileBufferDestination).toHaveBeenCalledWith(delayed, { providerPostId: 'post', providerStatus: 'sent', externalUrl: null, dueAt: null, sentAt: null });
    expect(client.createPost).not.toHaveBeenCalled();
  });

  it('leaves unknown arms unresolved without even looking for similar copy', async () => {
    const { gateway, client } = setup();
    const unknown = { ...arm, status: 'uncertain' as const };
    gateway.claimBufferReconciliation.mockResolvedValueOnce(unknown);
    expect(await reconcileNextBufferPost(draft, gateway, client)).toBe(true);
    expect(client.discover).not.toHaveBeenCalled();
    expect(client.getPost).not.toHaveBeenCalled();
    expect(client.createPost).not.toHaveBeenCalled();
    expect(gateway.reconcileBufferDestination).toHaveBeenCalledWith(unknown, null);
  });

  it.each(['identity', 'channel', 'post', 'permission', 'failure'] as const)('leaves the prior receipt on %s mismatch/error', async (case_) => {
    const { gateway, client } = setup();
    const current = structuredClone(account);
    gateway.claimBufferReconciliation.mockResolvedValueOnce(known);
    if (case_ === 'identity') current.id = 'other';
    if (case_ === 'permission') current.organizations[0].channels[0].allowedActions = ['scheduleUpdates'];
    if (case_ === 'channel') client.getPost.mockResolvedValueOnce({ ...receipt, channelId: 'wrong' });
    if (case_ === 'post') client.getPost.mockResolvedValueOnce({ ...receipt, id: 'wrong' });
    if (case_ === 'failure') client.getPost.mockRejectedValueOnce(new BufferError('rate_limited'));
    client.discover.mockResolvedValueOnce(current);
    await reconcileNextBufferPost(draft, gateway, client);
    expect(gateway.reconcileBufferDestination).toHaveBeenCalledWith(known, null);
    expect(client.createPost).not.toHaveBeenCalled();
  });

  it('does not poll when no DB work is due', async () => {
    const { gateway, client } = setup();
    await reconcileNextBufferPost(draft, gateway, client);
    await refreshBufferHealth(draft, gateway, client, () => now);
    expect(client.discover).not.toHaveBeenCalled();
  });

  it('stores normalized, sanitized daily health only for an enabled due owner', async () => {
    const { gateway, client } = setup();
    gateway.nextBufferHealthCheck.mockResolvedValueOnce({
      ownerId: 'owner', accountId: 'account', organizationId: 'org', generation: 2, enabled: true, mode: 'draft',
    });
    await refreshBufferHealth(draft, gateway, client, () => now);
    expect(gateway.storeBufferHealth).toHaveBeenCalledWith(expect.objectContaining({
      ownerId: 'owner', health: 'healthy', checkedAt: now.toISOString(),
      accountId: 'account', organizationId: 'org', channels: [
        expect.objectContaining({ channelId: 'channel', health: 'healthy', canPublish: true, canRead: true }),
      ],
    }));
    expect(client.createPost).not.toHaveBeenCalled();
  });
});

it('records a typed database refusal without attempting a Buffer mutation', async () => {
  const { gateway, client } = setup();
  const log = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    const typedGateway = { ...gateway, armBufferDestinationV2: vi.fn().mockResolvedValue({allowed: false, code: 'HEALTH_STALE'}) };
    expect(await dispatchNextBufferDestination(draft, typedGateway, client, () => now)).toBe(true);
    expect(client.createPost).not.toHaveBeenCalled();
    expect(log.mock.calls.flat().join(' ')).toContain('HEALTH_STALE');
  } finally { log.mockRestore(); }
});

it('reports a confirmed draft separately from a sent post', async () => {
  const { run } = setup();
  const log = vi.spyOn(console, 'info').mockImplementation(() => {});
  try {
    await run();
    expect(log.mock.calls.flat().join(' ')).toContain('BUFFER_DRAFT_ACCEPTED');
    expect(log.mock.calls.flat().join(' ')).not.toContain('BUFFER_PUBLISHED');
  } finally { log.mockRestore(); }
});

it('keeps the correlation ID on the durable pre-arm refusal even when telemetry fails', async () => {
  const { gateway, client } = setup();
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const claimed = { ...destination, eventId: 'aa5fa918-bb82-43ed-ab12-65f65c4f4390',
    destinationId: 'c10f49af-ff10-4b11-a97a-576ccc1ead0f' };
  try {
    gateway.claimBufferDestination.mockResolvedValueOnce(claimed);
    const typed = { ...gateway, armBufferDestinationV2: vi.fn().mockResolvedValue({allowed:false, code:'HEALTH_STALE'}) };
    mockStorage.rpc.mockImplementationOnce(() => ({ abortSignal: async () => { throw new Error('private telemetry failure'); } }));
    expect(await dispatchNextBufferDestination(draft, typed, client, () => now)).toBe(true);
    expect(client.createPost).not.toHaveBeenCalled();
    const printed = warn.mock.calls.map(call => JSON.parse(String(call[0]))).find(record => record.code === 'HEALTH_STALE');
    expect(printed).toBeDefined();
    const recorded = mockStorage.rpc.mock.calls.find(call => call[1].p_event.code === 'HEALTH_STALE')?.[1].p_event;
    expect(recorded?.diagnosticId).toBe(printed.diagnosticId);
  } finally { warn.mockRestore(); }
});

it('dispatches a fresh v2 arm and keeps the receipt in draft', async () => {
  const { gateway, client } = setup();
  const typed = { ...gateway, armBufferDestinationV2: vi.fn().mockResolvedValue({ allowed: true, destination: arm }) };
  expect(await dispatchNextBufferDestination(draft, typed, client, () => now)).toBe(true);
  expect(client.createPost).toHaveBeenCalledExactlyOnceWith({ channelId: 'channel', text: arm.previewText, mode: 'draft' });
  expect(gateway.finishBufferDestination).toHaveBeenCalledWith(arm, expect.objectContaining({ outcome: 'accepted', providerStatus: 'draft' }));
});

it('reports the exact health boundary if writing a provider observation fails', async () => {
  const { gateway, client, run } = setup();
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    gateway.storeBufferHealth.mockRejectedValueOnce(new Error('private health error'));
    await expect(run()).rejects.toThrow('private health error');
    expect(client.createPost).not.toHaveBeenCalled();
    const text = log.mock.calls.flat().join(' ');
    expect(text).toContain('distribution.health');
    expect(text).toContain('BUFFER_WORKER_FAILED');
    expect(text).not.toContain('private health error');
  } finally { log.mockRestore(); }
});

it('never sends if v2 arms a different opaque destination', async () => {
  const { gateway, client } = setup();
  const claimed = { ...destination, destinationId: 'a40fe25d-5fa6-4ce6-88c6-2e5a02310a4e' };
  gateway.claimBufferDestination.mockResolvedValueOnce(claimed);
  const typed = { ...gateway, armBufferDestinationV2: vi.fn().mockResolvedValue({
    allowed: true, destination: { ...arm, destinationId: 'd74eae65-55c8-4ed2-bf0d-cad2893e6afa' },
  }) };
  expect(await dispatchNextBufferDestination(draft, typed, client, () => now)).toBe(true);
  expect(client.createPost).not.toHaveBeenCalled();
});

it.each(['dispatch', 'reconcile'] as const)('reports a terminal provider post failure on %s', async phase => {
  const { gateway, client, run } = setup();
  const info = vi.spyOn(console, 'info').mockImplementation(() => {});
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const failed = { ...receipt, status: 'error' as const };
    if (phase === 'dispatch') {
      gateway.claimBufferDestination.mockResolvedValueOnce({ ...destination, mode: 'live' });
      gateway.armBufferDestination.mockResolvedValueOnce({ ...arm, mode: 'live' });
      client.createPost.mockResolvedValueOnce(failed);
      await run(live);
    } else {
      gateway.claimBufferReconciliation.mockResolvedValueOnce({ ...arm, providerPostId: 'post', providerStatus: 'scheduled', reconcileAttempts: 2 });
      client.getPost.mockResolvedValueOnce(failed);
      await reconcileNextBufferPost(live, gateway, client, () => now);
    }
    const records = error.mock.calls.map(args => JSON.parse(String(args[0])));
    expect(records).toContainEqual(expect.objectContaining({ outcome: 'failed', code: 'PROVIDER_POST_ERROR',
      stage: phase === 'dispatch' ? 'distribution.buffer' : 'distribution.reconcile' }));
    expect(info.mock.calls.flat().join(' ')).not.toContain('BUFFER_ACCEPTED');
    expect(info.mock.calls.flat().join(' ')).not.toContain('BUFFER_PUBLISHED');
  } finally { info.mockRestore(); error.mockRestore(); }
});

it('reports a read retry only after the known post retry is persisted', async () => {
  const { gateway, client } = setup();
  const log = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const claimed = { ...arm, providerPostId: 'post', providerStatus: 'scheduled' as const, reconcileAttempts: 4 };
  try {
    gateway.claimBufferReconciliation.mockResolvedValue(claimed);
    client.getPost.mockRejectedValue(new BufferError('unavailable'));
    gateway.reconcileBufferDestination.mockResolvedValueOnce(false);
    await reconcileNextBufferPost(live, gateway, client, () => now);
    expect(log.mock.calls.flat().join(' ')).not.toContain('BUFFER_POLL_RETRY');
    await reconcileNextBufferPost(live, gateway, client, () => now);
    expect(log.mock.calls.map(args => JSON.parse(String(args[0])))).toContainEqual(expect.objectContaining({
      stage: 'distribution.reconcile', attempt:4, outcome:'retry', code:'BUFFER_POLL_RETRY',
    }));
  } finally { log.mockRestore(); }
});

it('carries the actual provider times in accepted receipts', async () => {
  const { gateway, client, run } = setup();
  const post = { ...receipt, dueAt: '2026-12-19T01:05:00Z', sentAt: '2026-12-19T01:06:00Z' };
  client.createPost.mockResolvedValueOnce(post);
  await run();
  const persisted = gateway.finishBufferDestination.mock.lastCall?.[1];
  expect(persisted?.outcome).toBe('accepted');
  if (persisted?.outcome !== 'accepted') throw new Error('Missing accepted receipt');
  expect(persisted.dueAt).toBe(post.dueAt);
  expect(persisted.sentAt).toBe(post.sentAt);
});
