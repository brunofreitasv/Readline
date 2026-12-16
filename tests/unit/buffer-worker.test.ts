import { describe, expect, it, vi } from 'vitest';
import { BufferError, type BufferAccount, type BufferPostReceipt } from '@/features/distribution/buffer-client';
import type { BufferConfig } from '@/features/distribution/config';
import { dispatchNextBufferDestination, reconcileNextBufferPost, refreshBufferHealth,
  type BufferWorkerClient, type BufferWorkerGateway } from '@/features/distribution/worker';

const draft: BufferConfig = { apiKey: 'fixture', mode: 'draft' };
const live: BufferConfig = { apiKey: 'fixture', mode: 'live' };
const now = new Date('2026-12-16T12:00:00.000Z');
const expiration = '2026-12-16T12:01:00.000Z';
const destination: NonNullable<Awaited<ReturnType<BufferWorkerGateway['claimBufferDestination']>>> = {
  ownerId: 'owner', eventId: 'event', accountId: 'account', organizationId: 'org',
  channelId: 'channel', channelName: 'channel', service: 'twitter', generation: 2, mode: 'draft',
  requiresApproval: true, approvedAt: now.toISOString(), status: 'ready',
  previewHash: 'a'.repeat(64), previewText: 'Exact approved copy\nhttps://blog.example/pt/artigos/verificacao',
  armedAt: null, checkedAt: null, providerPostId: null, providerStatus: null, externalUrl: null, errorCode: null,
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
    armBufferDestination: vi.fn<BufferWorkerGateway['armBufferDestination']>().mockResolvedValue(arm),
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

  it.each(['scheduled', 'sent'] as const)('persists true %s status on matching live intent', async (status) => {
    const { gateway, client, run } = setup();
    gateway.claimBufferDestination.mockResolvedValueOnce({ ...destination, mode: 'live' });
    gateway.armBufferDestination.mockResolvedValueOnce({ ...arm, mode: 'live' });
    client.createPost.mockResolvedValueOnce({ ...receipt, status });
    await run(live);
    expect(client.createPost).toHaveBeenCalledWith(expect.objectContaining({ mode: 'live' }));
    expect(gateway.finishBufferDestination).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ outcome: 'accepted', providerStatus: status }));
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
    expect(gateway.reconcileBufferDestination).toHaveBeenCalledWith(delayed, { providerPostId: 'post', providerStatus: 'sent', externalUrl: null });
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
