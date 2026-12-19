import { beforeEach, expect, it, vi } from 'vitest';
import { finishBufferDestination, getArticleDistribution, retryBufferPreview } from '@/features/distribution/repository';
import type { Owner } from '@/features/auth/owner';

const fake = vi.hoisted(() => ({ getUser: vi.fn(), rpc: vi.fn() }));
vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({ auth: { getUser: fake.getUser }, rpc: fake.rpc }),
}));

vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => ({ rpc: fake.rpc }) }));

const owner = { id: 'verified-owner' } as Owner;

beforeEach(() => {
  vi.resetAllMocks();
  fake.getUser.mockResolvedValue({ data: { user: { id: owner.id } }, error: null });
});

it('uses the owner-only requeue RPC for the exact immutable event and preserves denial', async () => {
  fake.rpc.mockResolvedValue({ data: false, error: null });
  await expect(retryBufferPreview(owner, 'publication-event')).resolves.toBe(false);
  expect(fake.rpc).toHaveBeenCalledExactlyOnceWith('owner_retry_buffer_preview', { p_event_id: 'publication-event' });
});

it('does not request a requeue on behalf of a different authenticated user', async () => {
  fake.getUser.mockResolvedValue({ data: { user: { id: 'other-owner' } }, error: null });
  await expect(retryBufferPreview(owner, 'publication-event')).rejects.toThrow('UNAUTHORIZED');
  expect(fake.rpc).not.toHaveBeenCalled();
});

it('rejects a non-boolean preview retry eligibility response instead of treating it as actionable', async () => {
  fake.rpc.mockResolvedValue({ data: { articleId: owner.id, events: [{ canRetryPreview: 'false' }] }, error: null });
  await expect(getArticleDistribution(owner, owner.id)).rejects.toThrow('INVALID_BUFFER_STORE_RESPONSE');
});

it('persists provider timestamps on the one-time receipt', async () => {
  fake.rpc.mockResolvedValue({ data: true, error: null });
  await expect(finishBufferDestination({ eventId: 'event', channelId: 'channel', leaseToken: 'arm' }, {
    outcome: 'accepted', providerPostId: 'post', providerStatus: 'scheduled',
    dueAt: '2026-12-19T01:05:00Z', sentAt: null,
  })).resolves.toBe(true);
  expect(fake.rpc).toHaveBeenCalledExactlyOnceWith('finish_buffer_destination', expect.objectContaining({
    p_due_at: '2026-12-19T01:05:00Z', p_sent_at: null,
  }));
});
