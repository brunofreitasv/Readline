import { z } from 'zod';
import { protectedEditorialFragments } from './editorial-protection';
import { editorialPatchesConflict, minimalEditorialPatch, renderEditorialDraft } from './editorial-draft';
import type { ResearchHint } from './review-source-hints';
import type { Locale } from '@/features/articles/types';
import { EDITORIAL_CATEGORIES, REVIEW_LIMITS, type Evidence, type FactualClaim, type Finding,
  type ReviewPhaseStatus, type ReviewV2Finding, type EditorialCounts, type Usage } from './contracts';

export const findingStatusLabels = {
  supported: 'Com suporte', contradicted: 'Contradito', inconclusive: 'Inconclusivo',
} satisfies Record<Finding['status'], string>;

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

type EditorialEdit = { quote: string; suggestion: string };
function exactUniqueIndex(body: string, quote: string): number {
  const start = body.indexOf(quote);
  return !quote || start < 0 || body.indexOf(quote, start + 1) >= 0 ? -1 : start;
}

export function applyEditorialEdits(body: string, edits: readonly EditorialEdit[]): string {
  if (!edits.length || edits.length > REVIEW_LIMITS.claims) throw new Error('INVALID_SELECTION');
  const spans = edits.map((edit) => {
    const start = exactUniqueIndex(body, edit.quote);
    if (start < 0) throw new Error('AMBIGUOUS_QUOTE');
    if (edit.quote === edit.suggestion) throw new Error('NO_CHANGE');
    return { ...edit, start, end: start + edit.quote.length };
  }).sort((a, b) => b.start - a.start);
  let result = body;
  let right = body.length;
  for (const span of spans) {
    if (span.end > right) throw new Error('OVERLAPPING_SPANS');
    result = result.slice(0, span.start) + span.suggestion + result.slice(span.end);
    right = span.start;
  }
  if (result === body) throw new Error('NO_CHANGE');
  if (result.length > REVIEW_LIMITS.characters) throw new Error('INPUT_TOO_LARGE');
  return result;
}

const entry = z.object({ quote: z.string().min(1).max(1600), explanation: z.string().min(1).max(2000) });
const editorialEntries = z.array(entry.extend({
  editorialCategory: z.enum(EDITORIAL_CATEGORIES), suggestion: z.string().max(3000),
})).max(REVIEW_LIMITS.claims);
const claimEntries = z.array(z.object({
  quote: z.string().min(1).max(1600),
  // Unknown topics are insufficient; no arbitrary provider-generated query is sent.
  searchTopic: z.string().max(120).nullable(), category: z.enum(['fact', 'opinion', 'experiment']).optional(),
})).max(REVIEW_LIMITS.claims);

export const PUBLIC_RESEARCH_TOPICS = {
  databases: 'database transactions isolation official documentation',
  dotnet: 'Microsoft .NET performance concurrency official documentation',
  web: 'web standards browser HTTP official documentation',
  security: 'software security engineering NIST OWASP standards',
  distributed: 'distributed systems consistency primary research',
  ai: 'language model agents evaluation primary research',
  testing: 'software testing development empirical studies primary research',
  infrastructure: 'cloud infrastructure containers Kubernetes official documentation',
  cryptography: 'applied cryptography NIST standards research',
  networking: 'network protocols IETF standards documentation',
  software: 'software engineering architecture empirical primary research',
  dotnet8_configureawait: 'site:learn.microsoft.com .NET 8 Task.ConfigureAwait ConfigureAwaitOptions',
  dotnet_framework_winforms_async: 'site:learn.microsoft.com Windows Forms .NET Framework InvokeRequired UI thread async',
  aspnet8_minimal_apis: 'site:learn.microsoft.com ASP.NET Core 8 minimal APIs endpoint filters',
  postgres_read_committed: 'site:postgresql.org PostgreSQL read committed FOR UPDATE transaction isolation',
  spec_kit_swe_bench: 'GitHub Spec Kit SWE-bench coding agents benchmark published evaluation',
  swe_bench_verified: 'SWE-bench Verified benchmark official dataset paper OpenAI Princeton',
  model_context_protocol: 'site:modelcontextprotocol.io specification MCP tool annotations transport authorization',
  playwright_auto_waiting: 'site:playwright.dev Playwright actionability auto waiting test isolation',
  openid_pkce: 'OpenID Connect authorization code PKCE RFC 7636 official specification',
  git_history: 'site:git-scm.com book a short history of Git creation first release 2005',
  git_worktree: 'site:git-scm.com git worktree lock prune official documentation',
} as const;
const allowedQueries: ReadonlySet<string> = new Set(Object.values(PUBLIC_RESEARCH_TOPICS));
export const isPublicResearchQuery = (query: string): boolean => allowedQueries.has(query);

