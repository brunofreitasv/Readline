import 'server-only';

import { createDiagnosticIds, type DiagnosticEvent } from '@/features/observability/events';
import { reportDiagnostic, withDiagnosticReports } from '@/features/observability/report';
import { BufferError, type BufferChannel, type BufferClient, type BufferPostReceipt } from './buffer-client';
import { bufferPublicationUrlPolicy, type BufferConfig } from './config';
import { previewMatchesPublicationOrigin } from './event-schema';
import { lostBufferBinding, lostBufferBindingFromError, mapBufferChannelHealth, mapBufferProviderHealth } from './health';
import type { BufferDestinationLease, BufferDestinationOutcome, BufferDestinationReceipt, BufferHealthObservation } from './repository';
import type { BufferConsultResult } from './types';

type Repository = typeof import('./repository');
type Gateway = Pick<Repository, 'claimBufferDestination' | 'armBufferDestinationV2' | 'deferBufferDestination'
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
async function observeBufferHealth(target: HealthTarget, client: BufferWorkerClient, checkedAt: string): Promise<BufferHealthObservation> {
  const observation = { ownerId: target.ownerId, expectedGeneration: target.generation, checkedAt };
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
    && armed.destinationId === claimed.destinationId
    && armed.mode === config.mode && armed.mode === claimed.mode && armed.generation === claimed.generation
    && armed.leaseToken === claimed.leaseToken && armed.previewHash === claimed.previewHash
    && armed.previewVersion === claimed.previewVersion
    && armed.previewText === claimed.previewText && armed.requiresApproval === claimed.requiresApproval
    && (!claimed.requiresApproval || (armed.approvedAt !== null && armed.approvedAt === claimed.approvedAt));
}

const receiptFields = (post: BufferPostReceipt): BufferDestinationReceipt => ({
  providerPostId: post.id, providerStatus: post.status, externalUrl: post.externalLink, dueAt: post.dueAt, sentAt: post.sentAt,
});

function reportDistribution(job: BufferDestinationLease | null, stage: DiagnosticEvent['stage'],
  outcome: DiagnosticEvent['outcome'], code: DiagnosticEvent['code'], start: number, httpStatus?: number): void {
  try {
    reportDiagnostic({ ...createDiagnosticIds(), workflow: 'distribution', stage, outcome, code,
      eventId: job?.eventId, destinationId: job?.destinationId,
      attempt: stage === 'distribution.reconcile' ? job?.reconcileAttempts : job?.attempts, durationMs: performance.now() - start, httpStatus });
  } catch { /* An unavailable telemetry sink cannot affect the send. */ }
}

function reportReceipt(job: BufferDestinationLease, stage: 'distribution.buffer' | 'distribution.reconcile',
  status: BufferDestinationReceipt['providerStatus'], start: number) {
  if (status === 'error') {
    reportDistribution(job, stage, 'failed', 'PROVIDER_POST_ERROR', start);
    return;
  }
  const code = status === 'sent' ? 'BUFFER_PUBLISHED' : status === 'scheduled' ? 'BUFFER_SCHEDULED'
    : status === 'draft' || status === 'needs_approval' ? 'BUFFER_DRAFT_ACCEPTED' : 'BUFFER_ACCEPTED';
  reportDistribution(job, stage, 'ok', code, start);
}

function outcomeForMutationError(error: unknown): BufferDestinationOutcome {
  // Do not treat an HTTP or GraphQL error envelope as proof nothing happened.
  return { outcome: error instanceof BufferError && error.code === 'rejected' ? 'rejected' : 'uncertain' };
}

export function dispatchNextBufferDestination(
  config: BufferConfig, gateway: BufferWorkerGateway, client: BufferWorkerClient, clock: Clock = utcNow,
): Promise<boolean> {
  return withDiagnosticReports(() => dispatchBufferDestination(config, gateway, client, clock));
}

