import 'server-only';
import { z } from 'zod';
import type { Evidence } from './contracts';
import { validResearchHint, type ResearchHint } from './review-source-hints';
import { isPublicResearchQuery, safeEvidenceUrl } from './review';

const resultSchema = z.object({
  results: z.array(z.object({ url: z.string(), title: z.string(), content: z.string() })),
});

export async function searchCommunity(query: string, apiKey: string, signal: AbortSignal, hint?: ResearchHint): Promise<Evidence[]> {
  if (hint ? hint.query !== query || !validResearchHint(hint) : !isPublicResearchQuery(query)) throw new Error('UNSAFE_SEARCH_QUERY');
  const response = await fetch('https://api.tavily.com/search', {
    method: 'POST', redirect: 'error', signal, cache: 'no-store',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      query, search_depth: 'basic', max_results: 8, auto_parameters: false,
      include_answer: false, include_raw_content: false,
      ...(hint?.domain ? { include_domains: [hint.domain] } : {}),
    }),
  });
  if (!response.ok) throw Object.assign(new Error('SEARCH_FAILED'), { status: response.status });
  const { results } = resultSchema.parse(await response.json());
  const seen = new Set<string>();
  const consultedAt = new Date().toISOString();
  return results.slice(0, 8).flatMap(({ url, title, content }, index) => {
    const safeUrl = safeEvidenceUrl(url);
    if (!safeUrl || (hint?.exactUrl && safeUrl !== hint.exactUrl) || seen.has(safeUrl) || !content.trim()) return [];
    seen.add(safeUrl);
    return [{ url: safeUrl, title: title.trim().slice(0, 300) || new URL(safeUrl).hostname,
      excerpt: content.trim().slice(0, 1600), consultedAt, supportId: String(index + 1), provenance: 'tavily_snippet' as const }];
  });
}