function validSpans<T extends { quote: string }>(body: string, entries: T[]): T[] {
  const seen = new Set<string>();
  return entries.filter(({ quote }) => {
    if (!quote.trim() || exactUniqueIndex(body, quote) < 0 || seen.has(quote)) return false;
    seen.add(quote);
    return true;
  });
}

export function parseEditorialSuggestions(body: string, input: unknown): Extract<ReviewV2Finding, { phase: 'editorial' }>[] {
  const signature = protectedEditorialFragments(body);
  const candidates = validSpans(body, editorialEntries.parse(input).filter(item => item.quote !== item.suggestion))
    .flatMap((item, index) => {
      const patch = minimalEditorialPatch(body, { ...item, id: String(index) });
      try {
        return patch && protectedEditorialFragments(renderEditorialDraft(body, [patch])) === signature
          ? [{ item, patch }] : [];
      } catch { return []; }
    });
  const accepted: typeof candidates = [];
  for (const candidate of candidates) {
    const { patch } = candidate;
    const sameChange = (other: typeof candidate) => patch.start === other.patch.start
      && patch.before === other.patch.before && patch.after === other.patch.after;
    // The quotes include context. Only competing edits to the actual changed text are unsafe.
    if (accepted.some(sameChange) || candidates.some(other => other !== candidate && !sameChange(other)
      && editorialPatchesConflict(other.patch, patch))) continue;
    try {
      const merged = renderEditorialDraft(body, [...accepted.map(other => other.patch), patch]);
      if (protectedEditorialFragments(merged) === signature) accepted.push(candidate);
    } catch { /* An invalid combined patch is not applied. */ }
  }
  return accepted.map(({ item }) => ({ ...item, id: crypto.randomUUID(), phase: 'editorial', outcome: 'suggestion',
    category: 'opinion', status: 'inconclusive', evidence: [] }));
}

function insufficientExplanation(locale: Locale, hasQuery: boolean) {
  if (locale === 'pt') return hasQuery
    ? 'Os trechos retornados não forneceram evidência rastreável suficiente.'
    : 'Não há uma consulta pública aprovada e relevante para checar esta alegação.';
  return hasQuery
    ? 'The returned snippets did not provide enough traceable evidence.'
    : 'No relevant, approved public query is available for this claim.';
}

export function parseFactualClaims(body: string, input: unknown, locale: Locale = 'en', hints: readonly ResearchHint[] = []): FactualClaim[] {
  return validSpans(body, claimEntries.parse(input).filter(item => !item.category || item.category === 'fact'))
    .map(({ quote, searchTopic }) => {
      const searchQuery = searchTopic && Object.hasOwn(PUBLIC_RESEARCH_TOPICS, searchTopic)
        ? PUBLIC_RESEARCH_TOPICS[searchTopic as keyof typeof PUBLIC_RESEARCH_TOPICS] : undefined;
      const searchHint = hints.find(hint => hint.id === searchTopic)?.id;
      return { id: crypto.randomUUID(), quote, phase: 'factual', category: 'fact', status: 'inconclusive',
        editorialCategory: null, outcome: 'insufficient', suggestion: null, evidence: [], searchQuery, ...(searchHint ? { searchHint } : {}),
        explanation: insufficientExplanation(locale, Boolean(searchQuery || searchHint)) };
    });
}

const factualAssessment = z.object({
  correction: z.unknown().optional(),
  explanation: z.string().min(1).max(3000),
  references: z.array(z.discriminatedUnion('relation', [
    z.object({ id: z.string().min(1).max(32), relation: z.enum(['supports','challenges','qualifies']),
      excerpt: z.string().min(20).max(320) }),
    z.object({ id: z.string().min(1).max(32), relation: z.literal('irrelevant'), excerpt: z.null() }),
  ])).max(8),
});
const correctionSchema = z.object({
  text: z.string().trim().min(1).max(800),
  supportIds: z.array(z.string().min(1).max(32)).min(1).max(8),
});
const numbersIn = (text: string): string[] => text.match(/[+−-]?\p{N}+(?:[.,]\p{N}+)*[%‰]?/gu) ?? [];

function hasCitedNumbers(quote: string, correction: string, evidence: Evidence[], supportIds: string[]): boolean {
  const seen = new Set(numbersIn(quote));
  for (const source of evidence) {
    if (source.supportId && supportIds.includes(source.supportId)) {
      for (const number of numbersIn(source.excerpt ?? '')) seen.add(number);
    }
  }
  // This check covers literal new numbers, not semantic entailment.
  return numbersIn(correction).every(number => seen.has(number));
}

const hasMaterialText = (excerpt: string): boolean => (excerpt.match(/[\p{L}\p{N}]/gu)?.length ?? 0) >= 10;

