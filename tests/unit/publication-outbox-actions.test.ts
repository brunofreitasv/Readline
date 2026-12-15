import { expect, test, vi } from 'vitest';
import { publicationOutboxStatusAction, retryPublicationOutboxAction } from '@/features/publishing/actions';

const { rpc, sameOrigin, requireOwner } = vi.hoisted(() => ({
  rpc: vi.fn(), sameOrigin: vi.fn(), requireOwner: vi.fn(),
}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/security/same-origin', () => ({ isSameOriginRequest: sameOrigin }));
vi.mock('@/features/auth/owner', () => ({ requireOwner }));
vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({ rpc, auth: { getUser: async () => ({ data: { user: { id: 'owner' } } }) } }),
}));

const id = '37321ce4-a039-4c57-a0af-d586d8ca4427';
const revisionId = '3a51482d-19e7-4bef-b8af-e9ab6ba20a3c';

test('owner actions accept exact UUIDs and same-origin only, and return minimal state', async () => {
  sameOrigin.mockResolvedValueOnce(false).mockResolvedValue(true);
  requireOwner.mockResolvedValue({ id: 'owner' });
  await expect(publicationOutboxStatusAction(id)).resolves.toEqual({ ok: false, code: 'UNAUTHORIZED' });
  await expect(retryPublicationOutboxAction('invalid')).resolves.toEqual({ ok: false, code: 'NOT_FOUND' });
  expect(rpc).not.toHaveBeenCalled();
  rpc.mockResolvedValueOnce({ data: { eventId: id, revisionId, status: 'failed', private: 'do not return' }, error: null });
  await expect(publicationOutboxStatusAction(id)).resolves.toEqual({ ok: true, delivery: { eventId: id, revisionId, status: 'failed' } });
  rpc.mockResolvedValueOnce({ data: true, error: null }).mockResolvedValueOnce({ data: false, error: null });
  await expect(retryPublicationOutboxAction(id)).resolves.toEqual({ ok: true });
  await expect(retryPublicationOutboxAction(id)).resolves.toEqual({ ok: false, code: 'DELIVERY_NOT_RETRYABLE' });
  expect(rpc.mock.calls).toEqual([
    ['owner_publication_outbox_status', { p_article_id: id }],
    ['retry_publication_event', { p_event_id: id }], ['retry_publication_event', { p_event_id: id }],
  ]);
});
