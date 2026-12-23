const MAX_SOURCES = 3;
const MAX_PHRASE = 160;
const MAX_URL = 350;
const SOURCE_ID = /^author_source_[1-3]$/u;
const suspicious = /(?:\b(?:password|passwd|api[ _-]?key|access[ _-]?token|bearer|private[ _-]?key)\b|\b(?:sk[-_]|ghp_|github_pat_|AIza)[a-z0-9_-]{12,}\b)/iu;
const nonPublicSuffix = /\.(?:local|localhost|internal|lan|home|onion|arpa|invalid|test|example)$/iu;
const qualifiedName = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/iu;

export type ReviewOptions = { sources: string[]; recheck: boolean };
export type ResearchHint = { id: string; query: string; domain?: string; exactUrl?: string };

function sourceValue(value: string): string | null {
  if (/[\u0000-\u001f\u007f]/u.test(value)) return null;
  const source = value.trim();
  if (!source || suspicious.test(source)) return null;
  if (/^https:\/\//iu.test(source)) {
    if (source.length > MAX_URL || /[\s?#\\]/u.test(source)) return null;
    try {
      const url = new URL(source);
      if (url.protocol !== 'https:' || url.username || url.password || url.port || !qualifiedName.test(url.hostname)
        || nonPublicSuffix.test(url.hostname) || /[\u0000-\u001f\u007f]/u.test(decodeURIComponent(url.pathname))
        || suspicious.test(decodeURIComponent(url.pathname))) return null;
      return url.href.length <= MAX_URL ? url.href : null;
    } catch { return null; }
  }
  if (source.split(/\s+/u).some(token => nonPublicSuffix.test(token) || /^localhost$/iu.test(token)
    || /^\d{1,3}(?:\.\d{1,3}){3}$/u.test(token))) return null;
  return source.length <= MAX_PHRASE && /^[\p{L}\p{N} ._+#()-]+$/u.test(source) && /[\p{L}\p{N}]/u.test(source)
    ? source.replace(/ +/gu, ' ') : null;
}

export function reviewOptions(value: unknown): ReviewOptions {
  if (value === undefined) return { sources:[], recheck:false };
  if (!value || typeof value !== 'object' || Array.isArray(value) || !('sources' in value) || !('recheck' in value)
    || Object.keys(value).some(k => k !== 'sources' && k !== 'recheck') || typeof value.recheck !== 'boolean') {
    throw new Error('INVALID_REVIEW_OPTIONS');
  }
  const raw = typeof value.sources === 'string' && value.sources.length <= MAX_SOURCES * (MAX_URL + 2)
    ? value.sources.split(/\r?\n/u).filter(line => line.trim()) : value.sources;
  if (!Array.isArray(raw) || raw.length > MAX_SOURCES) throw new Error('INVALID_REVIEW_OPTIONS');
  const sources: string[] = [];
  for (const line of raw) {
    const source = typeof line === 'string' && line.length <= MAX_URL ? sourceValue(line) : null;
    if (!source || sources.includes(source)) throw new Error('INVALID_REVIEW_OPTIONS');
    sources.push(source);
  }
  return { sources, recheck:value.recheck };
}

export function researchHints(options: ReviewOptions): ResearchHint[] {
  return options.sources.map((source, index) => {
    const id = 'author_source_' + (index + 1);
    if (source.startsWith('https://')) {
      const { hostname } = new URL(source);
      return { id, query:source, exactUrl:source, domain:hostname };
    }
    return { id, query:source };
  });
}

export function validResearchHint(hint: ResearchHint): boolean {
  if (!SOURCE_ID.test(hint.id) || typeof hint.query !== 'string' || sourceValue(hint.query) !== hint.query) return false;
  if (!hint.query.startsWith('https://')) return hint.domain === undefined && hint.exactUrl === undefined;
  return hint.domain === new URL(hint.query).hostname && hint.exactUrl === hint.query;
}

export function inspectReviewSourceHints(value: string):
  { count: number } & ({ issue: 'limit' | 'field' | null } | { issue: 'line'; line: number }) {
  const lines = value.split(/\r?\n/u).flatMap((raw, index) => raw.trim() ? [{ raw, line: index + 1 }] : []);
  const count = lines.length;
  if (count > MAX_SOURCES) return { count, issue: 'limit' };
  try { reviewOptions({ sources: value, recheck: false }); return { count, issue: null }; }
  catch {
    const seen = new Set<string>();
    for (const { raw, line } of lines) {
      const normalized = raw.length <= MAX_URL ? sourceValue(raw) : null;
      if (!normalized || seen.has(normalized)) return { count, issue: 'line', line };
      seen.add(normalized);
    }
    return { count, issue: 'field' };
  }
}
