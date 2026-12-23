import 'server-only';

import { z } from 'zod';
import type { PreviewValidationReason } from '@/features/observability/events';
import { copyFieldNames, type CopyField, type CopyFields } from './copy-validation';
import type { Owner } from '@/features/auth/owner';
import { mapJob } from '@/features/jobs/queue';
import type { DistributionPreviewLeasedJob } from '@/features/jobs/types';
import { createAdminClient } from '@/lib/supabase/admin';
import { createClient } from '@/lib/supabase/server';
import { readBufferConfig } from './config';
import type { ArticleDistribution, BufferPostStatus, BufferProviderHealth, DistributionChannel, DistributionDestination,
  DistributionMode, DistributionSettings, SelectedChannel } from './types';

type ServerClient = ReturnType<typeof createAdminClient> | Awaited<ReturnType<typeof createClient>>;

async function rpc(client: ServerClient, name: string, args?: Record<string, unknown>): Promise<unknown> {
  const { data, error } = await client.rpc(name, args);
  if (error) {
    // Only intentionally actionable owner errors are safe to return by code; never include DB details.
    const expected = ['UNAUTHORIZED', 'INVALID_BUFFER_SETTINGS', 'BUFFER_SETTINGS_STALE', 'UNVERIFIED_BUFFER_CHANNEL'];
    throw new Error(expected.includes(error.message) ? error.message : 'BUFFER_STORE_FAILED');
  }
  return data;
}

async function ownerClient(owner: Owner) {
  const client = await createClient();
  const { data, error } = await client.auth.getUser();
  if (error || data.user?.id !== owner.id) throw new Error('UNAUTHORIZED');
  return client;
}

function admin(name: string, args?: Record<string, unknown>) {
  return rpc(createAdminClient(), name, args);
}

function boolean(result: unknown): boolean {
  if (typeof result !== 'boolean') throw new Error('INVALID_BUFFER_STORE_RESPONSE');
  return result;
}

export async function getBufferSettings(owner: Owner): Promise<DistributionSettings> {
  return await rpc(await ownerClient(owner), 'owner_buffer_settings') as DistributionSettings;
}

export async function setBufferSettings(owner: Owner, update: {
  expectedGeneration: number;
  enabled: boolean;
  mode: DistributionMode;
  channelIds: readonly string[];
  keyExpiry: string | null;
}): Promise<DistributionSettings> {
  return await rpc(await ownerClient(owner), 'owner_set_buffer_settings', {
    p_expected_generation: update.expectedGeneration, p_enabled: update.enabled, p_mode: update.mode,
    p_channel_ids: update.channelIds, p_key_expiry: update.keyExpiry,
  }) as DistributionSettings;
}

export function readPublicationEffects(owner: Owner, articleId: string) {
  return createAdminClient().rpc('owner_publication_effects', {
    p_owner_id: owner.id, p_article_id: articleId, p_runtime_mode: readBufferConfig()?.mode ?? null,
  });
}

const receiptTimeSchema = z.iso.datetime({ offset: true }).nullable();
const copyFieldsSchema = z.strictObject({ hook: z.string(), summary: z.string(), takeaway: z.string().optional() });
const versionSchema = z.int().nonnegative();
const previewHashSchema = z.string().regex(/^[0-9a-f]{64}$/);
const previewModeSchema = z.enum(['draft', 'live']);
const previewLocaleSchema = z.enum(['pt', 'en']);
const previewServiceSchema = z.enum(['twitter', 'linkedin', 'substack']);
const validationReasonSchema = z.enum(['invalid_json', 'invalid_shape', 'channel_mismatch', 'duplicate_copy',
  'copy_field_invalid', 'canonical_url_invalid', 'prohibited_copy', 'hook_too_long', 'copy_too_long', 'unknown']);
const articleDistributionSchema = z.object({
  articleId: z.string(),
  events: z.array(z.object({
    canRetryPreview: z.boolean(), locale: previewLocaleSchema.nullable(), slug: z.string(),
    destinations: z.array(z.object({ dueAt: receiptTimeSchema, sentAt: receiptTimeSchema, canConsult: z.boolean(),
      previewFields: copyFieldsSchema.nullable(), previewVersion: versionSchema,
      validationReason: validationReasonSchema.nullable(), validationField: z.enum(copyFieldNames).nullable(), canEditPreview: z.boolean() })),
  })),
});

