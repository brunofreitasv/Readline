import { describe, expect, it, vi } from 'vitest';
import { reconcileRemovalTarget } from '@/features/distribution/removal-worker';

const target = { postId: 'post-1', channelId: 'x-1', accountId: 'acct-1', organizationId: 'org-1', status: 'scheduled' };
function provider(status = 'scheduled', accountId = 'acct-1') {
  return {
    discover: vi.fn().mockResolvedValue({ id: accountId, organizations: [{ id: 'org-1', channels: [{ id: 'x-1' }] }] }),
    getPost: vi.fn().mockResolvedValue({ id: 'post-1', channelId: 'x-1', status }),
    deletePost: vi.fn().mockResolvedValue(undefined),
  };
}
describe('reconcileRemovalTarget', () => {
  it.each(['draft','needs_approval','scheduled'])('cancels exact %s only', async status => {
    const client = provider(status);
    expect(await reconcileRemovalTarget(target, client)).toBe('cancelled');
    expect(client.deletePost).toHaveBeenCalledExactlyOnceWith('post-1');
  });
  it('does not try to remove published posts or posts currently sending', async () => {
    const sent = provider('sent'), sending = provider('sending');
    expect(await reconcileRemovalTarget(target, sent)).toBe('manual_network_removal');
    expect(await reconcileRemovalTarget(target, sending)).toBe('pending');
    expect(sent.deletePost).not.toHaveBeenCalled();
    expect(sending.deletePost).not.toHaveBeenCalled();
  });
  it('does not assume removal after an ambiguous result or credential change', async () => {
    const other = provider('draft','different');
    expect(await reconcileRemovalTarget(target, other)).toBe('needs_verification');
    expect(other.getPost).not.toHaveBeenCalled();
    const client = provider();
    client.deletePost.mockRejectedValueOnce(new Error('timeout'));
    expect(await reconcileRemovalTarget(target, client)).toBe('needs_verification');
    client.getPost.mockRejectedValueOnce(new Error('not found after attempting delete'));
    expect(await reconcileRemovalTarget(target, client)).toBe('needs_verification');
  });
  it('leaves an arm without a receipt unresolved', async () => {
    const client = provider();
    expect(await reconcileRemovalTarget({ ...target, postId: null, status: 'armed' }, client)).toBe('pending');
    expect(await reconcileRemovalTarget({ ...target, postId: null, status: 'uncertain' }, client)).toBe('needs_verification');
    expect(client.deletePost).not.toHaveBeenCalled();
  });
});
