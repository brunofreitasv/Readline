import 'server-only';

import { createDiagnosticIds, type DiagnosticEvent, type PreviewValidationReason } from '@/features/observability/events';
import { reportDiagnostic, withDiagnosticReports } from '@/features/observability/report';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { actualUsage, estimateUsage, readAiConfig, reserveUsage, settleUsage, type AiConfig } from '@/features/ai/budget';
import type { Usage } from '@/features/ai/contracts';
import { geminiAccessRejected, GeminiOutputError, GeminiProvider, type GeminiTransport } from '@/features/ai/gemini';
import { bufferPublicationUrlPolicy } from './config';
import { parsePublicationEvent, publicationCanonicalUrl, type PublicationEvent } from './event-schema';
import { bufferPreviewIsCurrent, claimBufferPreview, finishBufferPreview,
  type ClaimedBufferPreview, type PreviewErrorCode, type PreviewValidationFailure } from './repository';
import type { ChannelService, DistributionMode, SelectedChannel } from './types';
import { copyFieldNames, normalizeCopyFields, previewCopyBudget, validateCopy, type CopyFields } from './copy-validation';
import { socialPreviewInstruction, type SocialPromptVariant } from './social-prompt';

export type ChannelCopy = { channelId: string; summary: string; hook: string; text: string; previewHash: string; fields: CopyFields };
const copyLimits = { twitter: 280, linkedin: 1_000, substack: 1_000 } as const satisfies Record<ChannelService, number>;
const separator = '\n\n';
const pointCount = (text: string) => [...text].length;

const postLabels = {
  pt: { takeaway: 'A lição que fica: ', link: 'Veja o post completo em:' },
  en: { takeaway: 'The takeaway: ', link: 'Read the full post:' },
} as const;

// Conservative X weight: Latin-1 counts once, everything else up to twice.
// Reserve at least the 23-character t.co cost, and the raw length for links
// that might not be shortened (for example, a localhost test link).
function copyUnits(value: string, service: ChannelService): number {
  if (service !== 'twitter') return pointCount(value);
  let total = 0;
  for (const point of value.normalize('NFC')) total += point.charCodeAt(0) <= 0xff ? 1 : 2;
  return total;
}

function linkUnits(link: string, service: ChannelService): number {
  if (service !== 'twitter') return pointCount(link);
  const host = new URL(link).hostname;
  return ['localhost', '127.0.0.1', '[::1]'].includes(host) ? Math.max(23, copyUnits(link, service)) : 23;
}

function renderCopy(event: PublicationEvent, hook: string, summary: string, takeaway?: string): string {
  const labels = postLabels[event.locale];
  const blocks = [hook, summary];
  if (takeaway !== undefined) blocks.push(labels.takeaway + takeaway);
  blocks.push(labels.link);
  return blocks.join(separator) + '\n';
}

class PreviewValidationError extends Error {
  constructor(readonly validation: PreviewValidationFailure) { super('INVALID_PREVIEW'); }
}

export function previewValidation(cause: unknown): PreviewValidationFailure {
  if (cause instanceof PreviewValidationError) return cause.validation;
  if (cause instanceof SyntaxError) return { reason: 'invalid_json' };
  if (cause instanceof z.ZodError) return { reason: 'invalid_shape' };
  return { reason: 'unknown' };
}

// Reject generated network links and redistribution syntax; only our canonical
// link is appended. NFKC + dot normalization are for validation, not stored text.
export function buildChannelCopy(
  event: PublicationEvent, channel: SelectedChannel, summary: string, hook: string, takeaway?: string,
): ChannelCopy {
  let fields: CopyFields = { hook, summary, takeaway };
  let checked = validateCopy(fields,
    channel.service, event.canonicalUrl, event.locale);
  // Model-generated takeaways are optional; retain the substantive copy when
  // that optional block alone prevents a valid post. Editors use validateCopy directly.
  if (checked.reason === 'copy_too_long' && takeaway !== undefined) {
    const withoutTakeaway = validateCopy({ hook, summary }, channel.service, event.canonicalUrl, event.locale);
    if (!withoutTakeaway.reason) {
      checked = withoutTakeaway;
      fields = { hook, summary };
    }
  }
  if (checked.reason) throw new PreviewValidationError({
    reason: checked.reason, channelId: channel.channelId, field: checked.field ?? undefined,
  });
  const cleanSummary = summary.trim();
  const cleanHook = hook.trim();
  const text = checked.text;
  const previewHash = createHash('sha256').update(JSON.stringify([
    'readline-buffer-v1', event.eventId, channel.accountId, channel.organizationId, channel.channelId,
    channel.service, String(channel.generation), channel.mode, text,
  ]), 'utf8').digest('hex');
  return { channelId: channel.channelId, summary: cleanSummary, hook: cleanHook, text, previewHash, fields: normalizeCopyFields(fields) };
}