async function dispatchBufferDestination(
  config: BufferConfig, gateway: BufferWorkerGateway, client: BufferWorkerClient, clock: Clock,
): Promise<boolean> {
  if (!config.apiKey) return false;
  const claimed = await gateway.claimBufferDestination();
  if (!claimed) return false;

  const armStart = performance.now();
  const localBlock = claimed.mode !== config.mode ? 'STALE_INTENT' : !claimed.previewHash || !claimed.previewText
    ? 'PREVIEW_CHANGED' : claimed.requiresApproval && !claimed.approvedAt ? 'APPROVAL_REQUIRED'
    : config.mode === 'live'
      && !previewMatchesPublicationOrigin(claimed.previewText, process.env.SITE_URL, bufferPublicationUrlPolicy('live'))
      ? 'STALE_INTENT' : null;
  if (localBlock) {
    await gateway.deferBufferDestination(claimed, 'PROVIDER_BLOCKED', 3_600);
    reportDistribution(claimed, 'distribution.pre_arm', 'blocked', localBlock, armStart);
    return true;
  }

  // Discovery runs after claim. Use the exact DB lease timestamp as its lower bound
  // so app-clock skew or Date's millisecond rounding cannot invalidate a fresh check.
  const healthStart = performance.now();
  const observed = await observeBufferHealth(claimed, client, claimed.leaseStartedAt);
  let stored: boolean;
  try {
    stored = await gateway.storeBufferHealth(observed);
  } catch (error) {
    reportDistribution(claimed, 'distribution.health', 'failed', 'BUFFER_WORKER_FAILED', healthStart);
    throw error;
  }
  const canPublish = observed.health === 'healthy'
    && observed.accountId === claimed.accountId && observed.organizationId === claimed.organizationId
    && observed.channels.some(channel => channel.channelId === claimed.channelId
      && channel.service === claimed.service && channel.health === 'healthy' && channel.canPublish);
  if (!stored || !canPublish) {
    const seconds = Math.min(3_600, (observed.health === 'rate_limited' ? 900 : 60) * claimed.attempts);
    await gateway.deferBufferDestination(claimed, 'PROVIDER_BLOCKED', Math.max(60, seconds));
    reportDistribution(claimed, 'distribution.health', 'blocked',
      observed.health === 'rate_limited' ? 'PROVIDER_RATE_LIMITED' : 'PROVIDER_BLOCKED', healthStart);
    return true;
  }

  reportDistribution(claimed, 'distribution.health', 'ok', 'OK', healthStart);
  const armCallStart = performance.now();
  let armed: BufferDestinationLease | null;
  try {
    const decision = await gateway.armBufferDestinationV2(claimed);
    if (!decision.allowed) {
      reportDistribution(claimed, 'distribution.pre_arm', 'blocked', decision.code, armCallStart);
      return true;
    }
    armed = decision.destination;
  } catch (error) {
    reportDistribution(claimed, 'distribution.pre_arm', 'failed', 'BUFFER_WORKER_FAILED', armCallStart);
    throw error;
  }
  if (!armed || !isExactArm(claimed, armed, config, clock()) || !armed.previewText) {
    reportDistribution(claimed, 'distribution.pre_arm', 'blocked', 'LEASE_LOST', armCallStart);
    return true;
  }
  reportDistribution(claimed, 'distribution.pre_arm', 'ok', 'OK', armCallStart);

  // This is the ONLY mutation call site, after receiving a one-time arm.
  // Do not catch receipt persistence failures here or ever resubmit this arm.
  const bufferStart = performance.now();
  let outcome: BufferDestinationOutcome;
  let httpStatus: number | undefined;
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
    httpStatus = error instanceof BufferError ? error.httpStatus : undefined;
  }
  if (outcome.outcome !== 'accepted') reportDistribution(armed, 'distribution.buffer', 'failed',
    outcome.outcome === 'rejected' ? 'BUFFER_REJECTED' : 'BUFFER_UNKNOWN_EFFECT', bufferStart, httpStatus);
  if (rateLimited) {
    // A 429 does not authorize a retry of this already armed mutation.
    // Try both durable writes without letting one suppress the other.
    const results = await Promise.allSettled([
      gateway.storeBufferHealth({ ...observedAt(armed.ownerId, armed.settingsGeneration, clock), health: 'rate_limited' }),
      gateway.finishBufferDestination(armed, outcome),
    ]);
    if (results.some(result => result.status === 'rejected')) throw new Error('BUFFER_WORKER_FAILED');
  } else {
    try {
      const persisted = await gateway.finishBufferDestination(armed, outcome);
      if (persisted && outcome.outcome === 'accepted') reportReceipt(armed, 'distribution.buffer', outcome.providerStatus, bufferStart);
      else if (!persisted) reportDistribution(armed, 'distribution.buffer', 'failed', 'LEASE_LOST', bufferStart);
    } catch (error) {
      reportDistribution(armed, 'distribution.buffer', 'failed', 'BUFFER_WORKER_FAILED', bufferStart);
      throw error;
    }
  }
  return true;
}

