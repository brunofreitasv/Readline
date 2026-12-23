'use server';

import { z } from 'zod';
import { requireOwner } from '@/features/auth/owner';
import { isSameOriginRequest } from '@/lib/security/same-origin';
import { BufferClient, type BufferAccount } from './buffer-client';
import { bufferPublicationUrlPolicy, readBufferConfig } from './config';
import { normalizeCopyFields, validateCopy, type CopyFields } from './copy-validation';
import { publicationCanonicalUrl } from './event-schema';
import { lostBufferBinding, lostBufferBindingFromError, mapBufferChannelHealth, mapBufferProviderHealth } from './health';
import { approveBufferPreview, claimBufferConsultation, getArticleDistribution, getBufferSettings, getBufferPreviewEditContext, reconcileBufferDestination,
  retryBufferPreview, saveBufferPreview, setBufferSettings, storeBufferHealth } from './repository';
import type { BufferConsultResult, DistributionMode } from './types';
import { consultClaimedBufferPost } from './worker';
import { bufferSettingsView } from './settings-view-model';

const opaqueId = z.string().regex(/^[a-zA-Z0-9_.:@-]{1,128}$/);
const verifiedId = z.string().regex(/^[a-zA-Z0-9_.:-]{1,128}$/);
const uuid = z.uuid();
const isoDate = z.iso.date().refine(date => date >= '2000-01-01' && date <= '2100-01-01');
const saveSchema = z.strictObject({
  expectedGeneration: z.int().min(0).max(2_147_483_647),
  enabled: z.boolean(), channelIds: z.array(verifiedId).max(30), keyExpiry: isoDate.nullable(),
}).refine(({ enabled, channelIds }) => (!enabled || channelIds.length > 0) && new Set(channelIds).size === channelIds.length);
const connectionSchema = z.strictObject({
  organizationId: opaqueId.optional(), expectedAccountId: opaqueId.optional(),
  expectedGeneration: z.int().min(0).max(2_147_483_647).optional(),
}).refine(input => Boolean(input.organizationId) === Boolean(input.expectedAccountId)
  && Boolean(input.organizationId) === (input.expectedGeneration !== undefined));
const previewVersionSchema = z.int().min(0).max(2_147_483_647);
const approveSchema = z.strictObject({ eventId: uuid, channelId: verifiedId,
  previewHash: z.string().regex(/^[0-9a-f]{64}$/), version: previewVersionSchema });
const editSchema = z.strictObject({ eventId: uuid, channelId: verifiedId, expectedVersion: previewVersionSchema,
  fields: z.strictObject({ hook: z.string().max(2_000), summary: z.string().max(2_000),
    takeaway: z.string().max(2_000).optional() }) });

function canonicalPreviewUrl(locale: 'pt' | 'en' | null, slug: string, mode: DistributionMode): string | null {
  if (!process.env.SITE_URL) return null;
  try {
    return publicationCanonicalUrl(process.env.SITE_URL, locale, slug, bufferPublicationUrlPolicy(mode));
  } catch {
    return null;
  }
}

async function authorize() {
  try {
    if (await isSameOriginRequest()) return await requireOwner();
  } catch {
    // Authentication redirects or errors are intentionally not exposed.
  }
  return null;
}

function fail<T extends string>(code: T) {
  return { ok: false as const, code };
}

function failure(error: unknown) {
  switch (error instanceof Error ? error.message : '') {
    case 'UNAUTHORIZED': return fail('UNAUTHORIZED');
    case 'BUFFER_SETTINGS_STALE': return fail('STALE_SETTINGS');
    case 'UNVERIFIED_BUFFER_CHANNEL': return fail('INVALID_SELECTION');
    case 'INVALID_BUFFER_SETTINGS': return fail('INVALID_INPUT');
    default: return fail('UNAVAILABLE');
  }
}

function displayName(value: string): string {
  return Array.from(value.replace(/[\p{Cc}\p{Cf}]/gu, '').trim()).slice(0, 120).join('');
}

export async function getBufferSettingsAction() {
  const owner = await authorize();
  if (!owner) return fail('UNAUTHORIZED');
  try {
    return { ok: true as const, view: bufferSettingsView(await getBufferSettings(owner)) };
  } catch (error) { return failure(error); }
}

