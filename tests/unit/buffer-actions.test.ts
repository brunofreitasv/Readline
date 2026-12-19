import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { approveBufferPreviewAction, checkBufferConnectionAction, getBufferSettingsAction, readArticleDistributionAction, retryBufferPreviewAction, saveBufferSettingsAction } from '@/features/distribution/actions';
import { BufferError } from '@/features/distribution/buffer-client';
import type { DistributionSettings } from '@/features/distribution/types';

const mocks = vi.hoisted(() => ({
  origin: vi.fn(), owner: vi.fn(), config: vi.fn(), discover: vi.fn(), createPost: vi.fn(), getPost: vi.fn(),
  getBufferSettings: vi.fn(), setBufferSettings: vi.fn(), getArticleDistribution: vi.fn(),
  getBufferPreviewEditContext: vi.fn(), saveBufferPreview: vi.fn(), approveBufferPreview: vi.fn(), retryBufferPreview: vi.fn(), storeBufferHealth: vi.fn(), claimBufferConsultation: vi.fn(), reconcileBufferDestination: vi.fn(),
}));
vi.mock('@/lib/security/same-origin', () => ({ isSameOriginRequest: mocks.origin }));
vi.mock('@/features/auth/owner', () => ({ requireOwner: mocks.owner }));
vi.mock(import('@/features/distribution/config'), async (original) => ({
  ...await original(), readBufferConfig: mocks.config,
}));
vi.mock('@/features/distribution/repository', () => mocks);
vi.mock(import('@/features/distribution/buffer-client'), async (original) => ({
  ...await original(),
  BufferClient: class { discover = mocks.discover; createPost = mocks.createPost; getPost = mocks.getPost; } as never,
}));
const owner = { id: '82d04f99-18be-4dc0-a33c-c49751855830' };
const settings: DistributionSettings = {
  generation: 3, enabled: false, mode: 'draft', accountId: 'verified-account', organizationId: 'first',
  keyExpiry: null, providerHealth: 'healthy', checkedAt: new Date().toISOString(),
  channels: [{ channelId: 'verified-channel', service: 'twitter', name: 'Personal', selected: false,
    health: 'healthy', canPublish: true, canRead: true, checkedAt: new Date().toISOString() }],
};
const update = { expectedGeneration: 3, enabled: true, channelIds: ['verified-channel'], keyExpiry: null };
const organizations = ['first', 'second'].map(id => ({ id, name: id, channels: [] }));

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv('SITE_URL', 'https://blog.example');
  mocks.origin.mockResolvedValue(true);
  mocks.owner.mockResolvedValue(owner);
  mocks.config.mockReturnValue({ apiKey: 'private-test-credential', mode: 'draft' });
  mocks.getBufferSettings.mockResolvedValue(settings);
  mocks.setBufferSettings.mockResolvedValue(settings);
  mocks.storeBufferHealth.mockResolvedValue(true);
  mocks.discover.mockResolvedValue({ id: 'verified-account', organizations });
});

afterEach(() => vi.unstubAllEnvs());

it('blocks cross-origin private reads and writes before auth or provider access', async () => {
  mocks.origin.mockResolvedValue(false);
  await expect(getBufferSettingsAction()).resolves.toEqual({ ok: false, code: 'UNAUTHORIZED' });
  await expect(checkBufferConnectionAction()).resolves.toEqual({ ok: false, code: 'UNAUTHORIZED' });
  await expect(saveBufferSettingsAction(update)).resolves.toEqual({ ok: false, code: 'UNAUTHORIZED' });
  await expect(readArticleDistributionAction(owner.id)).resolves.toEqual({ ok: false, code: 'UNAUTHORIZED' });
  expect(mocks.owner).not.toHaveBeenCalled();
  expect(mocks.discover).not.toHaveBeenCalled();
});

it('denies anonymous and non-owner sessions without disclosing auth errors', async () => {
  mocks.owner.mockRejectedValue(new Error('redirect with private data'));
  await expect(readArticleDistributionAction(owner.id)).resolves.toEqual({ ok: false, code: 'UNAUTHORIZED' });
  expect(mocks.getArticleDistribution).not.toHaveBeenCalled();
});

it('keeps a missing key separate from desired settings without exposing a present key', async () => {
  expect(JSON.stringify(await getBufferSettingsAction())).not.toContain('private-test-credential');
  mocks.config.mockReturnValue(null);
  expect(await getBufferSettingsAction()).toMatchObject({ ok: true, view: { configured: false, runtimeMode: null } });
  expect(await checkBufferConnectionAction()).toEqual({ ok: false, code: 'MISSING_KEY' });
  expect(await saveBufferSettingsAction(update)).toEqual({ ok: false, code: 'MISSING_KEY' });
  expect(await saveBufferSettingsAction({ ...update, enabled: false })).toMatchObject({ ok: true });
});

