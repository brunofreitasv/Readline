import 'server-only';

import { BufferError, type BufferChannel, type BufferClient, type BufferPostReceipt } from './buffer-client';
import type { BufferConfig } from './config';
import { lostBufferBinding, lostBufferBindingFromError, mapBufferChannelHealth, mapBufferProviderHealth } from './health';
import type { BufferDestinationLease, BufferDestinationOutcome, BufferDestinationReceipt, BufferHealthObservation } from './repository';

type Repository = typeof import('./repository');
type Gateway = Pick<Repository, 'claimBufferDestination' | 'armBufferDestination' | 'deferBufferDestination'
  | 'finishBufferDestination' | 'claimBufferReconciliation' | 'reconcileBufferDestination'
  | 'nextBufferHealthCheck' | 'storeBufferHealth'>;
export type BufferWorkerGateway = Gateway;
export type BufferWorkerClient = Pick<BufferClient, 'discover' | 'createPost' | 'getPost'>;

type Clock = () => Date;
const utcNow: Clock = () => new Date();

export function bufferHealthChannels(channels: readonly BufferChannel[]) {
  // The repository accepts a complete inventory, not a silently truncated one.
  if (channels.length > 150) throw new BufferError('invalid_response');
  return channels.map(channel => ({
    channelId: channel.id,
    service: channel.service,
    name: [...(channel.displayName || channel.name).replace(/\p{Cc}/gu, ' ').trim()].slice(0, 120).join('') || channel.id.slice(0, 120),
    ...mapBufferChannelHealth(channel),
  }));
}

type HealthTarget = { ownerId: string; generation: number; accountId: string | null; organizationId: string | null };
const isRateLimit = (error: unknown) => error instanceof BufferError && error.code === 'rate_limited';
const observedAt = (ownerId: string, expectedGeneration: number, clock: Clock) => ({
  ownerId, expectedGeneration, checkedAt: clock().toISOString(),
});
async function observeBufferHealth(target: HealthTarget, client: BufferWorkerClient, clock: Clock): Promise<BufferHealthObservation> {
  const observation = observedAt(target.ownerId, target.generation, clock);
  try {
    const account = await client.discover();
    const lost = lostBufferBinding(target, account);
    if (lost) return { ...observation, ...lost };
    const organization = account.organizations.find(org => org.id === target.organizationId);
    if (!organization) return { ...observation, health: 'insufficient_scope' };
    return {
      ...observation, health: 'healthy', accountId: account.id, organizationId: organization.id,
      channels: bufferHealthChannels(organization.channels),
    };
  } catch (error) {
    const lost = lostBufferBindingFromError(target, error);
    if (lost) return { ...observation, ...lost };
    const health = mapBufferProviderHealth(error);
    return { ...observation, health: health === 'healthy' ? 'unavailable' : health };
  }
}

function isExactArm(claimed: BufferDestinationLease, armed: BufferDestinationLease,
  config: BufferConfig, now: Date): boolean {
  return armed.status === 'armed' && armed.armedAt !== null && Date.parse(armed.leaseUntil) > now.valueOf()
    && armed.ownerId === claimed.ownerId && armed.accountId === claimed.accountId
    && armed.organizationId === claimed.organizationId && armed.channelId === claimed.channelId
    && armed.service === claimed.service && armed.eventId === claimed.eventId
    && armed.mode === config.mode && armed.mode === claimed.mode && armed.generation === claimed.generation
    && armed.leaseToken === claimed.leaseToken && armed.previewHash === claimed.previewHash
    && armed.previewText === claimed.previewText && armed.requiresApproval === claimed.requiresApproval
    && (!claimed.requiresApproval || (armed.approvedAt !== null && armed.approvedAt === claimed.approvedAt));
}

const receiptFields = (post: BufferPostReceipt): BufferDestinationReceipt => ({
  providerPostId: post.id, providerStatus: post.status, externalUrl: post.externalLink,
});

function outcomeForMutationError(error: unknown): BufferDestinationOutcome {
  // Do not treat an HTTP or GraphQL error envelope as proof nothing happened.
  return { outcome: error instanceof BufferError && error.code === 'rejected' ? 'rejected' : 'uncertain' };
}