function promptInput(event: PublicationEvent, channels: readonly SelectedChannel[], variant: SocialPromptVariant = 'profiles') {
  // Never pass a raw row, owner/channel account IDs, editorial annotations, or
  // arbitrary config to Gemini. Only the published article and needed targets.
  return { title: event.title, bodyMarkdown: event.bodyMarkdown, tags: event.tags, locale: event.locale,
    channels: channels.map(({ channelId, service }) => {
      const responseBudget = Math.floor(3_000 / channels.length);
      if (variant === 'baseline') return { channelId, service, maxCopyUnits: Math.max(0, Math.min(
        copyLimits[service] - copyUnits(renderCopy(event, '', '', ''), service) - linkUnits(event.canonicalUrl, service),
        responseBudget,
      )) };
      const maxCopyUnits = Math.min(previewCopyBudget(service, event.canonicalUrl, event.locale, false), responseBudget);
      return {
        channelId, service, maxCopyUnits,
        maxCopyUnitsWithTakeaway: Math.min(previewCopyBudget(service, event.canonicalUrl, event.locale, true), responseBudget),
        // Leave headroom for imperfect counting, even for a long local URL.
        ...(service === 'twitter' ? { compactMaxCopyUnits: Math.min(155, Math.floor(maxCopyUnits * 0.85)) } : {}),
      };
    }) };
}

const copySchema = z.strictObject({ channelId: z.string(), summary: z.string(), hook: z.string(), takeaway: z.string().optional() });
const compactFields = z.strictObject({ summary: z.string(), hook: z.string() });
const copyWithCompactSchema = copySchema.extend({ compact: z.unknown().optional() });
const copyIdentitySchema = z.looseObject({ channelId: z.string() });

function parseCopies(event: PublicationEvent, channels: readonly SelectedChannel[], output: unknown, variant: SocialPromptVariant): ChannelCopy[] {
  const result = z.array(copyIdentitySchema).length(channels.length).parse(output);
  const byChannel = new Map(result.map(copy => [copy.channelId, copy]));
  if (byChannel.size !== channels.length || channels.some(channel => !byChannel.has(channel.channelId))) {
    throw new PreviewValidationError({ reason: 'channel_mismatch' });
  }
  const seen = new Map<string, ChannelService>();
  return channels.map(channel => {
    const compactAllowed = variant === 'profiles' && channel.service === 'twitter';
    const parsed = (compactAllowed ? copyWithCompactSchema : copySchema).safeParse(byChannel.get(channel.channelId));
    if (!parsed.success) {
      const field = copyFieldNames.find(name => name === parsed.error.issues[0]?.path[0]);
      throw new PreviewValidationError({ reason: 'invalid_shape', channelId: channel.channelId, field });
    }
    const { summary, hook, takeaway } = parsed.data;
    let built: ChannelCopy;
    try {
      built = buildChannelCopy(event, channel, summary, hook, takeaway);
    } catch (primaryError) {
      if (!compactAllowed || !(primaryError instanceof PreviewValidationError) || primaryError.validation.reason !== 'copy_too_long') {
        throw primaryError;
      }
      const compact = compactFields.safeParse('compact' in parsed.data ? parsed.data.compact : undefined);
      if (!compact.success) throw primaryError;
      try { built = buildChannelCopy(event, channel, compact.data.summary, compact.data.hook); }
      catch { throw primaryError; }
    }
    const key = built.text.normalize('NFKC').toLowerCase();
    const otherService = seen.get(key);
    if (otherService && otherService !== channel.service) throw new PreviewValidationError({ reason: 'duplicate_copy' });
    seen.set(key, channel.service);
    return built;
  });
}

