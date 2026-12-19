import 'server-only';

import type { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { visibleText } from '@/lib/markdown';

type Snapshot = { id: string; hash: string; title: string; body: string };
export type ReviewCoverage = { gap: boolean; checkedRevisionId: string | null; claimOnly: boolean };

export async function loadReviewCoverage(
  client: Awaited<ReturnType<typeof createClient>>, revisionId: string,
): Promise<ReviewCoverage> {
  const args = { p_revision_id: revisionId };
  const { data: input, error: inputError } = await client.rpc('owner_review_coverage_input', args);
  if (inputError || !Array.isArray(input)) throw new Error(inputError?.message ?? 'REVIEW_READ_FAILED');
  if (input.length) {
    const snapshots = await Promise.all((input as Snapshot[]).map(async ({ id, hash, title, body }) =>
      ({ id, hash, text: await visibleText(title, body) })));
    const { error } = await createAdminClient().rpc('cache_review_visible_text', { p_snapshots: snapshots });
    if (error) throw new Error(error.message);
  }
  const { data, error } = await client.rpc('owner_review_coverage', args);
  if (error || typeof data?.gap !== 'boolean' || typeof data.claimOnly !== 'boolean') {
    throw new Error(error?.message ?? 'REVIEW_READ_FAILED');
  }
  return data as ReviewCoverage;
}