export async function getArticleDistribution(owner: Owner, articleId: string): Promise<ArticleDistribution> {
  const result = await rpc(await ownerClient(owner), 'owner_article_distribution', { p_article_id: articleId });
  const eligibility = articleDistributionSchema.safeParse(result);
  if (!eligibility.success || eligibility.data.articleId !== articleId) throw new Error('INVALID_BUFFER_STORE_RESPONSE');
  return result as ArticleDistribution;
}

const previewEditContextSchema = z.object({ service: previewServiceSchema, mode: previewModeSchema,
  locale: previewLocaleSchema, slug: z.string(), version: versionSchema });

export async function getBufferPreviewEditContext(owner: Owner, eventId: string, channelId: string) {
  return previewEditContextSchema.nullable().parse(await admin('buffer_preview_edit_context', {
    p_owner_id: owner.id, p_event_id: eventId, p_channel_id: channelId,
  }));
}

const savedPreviewSchema = z.object({ previewHash: previewHashSchema, version: versionSchema });

export async function saveBufferPreview(owner: Owner, edit: {
  eventId: string; channelId: string; expectedVersion: number; mode: DistributionMode; fields: CopyFields;
  canonicalUrl: string; text: string;
}) {
  return savedPreviewSchema.nullable().parse(await admin('save_buffer_preview', {
    p_owner_id: owner.id, p_event_id: edit.eventId, p_channel_id: edit.channelId, p_expected_version: edit.expectedVersion,
    p_mode: edit.mode, p_fields: edit.fields, p_canonical_url: edit.canonicalUrl, p_text: edit.text,
  }));
}

export async function approveBufferPreview(owner: Owner, eventId: string, channelId: string,
  previewHash: string, version: number): Promise<boolean> {
  return boolean(await rpc(await ownerClient(owner), 'owner_approve_buffer_preview', {
    p_event_id: eventId, p_channel_id: channelId, p_preview_hash: previewHash, p_version: version,
  }));
}

export async function retryBufferPreview(owner: Owner, eventId: string): Promise<boolean> {
  return boolean(await rpc(await ownerClient(owner), 'owner_retry_buffer_preview', { p_event_id: eventId }));
}

type HealthIdentity = { ownerId: string; expectedGeneration: number; checkedAt: string };
type HealthChannel = Pick<DistributionChannel, 'channelId' | 'service' | 'name' | 'health' | 'canPublish' | 'canRead'>;
export type BufferHealthObservation = HealthIdentity & (
  | { health: 'healthy'; accountId: string; organizationId: string; channels: readonly HealthChannel[] }
  | { health: 'binding_lost'; observedAccountId: string; boundOrganizationId: string }
  | { health: Exclude<BufferProviderHealth, 'healthy'> }
);

export async function storeBufferHealth(observation: BufferHealthObservation): Promise<boolean> {
  return boolean(await admin('store_buffer_health', {
    p_owner_id: observation.ownerId, p_expected_generation: observation.expectedGeneration,
    p_health: observation.health, p_checked_at: observation.checkedAt,
    p_account_id: observation.health === 'healthy' ? observation.accountId
      : observation.health === 'binding_lost' ? observation.observedAccountId : null,
    p_organization_id: observation.health === 'healthy' ? observation.organizationId
      : observation.health === 'binding_lost' ? observation.boundOrganizationId : null,
    p_channels: observation.health === 'healthy' ? observation.channels.map(({ channelId, service, name, health, canPublish, canRead }) =>
      ({ channelId, service, name, health, canPublish, canRead })) : null,
  }));
}

const selectedChannelSchema = z.object({
  accountId: z.string().min(1), organizationId: z.string().min(1), channelId: z.string().min(1),
  service: z.enum(['twitter', 'linkedin', 'substack']), generation: z.int().nonnegative(),
  mode: z.enum(['draft', 'live']),
});

export type ClaimedBufferPreview = {
  job: DistributionPreviewLeasedJob;
  event: Record<string, unknown>;
  slug: string;
  channels: SelectedChannel[];
};

export async function claimBufferPreview(): Promise<ClaimedBufferPreview | null> {
  const data = await admin('claim_buffer_preview');
  if (data === null) return null;
  const row = z.object({ job: z.custom<Parameters<typeof mapJob>[0]>(v => !!v && typeof v === 'object'),
    event: z.record(z.string(), z.unknown()), slug: z.string(), channels: z.array(selectedChannelSchema).max(30) }).parse(data);
  const job = mapJob(row.job);
  if (job.kind !== 'distribution_preview' || job.status !== 'running' || !job.leaseToken || !job.id
    || !Number.isInteger(job.attempts) || job.attempts < 1 || job.attempts > 3) {
    throw new Error('INVALID_BUFFER_PREVIEW_LEASE');
  }
  return { ...row, job: { ...job, status: 'running', leaseToken: job.leaseToken } };
}

