import { beforeEach, describe, expect, it, vi } from 'vitest';
import { confirmArticlePairAction } from '@/features/translations/actions';

const { requireOwner, userRpc, readRevisions, serviceRpc } = vi.hoisted(() => ({
  requireOwner: vi.fn(), userRpc: vi.fn(), readRevisions: vi.fn(), serviceRpc: vi.fn(),
}));
vi.mock('@/features/auth/owner', () => ({ requireOwner }));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({
  auth: { getUser: async () => ({ data: { user: { id: 'owner' } } }) },
  rpc: userRpc,
  from: () => ({ select: () => ({ in: readRevisions }) }),
}) }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => ({ rpc: serviceRpc }) }));

const source = {
  id: 'source', article_id: 'article', locale: 'en', hash: 'a'.repeat(64), source_revision_id: null,
  title: 'Guide', body: 'Read [the guide](https://example.test/guide).', tags: ['guide', 'engineering'],
};
const target = {
  ...source, id: 'target', locale: 'pt', hash: 'b'.repeat(64), source_revision_id: source.id,
  title: 'Guia', body: 'Leia [o guia](https://example.test/guide).',
};
const confirm = () => confirmArticlePairAction(source.id, target.id, source.hash, target.hash);

describe('server authorization of an exact article pair', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    requireOwner.mockResolvedValue({ id: 'owner' });
    userRpc.mockResolvedValue({ error: null });
    serviceRpc.mockResolvedValue({ error: null });
  });

  it.each([
    ['protected link change', { body: 'Leia [o guia](https://example.test/other).' }],
    ['tag change', { tags: ['guide', 'extra'] }],
    ['hash change', { hash: 'c'.repeat(64) }],
    ['wrong source', { source_revision_id: 'old-source' }],
  ])('refuses a %s without confirming by either RPC', async (_label, change) => {
    readRevisions.mockResolvedValue({ data: [source, { ...target, ...change }], error: null });
    await expect(confirm()).resolves.toEqual({ ok: false, code: 'REVIEW_REQUIRED' });
    expect(userRpc).not.toHaveBeenCalled();
    expect(serviceRpc).not.toHaveBeenCalled();
  });

  it('passes only the validated, owner-scoped IDs and hashes to the service role RPC', async () => {
    readRevisions.mockResolvedValue({ data: [target, source], error: null });
    await expect(confirm()).resolves.toEqual({ ok: true });
    expect(readRevisions).toHaveBeenCalledWith('id', [source.id, target.id]);
    expect(userRpc).not.toHaveBeenCalled();
    expect(serviceRpc).toHaveBeenCalledExactlyOnceWith('confirm_article_pair', {
      p_owner_id: 'owner', p_source_id: source.id, p_target_id: target.id,
      p_source_hash: source.hash, p_target_hash: target.hash,
    });
  });

  it('stops if owner authentication fails', async () => {
    requireOwner.mockRejectedValue(new Error('UNAUTHORIZED'));
    await expect(confirm()).rejects.toThrow('UNAUTHORIZED');
    expect(readRevisions).not.toHaveBeenCalled();
    expect(serviceRpc).not.toHaveBeenCalled();
  });
});
