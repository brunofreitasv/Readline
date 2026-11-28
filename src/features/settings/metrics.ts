import 'server-only';
import { z } from 'zod';
import { createClient } from '@/lib/supabase/server';

const count = z.number().nonnegative().int();
const metricsSchema = z.object({
  month: z.string().regex(/^\d{4}-\d{2}$/),
  costs: z.object({
    settled: count, reserved: count, uncertain: count,
    inputTokens: count, outputTokens: count, searchRequests: count, meteredResponses: count,
  }),
  costByKind: z.array(z.object({ kind: z.string(), microusd: count })),
  editorial: z.object({ articles: count, drafts: count, publishedPt: count, publishedEn: count }),
  jobs: z.object({ queued: count, running: count, succeeded: count, failed: count, uncertain: count }),
  recent: z.array(z.object({
    id: z.string(), kind: z.string(), status: z.string(), started: z.string(),
    errorCode: z.string().nullable(), microusd: count,
  })),
});

export async function getStudioMetrics() {
  const client = await createClient();
  const { data, error } = await client.rpc('get_studio_metrics');
  if (error) throw new Error('METRICS_READ_FAILED');
  return metricsSchema.parse(data);
}