type PreviewLease = Pick<DistributionPreviewLeasedJob, 'id' | 'leaseToken'>;
export type PreviewErrorCode = 'AI_UNAVAILABLE' | 'BUDGET_EXCEEDED' | 'INVALID_PREVIEW' | 'PREVIEW_FAILED';
export type PreviewValidationFailure = { reason: PreviewValidationReason; channelId?: string; field?: CopyField };
type PreviewResult = { copies: readonly { channelId: string; text: string; previewHash: string; fields: CopyFields }[] }
  | { errorCode: PreviewErrorCode; retry?: boolean; validation?: PreviewValidationFailure };

export async function bufferPreviewIsCurrent(job: PreviewLease): Promise<boolean> {
  return boolean(await admin('buffer_preview_is_current', { p_job_id: job.id, p_lease_token: job.leaseToken }));
}

export async function finishBufferPreview(job: PreviewLease, result: PreviewResult): Promise<boolean> {
  const validation = 'errorCode' in result ? result.validation : undefined;
  return boolean(await admin('finish_buffer_preview', {
    p_job_id: job.id, p_lease_token: job.leaseToken,
    p_copies: 'copies' in result ? result.copies.map(({ channelId, text, previewHash, fields }) => ({ channelId, text, previewHash, fields })) : null,
    p_error_code: 'errorCode' in result ? result.errorCode : null,
    p_retry: 'errorCode' in result && (result.retry ?? false),
    p_validation_reason: validation?.reason ?? null,
    p_validation_channel_id: validation?.channelId ?? null,
    p_validation_field: validation?.field ?? null,
  }));
}

export type BufferDestinationLease = DistributionDestination & {
  ownerId: string;
  destinationId?: string;
  leaseToken: string;
  leaseStartedAt: string;
  leaseUntil: string;
  providerPostId: string | null;
  attempts: number;
  reconcileAttempts: number;
  settingsGeneration: number;
};

type DestinationLeaseKey = Pick<BufferDestinationLease, 'eventId' | 'channelId' | 'leaseToken'>;

function destinationKey(destination: DestinationLeaseKey) {
  return { p_event_id: destination.eventId, p_channel_id: destination.channelId, p_lease_token: destination.leaseToken };
}

export async function claimBufferDestination(): Promise<BufferDestinationLease | null> {
  return await admin('claim_buffer_destination') as BufferDestinationLease | null;
}

export async function armBufferDestination(destination: BufferDestinationLease): Promise<BufferDestinationLease | null> {
  return await admin('arm_buffer_destination', { ...destinationKey(destination),
    p_preview_hash: destination.previewHash, p_generation: destination.generation, p_mode: destination.mode }) as BufferDestinationLease | null;
}

const armRejection = z.enum(['STALE_INTENT', 'CHANNEL_INVALID', 'LEASE_LOST', 'PREVIEW_CHANGED',
  'APPROVAL_REQUIRED', 'HEALTH_STALE', 'PROVIDER_BLOCKED']);
const armDecision = z.discriminatedUnion('allowed', [
  z.object({ allowed: z.literal(false), code: armRejection }),
  z.object({ allowed: z.literal(true), destination: z.object({
    eventId: z.string(), channelId: z.string(), leaseToken: z.string(), previewHash: previewHashSchema, previewVersion: versionSchema,
    generation: z.number(), mode: z.enum(['draft', 'live']), status: z.literal('armed'),
    armedAt: z.string().datetime({ offset: true }), leaseUntil: z.string().datetime({ offset: true }),
    ownerId: z.string(), accountId: z.string(), organizationId: z.string(), service: z.enum(['twitter', 'linkedin', 'substack']),
    channelName: z.string(), previewText: z.string().min(1), requiresApproval: z.boolean(),
    approvedAt: z.string().nullable(), destinationId: z.string().uuid(),
    leaseStartedAt: z.string().datetime({ offset: true }), checkedAt: z.string().nullable(),
    attempts: z.number().int(), reconcileAttempts: z.number().int(), settingsGeneration: z.number().int(),
    providerPostId: z.null(), providerStatus: z.null(), externalUrl: z.null(), errorCode: z.null(),
    dueAt: z.null(), sentAt: z.null(), canConsult: z.literal(false),
    previewFields: copyFieldsSchema.nullable(), validationReason: z.null(), validationField: z.null(), canEditPreview: z.literal(false),
  }) }),
]);

