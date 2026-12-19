import { expect, it, vi } from 'vitest';
import { armBufferDestinationV2, type BufferDestinationLease } from '@/features/distribution/repository';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => ({ rpc }) }));

it('uses the freshly armed timestamps instead of the stale lease timestamps', async () => {
  const claimed = {
    eventId: 'event', channelId: 'channel', leaseToken: 'lease', previewHash: 'a'.repeat(64), previewVersion: 0,
    generation: 1, mode: 'draft', status: 'ready', armedAt: null, leaseUntil: '2026-12-18T19:00:00+00:00',
    ownerId: 'owner', accountId: 'account', organizationId: 'org', service: 'twitter', channelName: 'Fixture channel',
    previewFields: null, canEditPreview: false, validationReason: null, validationField: null,
    previewText: 'copy', requiresApproval: false, approvedAt: null, destinationId: '00000000-0000-4000-8000-000000000002',
    leaseStartedAt: '2026-12-18T18:59:00+00:00', checkedAt: null, dueAt: null, sentAt: null, canConsult: false,
    attempts: 1, reconcileAttempts: 0, settingsGeneration: 1,
    providerPostId: null, providerStatus: null, externalUrl: null, errorCode: null,
  } satisfies BufferDestinationLease;
  const armed = { ...claimed, status: 'armed', armedAt: '2026-12-18T18:59:00.832165+00:00',
    leaseUntil: '2026-12-18T19:00:30.832165+00:00' };
  rpc.mockResolvedValue({ data: { allowed: true, destination: armed }, error: null });
  expect(await armBufferDestinationV2(claimed)).toEqual({ allowed: true, destination: armed });
  rpc.mockResolvedValue({ data: { allowed: true, destination: { ...armed, armedAt: null } }, error: null });
  await expect(armBufferDestinationV2(claimed)).rejects.toThrow('INVALID_BUFFER_STORE_RESPONSE');
});