export async function dispatchNextBufferDestination(
  config: BufferConfig, gateway: BufferWorkerGateway, client: BufferWorkerClient, clock: Clock = utcNow,
): Promise<boolean> {
  if (!config.apiKey) return false;
  const claimed = await gateway.claimBufferDestination();
  if (!claimed) return false;

  if (claimed.mode !== config.mode || !claimed.previewHash || !claimed.previewText
    || (claimed.requiresApproval && !claimed.approvedAt)) {
    await gateway.deferBufferDestination(claimed, 'PROVIDER_BLOCKED', 3_600);
    return true;
  }

  // Store a new provider observation after claim. DB rechecks current public
  // release, exact preview, config generation, and health under its own locks.
  const observed = await observeBufferHealth(claimed, client, clock);
  const stored = await gateway.storeBufferHealth(observed);
  const canPublish = observed.health === 'healthy'
    && observed.accountId === claimed.accountId && observed.organizationId === claimed.organizationId
    && observed.channels.some(channel => channel.channelId === claimed.channelId
      && channel.service === claimed.service && channel.health === 'healthy' && channel.canPublish);
  if (!stored || !canPublish) {
    const seconds = Math.min(3_600, (observed.health === 'rate_limited' ? 900 : 60) * claimed.attempts);
    await gateway.deferBufferDestination(claimed, 'PROVIDER_BLOCKED', Math.max(60, seconds));
    return true;
  }

  const armed = await gateway.armBufferDestination(claimed);
  if (!armed || !isExactArm(claimed, armed, config, clock()) || !armed.previewText) return true;

  // This is the ONLY mutation call site, after receiving a one-time arm.
  // Do not catch receipt persistence failures here or ever resubmit this arm.
  let outcome: BufferDestinationOutcome;
  let rateLimited = false;
  try {
    const post = await client.createPost({ channelId: armed.channelId, text: armed.previewText, mode: armed.mode });
    outcome = post.channelId === armed.channelId
      && post.text === armed.previewText
      && (armed.mode === 'live' || post.status === 'draft' || post.status === 'needs_approval')
      ? { outcome: 'accepted', ...receiptFields(post) } : { outcome: 'uncertain' };
  } catch (error) {
    outcome = outcomeForMutationError(error);
    rateLimited = isRateLimit(error);
  }
  if (rateLimited) {
    // A 429 does not authorize a retry of this already armed mutation.
    // Try both durable writes without letting one suppress the other.
    const results = await Promise.allSettled([
      gateway.storeBufferHealth({ ...observedAt(armed.ownerId, armed.settingsGeneration, clock), health: 'rate_limited' }),
      gateway.finishBufferDestination(armed, outcome),
    ]);
    if (results.some(result => result.status === 'rejected')) throw new Error('BUFFER_WORKER_FAILED');
  } else {
    await gateway.finishBufferDestination(armed, outcome);
  }
  return true;
}

export async function reconcileNextBufferPost(
  config: BufferConfig, gateway: BufferWorkerGateway, client: BufferWorkerClient, clock: Clock = utcNow,
): Promise<boolean> {
  if (!config.apiKey) return false;
  const claimed = await gateway.claimBufferReconciliation();
  if (!claimed) return false;

  let observed: BufferDestinationReceipt | null = null;
  let bindingHealth: BufferHealthObservation | null = null;
  const observation = observedAt(claimed.ownerId, claimed.settingsGeneration, clock);
  if (claimed.providerPostId !== null) {
    try {
      const account = await client.discover();
      const lost = lostBufferBinding(claimed, account);
      if (lost) bindingHealth = { ...observation, ...lost };
      const channel = account.id === claimed.accountId
        ? account.organizations.find(org => org.id === claimed.organizationId)?.channels.find(candidate =>
          candidate.id === claimed.channelId && candidate.service === claimed.service)
        : null;
      // Reading an accepted historical receipt is safe across an environment
      // mode switch: it cannot create or schedule any post.
      if (channel && mapBufferChannelHealth(channel).canRead) {
        const post = await client.getPost(claimed.providerPostId);
        if (post.id === claimed.providerPostId && post.channelId === claimed.channelId) observed = receiptFields(post);
      }
    } catch (error) {
      // Keep the prior receipt; the database bounds and defers reads.
      const lost = lostBufferBindingFromError(claimed, error);
      if (lost) bindingHealth = { ...observation, ...lost };
      else if (isRateLimit(error)) bindingHealth = {
        ...observedAt(claimed.ownerId, claimed.settingsGeneration, clock), health: 'rate_limited',
      };
    }
  }
  // Text and timestamps, even when unique in a recent window, do not prove
  // that an unknown-ID post is ours. It remains for manual inspection.
  const results = await Promise.allSettled([
    ...(bindingHealth ? [gateway.storeBufferHealth(bindingHealth)] : []),
    gateway.reconcileBufferDestination(claimed, observed),
  ]);
  if (results.some(result => result.status === 'rejected')) throw new Error('BUFFER_WORKER_FAILED');
  return true;
}

export async function refreshBufferHealth(
  config: BufferConfig, gateway: BufferWorkerGateway, client: BufferWorkerClient, clock: Clock = utcNow,
): Promise<boolean> {
  if (!config.apiKey) return false;
  const target = await gateway.nextBufferHealthCheck();
  if (!target?.enabled || target.mode !== config.mode) return false;
  await gateway.storeBufferHealth(await observeBufferHealth(target, client, clock));
  return true;
}