export async function checkBufferConnectionAction(input: { organizationId?: string; expectedAccountId?: string; expectedGeneration?: number } = {}) {
  const owner = await authorize();
  if (!owner) return fail('UNAUTHORIZED');
  const parsed = connectionSchema.safeParse(input);
  if (!parsed.success) return fail('INVALID_INPUT');
  const config = readBufferConfig();
  if (!config) return fail('MISSING_KEY');

  try {
    let settings = await getBufferSettings(owner);
    if (parsed.data.expectedGeneration !== undefined && parsed.data.expectedGeneration !== settings.generation) {
      return fail('STALE_SETTINGS');
    }
    const observation = { ownerId: owner.id, expectedGeneration: settings.generation, checkedAt: new Date().toISOString() };
    const checked = async () => ({
      ok: true as const, view: bufferSettingsView(await getBufferSettings(owner), config), organizations: [],
    });
    if (Date.parse(settings.rateLimitedUntil ?? '') > Date.now()) return await checked();
    let discovered: BufferAccount;
    try {
      discovered = await new BufferClient(config).discover();
    } catch (error) {
      const health = mapBufferProviderHealth(error);
      const lost = lostBufferBindingFromError(settings, error);
      if (!await storeBufferHealth(lost ? { ...observation, ...lost }
        : { ...observation, health: health === 'healthy' ? 'unavailable' : health })) return fail('STALE_SETTINGS');
      return await checked();
    }
    const lost = lostBufferBinding(settings, discovered);
    if (lost) {
      if (!await storeBufferHealth({ ...observation, ...lost })) return fail('STALE_SETTINGS');
      settings = await getBufferSettings(owner);
      if (settings.generation !== observation.expectedGeneration + 1 || settings.accountId !== null || settings.enabled) {
        return fail('STALE_SETTINGS');
      }
      observation.expectedGeneration = settings.generation;
    }
    if (!discovered.organizations.length) {
      if (!lost && !await storeBufferHealth({ ...observation, health: 'unavailable' })) return fail('STALE_SETTINGS');
      return fail('NO_ORGANIZATIONS');
    }
    if (parsed.data.expectedAccountId && parsed.data.expectedAccountId !== discovered.id) return fail('INVALID_SELECTION');
    const selectedId = parsed.data.organizationId ?? settings.organizationId;
    if (!selectedId && (lost || discovered.organizations.length > 1)) {
      return {
        ok: true as const, view: bufferSettingsView(settings, config), accountId: discovered.id,
        organizations: discovered.organizations.map(({ id, name }) => ({ id, name: displayName(name) || id })),
      };
    }
    const selected = selectedId ? discovered.organizations.find(({ id }) => id === selectedId) : discovered.organizations[0];
    if (!selected) return fail('INVALID_SELECTION');
    const channels = selected.channels.map(channel => ({
      channelId: channel.id, name: displayName(channel.displayName || channel.name) || channel.id.slice(0, 120),
      service: channel.service, ...mapBufferChannelHealth(channel),
    }));
    if (channels.length > 150 || [discovered.id, selected.id, ...channels.map(channel => channel.channelId)]
      .some(id => !verifiedId.safeParse(id).success)) {
      if (!await storeBufferHealth({ ...observation, health: 'unavailable' })) return fail('STALE_SETTINGS');
      return await checked();
    }
    if (!await storeBufferHealth({ ...observation, health: 'healthy', accountId: discovered.id,
      organizationId: selected.id, channels })) return fail('STALE_SETTINGS');
    return await checked();
  } catch (error) { return failure(error); }
}

export async function saveBufferSettingsAction(input: {
  expectedGeneration: number; enabled: boolean; channelIds: string[]; keyExpiry: string | null;
}) {
  const owner = await authorize();
  if (!owner) return fail('UNAUTHORIZED');
  const parsed = saveSchema.safeParse(input);
  if (!parsed.success) return fail('INVALID_INPUT');
  const config = readBufferConfig();
  if (parsed.data.enabled && !config) return fail('MISSING_KEY');
  try {
    const current = await getBufferSettings(owner);
    if (current.generation !== parsed.data.expectedGeneration) return fail('STALE_SETTINGS');
    if (parsed.data.channelIds.some(id => !current.channels.some(channel => channel.channelId === id &&
      (channel.selected || (current.providerHealth === 'healthy' && channel.health === 'healthy' && channel.canPublish))))) {
      return fail('INVALID_SELECTION');
    }
    const settings = await setBufferSettings(owner, { ...parsed.data, mode: config?.mode ?? 'draft' });
    return { ok: true as const, view: bufferSettingsView(settings, config) };
  } catch (error) { return failure(error); }
}