it('rechecks an existing binding and requires an explicit choice for an unbound multi-org account', async () => {
  await expect(checkBufferConnectionAction()).resolves.toMatchObject({ ok: true, organizations: [] });
  expect(mocks.storeBufferHealth).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ organizationId: 'first' }));
  mocks.storeBufferHealth.mockClear();
  mocks.getBufferSettings.mockResolvedValueOnce({ ...settings, accountId: null, organizationId: null });
  await expect(checkBufferConnectionAction()).resolves.toMatchObject({ ok: true, organizations: organizations.map(({ id, name }) => ({ id, name })) });
  expect(mocks.storeBufferHealth).not.toHaveBeenCalled();
  await expect(checkBufferConnectionAction({ organizationId: 'second', expectedAccountId: 'verified-account', expectedGeneration: 3 })).resolves.toMatchObject({ ok: true });
  expect(mocks.storeBufferHealth).toHaveBeenCalledWith(expect.objectContaining({ organizationId: 'second', accountId: 'verified-account' }));
});

it('rejects an unverified organization and stale discovery without returning raw provider data', async () => {
  await expect(checkBufferConnectionAction({ organizationId: 'not-there', expectedAccountId: 'verified-account', expectedGeneration: 3 })).resolves.toEqual({ ok: false, code: 'INVALID_SELECTION' });
  expect(mocks.storeBufferHealth).not.toHaveBeenCalled();
  mocks.storeBufferHealth.mockResolvedValue(false);
  await expect(checkBufferConnectionAction({ organizationId: 'second', expectedAccountId: 'verified-account', expectedGeneration: 3 })).resolves.toEqual({ ok: false, code: 'STALE_SETTINGS' });
});

it.each([
  { id: 'replacement', organizations, input: {} },
  { id: 'replacement', organizations: [], input: {} },
  { id: 'replacement', organizations, input: { organizationId: 'second', expectedAccountId: 'verified-account', expectedGeneration: 3 } },
  { id: settings.accountId, organizations: [organizations[1]], input: { organizationId: 'first', expectedAccountId: 'verified-account', expectedGeneration: 3 } },
])('invalidates the previous binding before returning a changed chooser or invalid-selection result', async ({ id, organizations, input }) => {
  mocks.discover.mockResolvedValueOnce({ id, organizations });
  mocks.getBufferSettings.mockResolvedValueOnce({ ...settings, enabled: true, keyExpiry: '2027-06-01' })
    .mockResolvedValueOnce({ ...settings, generation: 4, accountId: null, organizationId: null, channels: [], providerHealth: 'insufficient_scope' });
  const result = await checkBufferConnectionAction(input);
  expect(mocks.storeBufferHealth).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    health: 'binding_lost', observedAccountId: id, boundOrganizationId: settings.organizationId,
  }));
  if (result.ok && 'accountId' in result) {
    expect(result.view.settings).toMatchObject({ enabled: false, generation: 4 });
  }
});

it('rejects an outdated chooser before discovery and respects an active cooldown on manual checks', async () => {
  await expect(checkBufferConnectionAction({
    organizationId: 'second', expectedAccountId: 'verified-account', expectedGeneration: 2,
  })).resolves.toEqual({ ok: false, code: 'STALE_SETTINGS' });
  mocks.getBufferSettings.mockResolvedValue({ ...settings, rateLimitedUntil: new Date(Date.now() + 60_000).toISOString() });
  await expect(checkBufferConnectionAction()).resolves.toMatchObject({ ok: true, organizations: [] });
  expect(mocks.discover).not.toHaveBeenCalled();
  expect(mocks.storeBufferHealth).not.toHaveBeenCalled();
});

it.each([
  { id: 'replacement', orgId: 'different', expected: 'binding_lost' },
  { id: 'verified-account', orgId: 'first', expected: 'insufficient_scope' },
])('handles partially verified discovery without selecting a new organization: $expected', async ({ id, orgId, expected }) => {
  const failed = new BufferError('insufficient_scope', { id, organizations: [{ id: orgId }] });
  mocks.discover.mockRejectedValueOnce(failed);
  const result = await checkBufferConnectionAction();
  expect(result).toMatchObject({ ok: true, organizations: [] });
  expect(mocks.storeBufferHealth).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ health: expected }));
});