function validChannelSet(channels: readonly SelectedChannel[]): boolean {
  return channels.length > 0 && channels.length <= 30
    && new Set(channels.map(channel => channel.channelId)).size === channels.length
    && channels.every(channel => channel.accountId === channels[0].accountId && channel.organizationId === channels[0].organizationId
      && channel.mode === channels[0].mode && channel.generation === channels[0].generation);
}

export async function generateDistributionPreview(event: PublicationEvent, channels: readonly SelectedChannel[],
  signal: AbortSignal, config: AiConfig | null = readAiConfig(), transport?: GeminiTransport, variant: SocialPromptVariant = 'profiles'): Promise<{ copies: ChannelCopy[]; usage: Usage }> {
  if (!config) throw new Error('AI_UNAVAILABLE');
  if (!validChannelSet(channels)) throw new Error('INVALID_PREVIEW');
  const allowCompact = variant === 'profiles' && channels.some(channel => channel.service === 'twitter');
  const schema = {
    type: 'array', minItems: channels.length, maxItems: channels.length,
    items: { type: 'object', additionalProperties: false, required: ['channelId', 'summary', 'hook',
      ...(allowCompact && channels.every(channel => channel.service === 'twitter') ? ['compact'] : []),],
      properties: { channelId: { type: 'string', enum: channels.map(channel => channel.channelId) },
        summary: { type: 'string' }, hook: { type: 'string' }, takeaway: { type: 'string' },
        ...(allowCompact ? { compact: { type: 'object', additionalProperties: false, required: ['hook', 'summary'],
          properties: { hook: { type: 'string' }, summary: { type: 'string' } } } } : {}),
      } },
  };
  const instruction = socialPreviewInstruction(event.locale, channels.map(channel => channel.service), variant);
  const provider = new GeminiProvider(config.apiKey, config.model, transport);
  const { output, usage } = await provider.generateSocialCopy(promptInput(event, channels, variant), instruction,
    schema, result => parseCopies(event, channels, result, variant), signal);
  return { copies: output, usage };
}

function transient(error: unknown): boolean {
  if (error instanceof Error && ['AbortError', 'TimeoutError'].includes(error.name)) return true;
  if (error && typeof error === 'object' && 'status' in error) {
    const status = Number(error.status);
    return status === 429 || status >= 500;
  }
  return error instanceof TypeError && /fetch|network/i.test(error.message);
}

