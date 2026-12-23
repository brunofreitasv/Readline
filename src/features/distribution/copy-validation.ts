import type { PreviewValidationReason } from '@/features/observability/events';
import type { ChannelService } from './types';

export type CopyFields = { hook: string; summary: string; takeaway?: string };
export const copyFieldNames = ['hook', 'summary', 'takeaway'] as const;
export type CopyField = typeof copyFieldNames[number];
export type CopyValidation = {
  text: string;
  units: number;
  limit: number;
  reason: PreviewValidationReason | null;
  local: boolean;
  field: CopyField | null;
};

const limits: Record<ChannelService, number> = { twitter: 280, linkedin: 1_000, substack: 1_000 };
const labels = {
  pt: { takeaway: 'A lição que fica: ', link: 'Veja o post completo em:' },
  en: { takeaway: 'The takeaway: ', link: 'Read the full post:' },
} as const;
const pointCount = (value: string) => [...value].length;

function units(value: string, service: ChannelService): number {
  if (service !== 'twitter') return pointCount(value);
  return [...value.normalize('NFC')].reduce((total, char) => total + (char.charCodeAt(0) <= 0xff ? 1 : 2), 0);
}

function isLocalHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/u, '');
  if (host === 'localhost' || host.endsWith('.localhost') || host === '[::1]') return true;
  // WHATWG URL parsing canonicalizes supported IPv4 spellings first. Restrict
  // this check to a dotted numeric address so a DNS name cannot match 127/8.
  const octets = host.split('.');
  return octets.length === 4 && octets.every(part => /^\d{1,3}$/u.test(part) && Number(part) <= 255)
    && Number(octets[0]) === 127;
}

function cleanField(value: string): { text: string; reason: PreviewValidationReason | null } {
  if (typeof value !== 'string' || value.length > 2_000) return { text: '', reason: 'copy_field_invalid' };
  const text = value.trim();
  const probe = text.normalize('NFKC').replace(/[\u3002\uFF61]/gu, '.');
  const urlLike = /(?:^|[^\p{L}\p{N}])(?:https?|hxxps?|ftp|mailto|file|data|javascript|tel|sms|ipfs|magnet):|(?:^|\s)(?:www\.)|(?:\d{1,3}\.){3}\d{1,3}|\[[\da-f:]+:[\da-f:]*\]/iu;
  const domainLike = /[\p{L}\p{N}-]+\.(?:[\p{L}]{2,}|xn--[\p{L}\p{N}-]+)(?=$|[^\p{L}\p{N}-])/iu;
  // These are common technical identifiers, not hosts, only when standing alone.
  const domainProbe = probe.replace(/(?<![\p{L}\p{N}./:-])(?:Node\.js|ASP\.NET)(?![\p{L}\p{N}/:-]|\.(?=[\p{L}\p{N}]))/giu, '');
  const markdown = /[*\x60]|~~|(?:^|\s)_[^_]+_(?=$|[\s.,!?])|^(?:>|[-+]\s)/u;
  if (!text) return { text, reason: 'copy_field_invalid' };
  if (/[@#]|[\p{Cc}\p{Cf}\p{Cs}]|\/\/|\]\(|<[^>]*>/u.test(probe)
    || urlLike.test(probe) || domainLike.test(domainProbe) || markdown.test(probe)) {
    return { text, reason: 'prohibited_copy' };
  }
  return { text, reason: null };
}

export const MAX_HOOK_WORDS = 10;
export function copyWordCount(value: string): number {
  return value.trim() ? value.trim().split(/\s+/u).length : 0;
}

export function validateCopy(fields: CopyFields, service: ChannelService, canonicalUrl: string,
  locale: 'pt' | 'en'): CopyValidation {
  const limit = limits[service];
  let reason: PreviewValidationReason | null = null;
  const hook = cleanField(fields.hook);
  const summary = cleanField(fields.summary);
  const takeaway = fields.takeaway === undefined || /^ *$/u.test(fields.takeaway) ? null : cleanField(fields.takeaway);
  reason = hook.reason ?? summary.reason ?? takeaway?.reason ?? null;
  let field: CopyField | null = hook.reason ? 'hook' : summary.reason ? 'summary' : takeaway?.reason ? 'takeaway' : null;
  if (!reason && copyWordCount(hook.text) > MAX_HOOK_WORDS) {
    reason = 'hook_too_long';
    field = 'hook';
  }

  let url: URL | null = null;
  try { url = new URL(canonicalUrl); } catch { reason ??= 'canonical_url_invalid'; }
  const local = !!url && isLocalHost(url.hostname);
  const blocks = [hook.text, summary.text];
  if (takeaway) blocks.push(labels[locale].takeaway + takeaway.text);
  blocks.push(labels[locale].link);
  const text = blocks.join('\n\n') + '\n' + canonicalUrl;
  const rawLinkUnits = units(canonicalUrl, service);
  const reservedLinkUnits = service === 'twitter' ? (local ? Math.max(23, rawLinkUnits) : 23) : rawLinkUnits;
  const count = units(text, service) - rawLinkUnits + reservedLinkUnits;
  if (pointCount(text) > 1_500 || count > limit) reason ??= 'copy_too_long';
  return { text, units: count, limit, reason, local, field };
}

// Use the exact renderer and counter, subtracting a single ASCII placeholder per field.
export function previewCopyBudget(service: ChannelService, canonicalUrl: string, locale: 'pt' | 'en', withTakeaway: boolean): number {
  const probe = validateCopy({ hook: 'h', summary: 's', ...(withTakeaway ? { takeaway: 't' } : {}) }, service, canonicalUrl, locale);
  if (probe.reason) return 0;
  const placeholders = withTakeaway ? 3 : 2;
  return Math.min(probe.limit - probe.units, 1_500 - pointCount(probe.text)) + placeholders;
}

export function normalizeCopyFields({ hook, summary, takeaway }: CopyFields): CopyFields {
  const closing = takeaway?.trim();
  return { hook: hook.trim(), summary: summary.trim(), ...(closing ? { takeaway: closing } : {}) };
}

export function copyFieldsFromPreview(text: string | null, service: ChannelService, locale: 'pt' | 'en'): CopyFields | null {
  if (!text) return null;
  const blocks = text.split('\n\n');
  const [hook, summary] = blocks;
  if (blocks.length < 3 || blocks.length > 4 || !hook || !summary) return null;
  const ending = blocks.at(-1)!;
  const prefix = labels[locale].link + '\n';
  if (!ending.startsWith(prefix)) return null;
  const takeaway = blocks.length === 4 ? blocks[2].slice(labels[locale].takeaway.length) : undefined;
  const fields = normalizeCopyFields({ hook, summary, takeaway });
  const validated = validateCopy(fields, service, ending.slice(prefix.length), locale);
  return !validated.reason && validated.text === text ? fields : null;
}