it('validates save input and stale generation before storage, and derives the mode on the server', async () => {
  for (const malformed of [{ ...update, mode: 'live' }, { ...update, channelIds: [] }, { ...update, keyExpiry: '2026-02-30' }]) {
    await expect(saveBufferSettingsAction(malformed)).resolves.toEqual({ ok: false, code: 'INVALID_INPUT' });
  }
  await expect(saveBufferSettingsAction({ ...update, channelIds: ['unverified'] })).resolves.toEqual({ ok: false, code: 'INVALID_SELECTION' });
  await expect(saveBufferSettingsAction({ ...update, expectedGeneration: 2 })).resolves.toEqual({ ok: false, code: 'STALE_SETTINGS' });
  expect(mocks.setBufferSettings).not.toHaveBeenCalled();
  await expect(saveBufferSettingsAction(update)).resolves.toMatchObject({ ok: true });
  expect(mocks.setBufferSettings).toHaveBeenCalledWith(owner, { ...update, mode: 'draft' });
});

it('approves only validated exact identifiers and does not treat a stale hash as successful', async () => {
  const input = { eventId: owner.id, channelId: 'verified-channel', previewHash: 'a'.repeat(64), version: 2 };
  await expect(approveBufferPreviewAction({ ...input, previewHash: 'wrong' })).resolves.toEqual({ ok: false, code: 'INVALID_INPUT' });
  expect(mocks.approveBufferPreview).not.toHaveBeenCalled();
  mocks.getBufferSettings.mockResolvedValue({ ...settings, enabled: true });
  mocks.approveBufferPreview.mockResolvedValue(false);
  await expect(approveBufferPreviewAction(input)).resolves.toEqual({ ok: false, code: 'STALE_PREVIEW' });
  expect(mocks.approveBufferPreview).toHaveBeenCalledWith(owner, input.eventId, input.channelId, input.previewHash, input.version);
  mocks.approveBufferPreview.mockResolvedValue(true);
  await expect(approveBufferPreviewAction(input)).resolves.toEqual({ ok: true });
});

it('permits only a current pre-send preview retry accepted by the owner RPC', async () => {
  await expect(retryBufferPreviewAction('bogus')).resolves.toEqual({ ok: false, code: 'INVALID_INPUT' });
  expect(mocks.retryBufferPreview).not.toHaveBeenCalled();
  mocks.getBufferSettings.mockResolvedValue({ ...settings, enabled: true });
  mocks.retryBufferPreview.mockResolvedValue(false);
  await expect(retryBufferPreviewAction(owner.id)).resolves.toEqual({ ok: false, code: 'STALE_PREVIEW' });
  expect(mocks.retryBufferPreview).toHaveBeenCalledWith(owner, owner.id);
  mocks.retryBufferPreview.mockResolvedValue(true);
  await expect(retryBufferPreviewAction(owner.id)).resolves.toEqual({ ok: true });
});

it('consults only the claimed post, while an ordinary reload only reads Readline', async () => {
  const { consultBufferAction } = await import('@/features/distribution/actions');
  const channelId = settings.channels[0].channelId;
  const channel = {
    id: channelId, service: 'twitter', isDisconnected: false, isLocked: false, isQueuePaused: false,
    allowedActions: ['readUpdates'],
  };
  const post = { id: 'confirmed-post', channelId, status: 'scheduled', dueAt: '2026-12-19T01:05:00Z', sentAt: null, externalLink: null };
  const claimed = {
    ownerId: owner.id, eventId: owner.id, channelId, accountId: settings.accountId,
    organizationId: settings.organizationId, service: 'twitter', providerPostId: post.id, providerStatus: post.status,
  };
  mocks.getBufferSettings.mockResolvedValue({ ...settings, enabled: true });
  mocks.discover.mockResolvedValue({ id: settings.accountId, organizations: [{ id: settings.organizationId, channels: [channel] }] });
  mocks.getPost.mockResolvedValue(post);
  mocks.claimBufferConsultation.mockResolvedValue({ result: 'claimed', destination: claimed });
  mocks.reconcileBufferDestination.mockResolvedValue(true);

  await readArticleDistributionAction(owner.id);
  expect(mocks.getPost).not.toHaveBeenCalled();
  await expect(consultBufferAction(owner.id, channelId)).resolves.toBe('updated');
  expect(mocks.claimBufferConsultation).toHaveBeenCalledExactlyOnceWith(owner, owner.id, channelId);
  expect(mocks.getPost).toHaveBeenCalledExactlyOnceWith(post.id);
  expect(mocks.reconcileBufferDestination).toHaveBeenCalledExactlyOnceWith(claimed, expect.objectContaining({ dueAt: post.dueAt }));
  expect(mocks.createPost).not.toHaveBeenCalled();
});