export function assessFactualClaim(claim: FactualClaim, input: unknown, sources: Evidence[], locale: Locale = 'en'): FactualClaim {
  const answer = factualAssessment.parse(input);
  const insufficient: FactualClaim = { ...claim, status: 'inconclusive', outcome: 'insufficient', suggestion: null,
    evidence: [], explanation: insufficientExplanation(locale, Boolean(claim.searchQuery || claim.searchHint)) };
  if (!sources.length || answer.references.length !== sources.length) return insufficient;
  const seen = new Set<string>();
  const evidence: Evidence[] = [];
  for (const ref of answer.references) {
    const source = sources.find(item => item.supportId === ref.id);
    if (!source || seen.has(ref.id) || !safeEvidenceUrl(source.url)) return insufficient;
    seen.add(ref.id);
    if (ref.relation === 'irrelevant') continue;
    if (!source.excerpt?.includes(ref.excerpt) || !hasMaterialText(ref.excerpt)) return insufficient;
    evidence.push({ ...source, excerpt: ref.excerpt, relation: ref.relation, provenance: 'tavily_snippet' });
  }
  if (!evidence.length) return insufficient;
  const supports = evidence.some(item => item.relation === 'supports');
  const challenges = evidence.some(item => item.relation === 'challenges');
  const qualified = evidence.some(item => item.relation === 'qualifies');
  const outcome = qualified || (supports && challenges) ? 'mixed' : supports ? 'supported' : 'challenged';
  const correction = correctionSchema.safeParse(answer.correction);
  const suggestion = (outcome === 'challenged' || outcome === 'mixed') && correction.success
    && correction.data.text !== claim.quote && /^[^\u0000-\u001f\u007f]+$/u.test(correction.data.text)
    && new Set(correction.data.supportIds).size === correction.data.supportIds.length
    && correction.data.supportIds.every(id => evidence.some(item => item.supportId === id))
    && correction.data.supportIds.some(id => evidence.some(item => item.supportId === id && item.relation !== 'supports'))
    && hasCitedNumbers(claim.quote, correction.data.text, evidence, correction.data.supportIds)
    ? correction.data.text : null;
  return { ...claim, outcome, evidence, suggestion, explanation: answer.explanation,
    status: outcome === 'supported' ? 'supported' : outcome === 'challenged' ? 'contradicted' : 'inconclusive' };
}

export type ReviewCheckpointV2 = {
  version: 2;
  nextPhase: 'editorial' | 'claims' | 'assessment' | 'done';
  editorialStatus: ReviewPhaseStatus;
  factualStatus: ReviewPhaseStatus;
  claims: FactualClaim[];
  cursor: number;
  calls: { usage: Usage }[];
  editorialCounts?: EditorialCounts;
};

export function reviewPhaseStatuses(job: { status: string; checkpoint: Record<string, unknown> } | null,
  aiEnabled: boolean, searchEnabled: boolean) {
  const active = job?.status === 'queued' || job?.status === 'running';
  const fallback = job?.status === 'cancelled' ? 'cancelled' : job?.status === 'failed' ? 'failed' : active ? 'pending' : 'not_started';
  const checkpoint = job?.checkpoint?.version === 2 ? job.checkpoint as ReviewCheckpointV2 : null;
  function resolve(phase: ReviewPhaseStatus | undefined, available: boolean): ReviewPhaseStatus {
    if (phase && phase !== 'pending') return phase;
    if (!aiEnabled) return 'disabled';
    if (!available) return 'unavailable';
    return fallback;
  }
  return { active, editorialStatus: resolve(checkpoint?.editorialStatus, true),
    factualStatus: resolve(checkpoint?.factualStatus, searchEnabled) };
}

export function checkpointPhaseStatus(
  job: { status: string; checkpoint: Record<string, unknown> },
  phase: 'editorial' | 'factual',
): ReviewPhaseStatus | 'queued' | 'running' {
  const checkpoint = job.checkpoint?.version === 2 ? job.checkpoint as ReviewCheckpointV2 : null;
  const recorded = phase === 'editorial' ? checkpoint?.editorialStatus : checkpoint?.factualStatus;
  if (recorded && recorded !== 'pending' && recorded !== 'not_started') return recorded;
  switch (job.status) {
    case 'running':
      return phase === 'factual' && (!checkpoint || checkpoint.nextPhase === 'editorial') ? 'queued' : 'running';
    case 'queued': case 'cancelled': case 'failed':
      return job.status;
    case 'uncertain':
      return 'failed';
    default:
      return 'not_started';
  }
}

export function reviewEditPreview(body: string, edit: EditorialEdit) {
  try {
    return { canApply: true as const, body: applyEditorialEdits(body, [edit]) };
  } catch {
    return { canApply: false as const };
  }
}
