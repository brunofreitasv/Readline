import 'server-only';
import { z } from 'zod';
import { createAdminClient } from '@/lib/supabase/admin';
import { BufferClient } from './buffer-client';
import { readBufferConfig } from './config';

const targetSchema = z.object({
  destinationId: z.uuid(), postId: z.string().nullable(), status: z.string(), channelId: z.string(),
  accountId: z.string(), organizationId: z.string(),
});
const workSchema = z.object({ articleId: z.uuid(), token: z.uuid(), target: targetSchema.nullable() });
type Target = Omit<z.infer<typeof targetSchema>, 'destinationId'>;
type Provider = {
  discover(): Promise<{ id: string; organizations: { id: string; channels: { id: string }[] }[] }>;
  getPost(id: string): Promise<{ id: string; channelId: string; status: string; sentAt?: string | null }>;
  deletePost(id: string): Promise<void>;
};
export type RemovalResult = 'pending' | 'cancelled' | 'manual_network_removal' | 'needs_verification';

export async function reconcileRemovalTarget(target: Target, provider: Provider | null): Promise<RemovalResult> {
  if (!target.postId) return target.status === 'armed' ? 'pending' : 'needs_verification';
  if (target.status === 'sent') return 'manual_network_removal';
  if (!provider) return 'needs_verification';
  try {
    const account = await provider.discover();
    if (account.id !== target.accountId || !account.organizations.some(o =>
      o.id === target.organizationId && o.channels.some(c => c.id === target.channelId))) return 'needs_verification';
    const post = await provider.getPost(target.postId);
    if (post.id !== target.postId || post.channelId !== target.channelId) return 'needs_verification';
    if (post.status === 'sent' || post.sentAt) return 'manual_network_removal';
    if (post.status === 'sending') return 'pending';
    if (!['draft','needs_approval','scheduled'].includes(post.status)) return 'needs_verification';
    await provider.deletePost(post.id);
    return 'cancelled';
  } catch {
    // Missing/forbidden records and mutation timeouts cannot prove it never went live.
    return 'needs_verification';
  }
}

export async function runArticleRemovalCleanup(): Promise<{ processed: boolean }> {
  const admin = createAdminClient();
  const claim = await admin.rpc('claim_article_removal');
  if (claim.error) throw new Error('ARTICLE_REMOVAL_CLAIM_FAILED');
  if (claim.data == null) return { processed: false };
  const work = workSchema.parse(claim.data);
  const config = work.target?.postId ? readBufferConfig() : null;
  const result = work.target ? await reconcileRemovalTarget(work.target, config ? new BufferClient(config) : null) : null;
  const finish = await admin.rpc('finish_article_removal', {
    p_article_id: work.articleId, p_token: work.token, p_destination_id: work.target?.destinationId ?? null,
    p_post_id: work.target?.postId ?? null, p_result: result,
  });
  if (finish.error) throw new Error('ARTICLE_REMOVAL_SAVE_FAILED');
  return { processed: true };
}

export async function pruneArticleRemovalReceipts(): Promise<void> {
  await createAdminClient().rpc('prune_article_removal_receipts');
}