it('keeps a failed consultation on the reconciliation path and never creates a post', async () => {
  const { consultBufferAction } = await import('@/features/distribution/actions');
  const channelId = settings.channels[0].channelId;
  const claimed = {
    ownerId: owner.id, eventId: owner.id, channelId, accountId: settings.accountId,
    organizationId: settings.organizationId, service: 'twitter', providerPostId: 'confirmed-post', providerStatus: 'scheduled',
  };
  mocks.getBufferSettings.mockResolvedValue({ ...settings, enabled: true });
  mocks.discover.mockResolvedValue({ id: settings.accountId, organizations: [{ id: settings.organizationId, channels: [{
    id: channelId, service: 'twitter', isDisconnected: false, isLocked: false, isQueuePaused: false, allowedActions: ['readUpdates'],
  }] }] });
  mocks.claimBufferConsultation.mockResolvedValue({ result: 'claimed', destination: claimed });
  mocks.getPost.mockRejectedValue(new BufferError('unavailable'));
  mocks.reconcileBufferDestination.mockResolvedValue(true);
  await expect(consultBufferAction(owner.id, channelId)).resolves.toBe('failed');
  expect(mocks.reconcileBufferDestination).toHaveBeenCalledExactlyOnceWith(claimed, null);
  expect(mocks.createPost).not.toHaveBeenCalled();
});

it.each(['limited', 'unavailable'] as const)('does not access Buffer when the reservation is %s', async result => {
  const { consultBufferAction } = await import('@/features/distribution/actions');
  mocks.claimBufferConsultation.mockResolvedValue({ result });
  await expect(consultBufferAction(owner.id, settings.channels[0].channelId)).resolves.toBe(result);
  expect(mocks.discover).not.toHaveBeenCalled();
  expect(mocks.createPost).not.toHaveBeenCalled();
});

it('blocks cross-origin consultation before authorization or reservation', async () => {
  const { consultBufferAction } = await import('@/features/distribution/actions');
  mocks.origin.mockResolvedValue(false);
  await expect(consultBufferAction(owner.id, settings.channels[0].channelId)).resolves.toBe('unavailable');
  expect(mocks.owner).not.toHaveBeenCalled();
  expect(mocks.claimBufferConsultation).not.toHaveBeenCalled();
});
it('validates manual copy against the frozen event URL and returns its saved version', async () => {
  const { saveBufferPreviewAction } = await import('@/features/distribution/actions');
  const input = { eventId: owner.id, channelId: 'verified-channel', expectedVersion: 0,
    fields: { hook: 'How leases work', summary: 'Keep the decision in one transaction.' } };
  mocks.origin.mockResolvedValueOnce(false);
  await expect(saveBufferPreviewAction(input)).rejects.toThrow('UNAUTHORIZED');
  await expect(saveBufferPreviewAction({ ...input, fields: { ...input.fields, url: 'https://forged.test' } } as typeof input))
    .rejects.toThrow('INVALID_INPUT');
  expect(mocks.getBufferPreviewEditContext).not.toHaveBeenCalled();

  mocks.getBufferPreviewEditContext.mockResolvedValue({ service: 'twitter', mode: 'draft', locale: 'en', slug: 'leases', version: 0 });
  await expect(saveBufferPreviewAction({ ...input, expectedVersion: 1 })).rejects.toThrow('STALE_PREVIEW');
  await expect(saveBufferPreviewAction({ ...input, fields: { ...input.fields, takeaway: '#invalid' } })).rejects.toThrow('INVALID_PREVIEW');
  expect(mocks.saveBufferPreview).not.toHaveBeenCalled();

  const result = { previewHash: 'a'.repeat(64), version: 1 };
  mocks.saveBufferPreview.mockResolvedValue(result);
  await expect(saveBufferPreviewAction(input)).resolves.toEqual(result);
  expect(mocks.saveBufferPreview).toHaveBeenCalledExactlyOnceWith(owner, {
    ...input, mode: 'draft', canonicalUrl: 'https://blog.example/en/articles/leases',
    text: 'How leases work\n\nKeep the decision in one transaction.\n\nRead the full post:\nhttps://blog.example/en/articles/leases',
  });
  expect(mocks.approveBufferPreview).not.toHaveBeenCalled();
  expect(mocks.createPost).not.toHaveBeenCalled();
});
