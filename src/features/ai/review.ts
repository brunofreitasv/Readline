import type { Finding, Usage } from './contracts';

export const findingStatusLabels = {
  supported: 'Com suporte', contradicted: 'Contradito', inconclusive: 'Inconclusivo',
} satisfies Record<Finding['status'], string>;

export type ReviewCheckpoint = {
  findings: Finding[];
  nextFinding: number;
  calls: { usage: Usage; searchAttributions: string | null }[];
};

export function replaceFindingQuote(body: string, quote: string, suggestion: string): string {
  const start = body.indexOf(quote);
  if (!quote || start < 0 || body.indexOf(quote, start + 1) >= 0) throw new Error('AMBIGUOUS_QUOTE');
  return body.slice(0, start) + suggestion + body.slice(start + quote.length);
}

export function safeEvidenceUrl(value: string): string | null {
  if (value.length > 4096 || /[\u0000-\u0020\u007f]/u.test(value)) return null;
  try {
    const url = new URL(value);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return null;
    return url.href;
  } catch {
    return null;
  }
}