async function runDistributionPreview(claim: ClaimedBufferPreview, mode: DistributionMode): Promise<void> {
  const { job, channels } = claim;
  const start = performance.now();
  const report = (outcome: DiagnosticEvent['outcome'], code: DiagnosticEvent['code'], httpStatus?: number,
    previewValidation?: PreviewValidationReason) =>
    reportDiagnostic({ ...createDiagnosticIds(), workflow: 'distribution', stage: 'distribution.preview', outcome, code,
      jobId: job.id, revisionId: job.revisionId, eventId: job.publicationEventId, attempt: job.attempts,
      durationMs: performance.now() - start, httpStatus, previewValidation });
  const fail = async (errorCode: PreviewErrorCode, retry = false, code: DiagnosticEvent['code'] = errorCode, httpStatus?: number,
    validation?: PreviewValidationFailure) => {
    const recorded = await finishBufferPreview(job, { errorCode, retry, validation });
    report(recorded ? (retry ? 'retry' : 'failed') : 'blocked', recorded ? code : 'LEASE_LOST', httpStatus, validation?.reason);
  };
  if (!validChannelSet(channels) || channels.some(channel => channel.mode !== mode)) {
    await fail('PREVIEW_FAILED');
    return;
  }
  if (!await bufferPreviewIsCurrent(job)) { report('blocked', 'STALE_INTENT'); return; }
  const config = readAiConfig();
  const siteOrigin = process.env.SITE_URL;
  if (!siteOrigin || !config) {
    await fail('AI_UNAVAILABLE');
    return;
  }

  let event: PublicationEvent;
  try {
    const urlPolicy = bufferPublicationUrlPolicy(mode);
    const canonicalUrl = publicationCanonicalUrl(siteOrigin, claim.event.locale, claim.slug, urlPolicy);
    event = parsePublicationEvent({ ...claim.event, canonicalUrl }, siteOrigin, urlPolicy);
    if (event.eventId !== job.publicationEventId || event.revisionId !== job.revisionId) throw new Error('INVALID_EVENT');
  } catch {
    await fail('PREVIEW_FAILED');
    return;
  }

  // Estimate the actual serialized input, not merely the body; do not let an
  // oversized tags field consume an unbounded amount of budget or context.
  const serialized = JSON.stringify(promptInput(event, channels));
  if (Buffer.byteLength(serialized, 'utf8') > 450_000) {
    await fail('PREVIEW_FAILED');
    return;
  }
  let reservation: string;
  try {
    reservation = await reserveUsage(job.id, `${job.leaseToken}:distribution:preview`, estimateUsage(config, serialized, false), config);
  } catch (error) {
    if (error instanceof Error && error.message === 'STALE_LEASE') { report('blocked', 'LEASE_LOST'); return; }
    if (error instanceof Error && error.message === 'BUDGET_EXCEEDED') {
      await fail('BUDGET_EXCEEDED');
      return;
    }
    throw error;
  }

  let stillCurrent: boolean;
  try {
    stillCurrent = await bufferPreviewIsCurrent(job);
  } catch (error) {
    await settleUsage(reservation, BigInt(0));
    throw error;
  }
  if (!stillCurrent) {
    await settleUsage(reservation, BigInt(0));
    report('blocked', 'STALE_INTENT');
    return;
  }

  let result: Awaited<ReturnType<typeof generateDistributionPreview>>;
  try {
    const signal = AbortSignal.timeout(30_000);
    result = await generateDistributionPreview(event, channels, signal, config);
  } catch (error) {
    const status = error && typeof error === 'object' && 'status' in error && typeof error.status === 'number' ? error.status : undefined;
    if (error instanceof GeminiOutputError) {
      await settleUsage(reservation, actualUsage(config, error.usage), error.usage);
      await fail('INVALID_PREVIEW', false, 'INVALID_PREVIEW', undefined, previewValidation(error.cause));
    } else if (geminiAccessRejected(error)) {
      await settleUsage(reservation, BigInt(0));
      await fail('AI_UNAVAILABLE', false, 'PROVIDER_REJECTED', status);
    } else {
      // It is not safe to assume a timeout or a missing usage field is free.
      await settleUsage(reservation, null);
      const code = status === 429 ? 'PROVIDER_RATE_LIMITED'
        : error instanceof Error && ['AbortError', 'TimeoutError'].includes(error.name) ? 'PROVIDER_TIMEOUT' : 'PREVIEW_FAILED';
      await fail('PREVIEW_FAILED', transient(error) && job.attempts < 3, code, status);
    }
    return;
  }
  await settleUsage(reservation, actualUsage(config, result.usage), result.usage);
  // The SQL finish is the atomic post-provider eligibility check. It can yield
  // false on withdrawal/rebinding/lease loss, without saving any spent copy.
  const persisted = await finishBufferPreview(job, { copies: result.copies });
  report(persisted ? 'ok' : 'blocked', persisted ? 'PREVIEW_READY' : 'LEASE_LOST');
}

/** One standalone tick; review precedence and one active preview are enforced by claim_buffer_preview. */
export async function runNextDistributionPreview(mode: DistributionMode): Promise<{ processed: boolean }> {
  return withDiagnosticReports(() => nextDistributionPreview(mode));
}

async function nextDistributionPreview(mode: DistributionMode): Promise<{ processed: boolean }> {
  if (!process.env.BUFFER_API_KEY?.trim()) return { processed: false };
  const claim = await claimBufferPreview();
  if (!claim) return { processed: false };
  const started = performance.now();
  try {
    await runDistributionPreview(claim, mode);
  } catch (error) {
    const job = claim.job;
    reportDiagnostic({ ...createDiagnosticIds(), workflow: 'distribution', stage: 'distribution.preview',
      outcome: 'failed', code: 'BUFFER_WORKER_FAILED', jobId: job.id, revisionId: job.revisionId,
      eventId: job.publicationEventId, attempt: job.attempts, durationMs: performance.now() - started });
    throw error;
  }
  return { processed: true };
}