export async function readArticleDistributionAction(articleId: string) {
  const owner = await authorize();
  if (!owner) return fail('UNAUTHORIZED');
  if (!uuid.safeParse(articleId).success) return fail('INVALID_INPUT');
  try {
    const config = readBufferConfig();
    const distribution = await getArticleDistribution(owner, articleId);
    return { ok: true as const, distribution: { ...distribution, events: distribution.events.map(event => ({
      ...event, canonicalUrl: config ? canonicalPreviewUrl(event.locale, event.slug, config.mode) : null,
    })) }, runtimeMode: config?.mode ?? null };
  } catch (error) { return failure(error); }
}

export async function consultBufferAction(eventId: string, channelId: string): Promise<BufferConsultResult> {
  const owner = await authorize();
  if (!owner || !uuid.safeParse(eventId).success || !verifiedId.safeParse(channelId).success) return 'unavailable';
  const config = readBufferConfig();
  if (!config) return 'unavailable';

  try {
    const claim = await claimBufferConsultation(owner, eventId, channelId);
    if (claim.result !== 'claimed') return claim.result;
    return await consultClaimedBufferPost(claim.destination, { reconcileBufferDestination, storeBufferHealth }, new BufferClient(config));
  } catch {
    return 'failed';
  }
}

export async function saveBufferPreviewAction(input: {
  eventId: string; channelId: string; expectedVersion: number; fields: CopyFields;
}): Promise<{ previewHash: string; version: number }> {
  const owner = await authorize();
  if (!owner) throw new Error('UNAUTHORIZED');
  const parsed = editSchema.safeParse(input);
  if (!parsed.success) throw new Error('INVALID_INPUT');
  const config = readBufferConfig();
  if (!config) throw new Error('MISSING_KEY');
  const { eventId, channelId, expectedVersion, fields } = parsed.data;
  const context = await getBufferPreviewEditContext(owner, eventId, channelId);
  if (!context || context.version !== expectedVersion || context.mode !== config.mode) throw new Error('STALE_PREVIEW');
  const canonicalUrl = canonicalPreviewUrl(context.locale, context.slug, config.mode);
  if (!canonicalUrl) throw new Error('INVALID_PREVIEW');
  const copy = validateCopy(fields, context.service, canonicalUrl, context.locale);
  if (copy.reason) throw new Error('INVALID_PREVIEW');
  const saved = await saveBufferPreview(owner, { eventId, channelId, expectedVersion, mode: config.mode,
    fields: normalizeCopyFields(fields), canonicalUrl, text: copy.text });
  if (!saved) throw new Error('STALE_PREVIEW');
  return saved;
}

export async function approveBufferPreviewAction(input: {
  eventId: string; channelId: string; previewHash: string; version: number;
}) {
  const owner = await authorize();
  if (!owner) return fail('UNAUTHORIZED');
  const parsed = approveSchema.safeParse(input);
  if (!parsed.success) return fail('INVALID_INPUT');
  try {
    const config = readBufferConfig();
    if (!config) return fail('MISSING_KEY');
    const settings = await getBufferSettings(owner);
    if (!settings.enabled || settings.mode !== config.mode) return fail('STALE_PREVIEW');
    const { eventId, channelId, previewHash, version } = parsed.data;
    if (!await approveBufferPreview(owner, eventId, channelId, previewHash, version)) return fail('STALE_PREVIEW');
    return { ok: true as const };
  } catch (error) { return failure(error); }
}

export async function retryBufferPreviewAction(eventId: string) {
  const owner = await authorize();
  if (!owner) return fail('UNAUTHORIZED');
  if (!uuid.safeParse(eventId).success) return fail('INVALID_INPUT');
  try {
    const config = readBufferConfig();
    if (!config) return fail('MISSING_KEY');
    const settings = await getBufferSettings(owner);
    if (!settings.enabled || settings.mode !== config.mode || !await retryBufferPreview(owner, eventId)) return fail('STALE_PREVIEW');
    return { ok: true as const };
  } catch (error) { return failure(error); }
}