export type BufferArmDecision = { allowed: true; destination: BufferDestinationLease }
  | { allowed: false; code: z.infer<typeof armRejection> };

export async function armBufferDestinationV2(destination: BufferDestinationLease): Promise<BufferArmDecision> {
  const result = armDecision.safeParse(await admin('arm_buffer_destination_v2', { ...destinationKey(destination),
    p_preview_hash: destination.previewHash, p_generation: destination.generation, p_mode: destination.mode }));
  if (!result.success) throw new Error('INVALID_BUFFER_STORE_RESPONSE');
  const decision = result.data;
  if (!decision.allowed) return decision;
  const armed = decision.destination;
  if (armed.eventId !== destination.eventId || armed.channelId !== destination.channelId
    || armed.leaseToken !== destination.leaseToken || armed.previewHash !== destination.previewHash
    || armed.generation !== destination.generation || armed.mode !== destination.mode) {
    throw new Error('INVALID_BUFFER_STORE_RESPONSE');
  }
  return { allowed: true, destination: armed };
}

export async function deferBufferDestination(destination: DestinationLeaseKey, errorCode: 'PROVIDER_BLOCKED' | 'STALE_INTENT',
  delaySeconds: number): Promise<boolean> {
  return boolean(await admin('defer_buffer_destination', { ...destinationKey(destination), p_error_code: errorCode, p_delay_seconds: delaySeconds }));
}

export type BufferDestinationReceipt = {
  providerPostId: string;
  providerStatus: BufferPostStatus;
  externalUrl?: string | null;
  dueAt: string | null;
  sentAt: string | null;
};
export type BufferDestinationOutcome = ({ outcome: 'accepted' } & BufferDestinationReceipt) | { outcome: 'rejected' | 'uncertain' };

function receiptArgs(receipt: BufferDestinationReceipt | null) {
  return { p_provider_post_id: receipt?.providerPostId ?? null, p_provider_status: receipt?.providerStatus ?? null,
    p_external_url: receipt?.externalUrl ?? null, p_due_at: receipt?.dueAt ?? null, p_sent_at: receipt?.sentAt ?? null };
}

export async function finishBufferDestination(destination: DestinationLeaseKey, result: BufferDestinationOutcome): Promise<boolean> {
  return boolean(await admin('finish_buffer_destination', { ...destinationKey(destination), p_outcome: result.outcome,
    ...receiptArgs(result.outcome === 'accepted' ? result : null) }));
}

export async function claimBufferReconciliation(): Promise<BufferDestinationLease | null> {
  return await admin('claim_buffer_reconciliation') as BufferDestinationLease | null;
}

type BufferConsultationClaim = { result: 'claimed'; destination: BufferDestinationLease }
  | { result: 'unavailable' | 'limited' };

export async function claimBufferConsultation(owner: Owner, eventId: string, channelId: string): Promise<BufferConsultationClaim> {
  const claim = await admin('claim_buffer_consultation', { p_owner_id: owner.id, p_event_id: eventId, p_channel_id: channelId }) as BufferConsultationClaim;
  if (claim?.result === 'unavailable' || claim?.result === 'limited') return claim;
  if (claim?.result === 'claimed' && claim.destination?.ownerId === owner.id && claim.destination.eventId === eventId
    && claim.destination.channelId === channelId && claim.destination.providerPostId && claim.destination.leaseToken) return claim;
  throw new Error('INVALID_BUFFER_STORE_RESPONSE');
}

export async function reconcileBufferDestination(destination: DestinationLeaseKey, receipt: BufferDestinationReceipt | null): Promise<boolean> {
  return boolean(await admin('reconcile_buffer_destination', { ...destinationKey(destination), ...receiptArgs(receipt) }));
}

export async function recoverBufferWork(): Promise<number> {
  const result = await admin('recover_buffer_work');
  if (typeof result !== 'number' || !Number.isInteger(result) || result < 0) throw new Error('INVALID_BUFFER_STORE_RESPONSE');
  return result;
}

export type BufferHealthCheck = {
  ownerId: string;
  generation: number;
  accountId: string | null;
  organizationId: string | null;
  mode: DistributionMode;
  enabled: boolean;
};

export async function nextBufferHealthCheck(): Promise<BufferHealthCheck | null> {
  return await admin('next_buffer_health_check') as BufferHealthCheck | null;
}

export async function bufferWorkDue(): Promise<boolean> {
  return boolean(await admin('buffer_work_due'));
}
