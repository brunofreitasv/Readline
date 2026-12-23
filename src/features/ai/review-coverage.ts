import 'server-only';

import type { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { visibleText } from '@/lib/markdown';
import { replaceFindingQuote } from './review';

type Snapshot = {
  id: string;
  hash: string;
  title: string;
  body: string;
  replacement?: { revisionId: string; findingId: string; quote: string; suggestion: string };
};
export type ReviewCoverage = { gap: boolean; checkedRevisionId: string | null; claimOnly: boolean };

export async function renderReviewSnapshot({ id, hash, title, body, replacement }: Snapshot) {
  const markdown = replacement ? replaceFindingQuote(body, replacement.quote, replacement.suggestion) : body;
  return { id, hash, replacement, text: await visibleText(title, markdown) };
}

export async function cacheReviewCoverage(client: Awaited<ReturnType<typeof createClient>>, revisionId: string): Promise<void> {
  const { data: input, error: inputError } = await client.rpc('owner_review_coverage_input', { p_revision_id: revisionId });
  if (inputError || !Array.isArray(input)) throw new Error(inputError?.message ?? 'REVIEW_READ_FAILED');
  if (input.length) {
    const snapshots = await Promise.all((input as Snapshot[]).map(renderReviewSnapshot));
    const { error } = await createAdminClient().rpc('cache_review_visible_text', { p_snapshots: snapshots });
    if (error) throw new Error(error.message);
  }
}

export async function loadReviewCoverage(
  client: Awaited<ReturnType<typeof createClient>>, revisionId: string,
): Promise<ReviewCoverage> {
  await cacheReviewCoverage(client, revisionId);
  const args = { p_revision_id: revisionId };
  const { data, error } = await client.rpc('owner_review_coverage', args);
  if (error || typeof data?.gap !== 'boolean' || typeof data.claimOnly !== 'boolean') {
    throw new Error(error?.message ?? 'REVIEW_READ_FAILED');
  }
  return data as ReviewCoverage;
}