export function reconcileNextBufferPost(
  config: BufferConfig, gateway: BufferWorkerGateway, client: BufferWorkerClient, clock: Clock = utcNow,
): Promise<boolean> {
  return withDiagnosticReports(async () => {
    if (!config.apiKey) return false;
    const claimed = await gateway.claimBufferReconciliation();
    if (!claimed) return false;
    await reconcileClaimedBufferPost(claimed, gateway, client, clock);
    return true;
  });
}

type ReconciliationGateway = Pick<Gateway, 'storeBufferHealth' | 'reconcileBufferDestination'>;
type ReconciliationClient = Pick<BufferWorkerClient, 'discover' | 'getPost'>;

export function consultClaimedBufferPost(
  claimed: BufferDestinationLease, gateway: ReconciliationGateway, client: ReconciliationClient,
): Promise<BufferConsultResult> {
  return withDiagnosticReports(() => reconcileClaimedBufferPost(claimed, gateway, client, utcNow));
}

async function reconcileClaimedBufferPost(
  claimed: BufferDestinationLease, gateway: ReconciliationGateway, client: ReconciliationClient, clock: Clock,
): Promise<BufferConsultResult> {
  const reconcileStart = performance.now();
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
  const storedReceipt = results.at(-1);
  if (storedReceipt?.status === 'fulfilled' && storedReceipt.value && observed && observed.providerStatus !== claimed.providerStatus) {
    reportReceipt(claimed, 'distribution.reconcile', observed.providerStatus, reconcileStart);
  } else if (storedReceipt?.status === 'rejected') {
    reportDistribution(claimed, 'distribution.reconcile', 'failed', 'BUFFER_WORKER_FAILED', reconcileStart);
  } else if (!storedReceipt?.value) {
    reportDistribution(claimed, 'distribution.reconcile', 'blocked', 'LEASE_LOST', reconcileStart);
  } else if (!observed && claimed.providerPostId !== null) {
    reportDistribution(claimed, 'distribution.reconcile', 'retry', 'BUFFER_POLL_RETRY', reconcileStart);
  } else if (!observed) {
    reportDistribution(claimed, 'distribution.reconcile', 'blocked', 'BUFFER_UNKNOWN_EFFECT', reconcileStart);
  } else {
    reportDistribution(claimed, 'distribution.reconcile', 'ok', 'OK', reconcileStart);
  }
  if (results.some(result => result.status === 'rejected')) throw new Error('BUFFER_WORKER_FAILED');
  if (storedReceipt?.status !== 'fulfilled' || !storedReceipt.value) return 'failed';
  if (observed) return 'updated';
  return bindingHealth?.health === 'rate_limited' ? 'limited' : 'failed';
}

export function refreshBufferHealth(
  config: BufferConfig, gateway: BufferWorkerGateway, client: BufferWorkerClient, clock: Clock = utcNow,
): Promise<boolean> {
  return withDiagnosticReports(() => refreshHealth(config, gateway, client, clock));
}

async function refreshHealth(
  config: BufferConfig, gateway: BufferWorkerGateway, client: BufferWorkerClient, clock: Clock,
): Promise<boolean> {
  if (!config.apiKey) return false;
  const target = await gateway.nextBufferHealthCheck();
  if (!target?.enabled || target.mode !== config.mode) return false;
  const start = performance.now();
  const observed = await observeBufferHealth(target, client, clock().toISOString());
  try {
    const stored = await gateway.storeBufferHealth(observed);
    const healthy = stored && observed.health === 'healthy';
    reportDistribution(null, 'distribution.health', healthy ? 'ok' : 'blocked', healthy ? 'OK'
      : observed.health === 'rate_limited' ? 'PROVIDER_RATE_LIMITED' : 'PROVIDER_BLOCKED', start);
  } catch (error) {
    reportDistribution(null, 'distribution.health', 'failed', 'BUFFER_WORKER_FAILED', start);
    throw error;
  }
  return true;
}
