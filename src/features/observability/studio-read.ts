import 'server-only';
import { z } from 'zod';
import { createClient } from '@/lib/supabase/server';
import { diagnosticPageSize, normalizeDiagnosticPage } from './studio-copy';

const date = z.iso.datetime({ offset: true });
const id = z.uuid();
const count = z.number().int().nonnegative();
const diagnosticsInput = z.object({
  articleId: id,
  scope: z.enum(['review', 'publication', 'distribution']),
  eventId: id.optional(),
  channelId: z.string().regex(/^[A-Za-z0-9_.:-]{1,160}$/).optional(),
  before: z.object({ at: date, id }).optional(),
}).refine(value => value.scope === 'distribution' ? !value.channelId || !!value.eventId : !value.eventId && !value.channelId);
export type DiagnosticsInput = z.input<typeof diagnosticsInput>;

const diagnosticRow = z.object({
  diagnosticId: id, runId: id, createdAt: date,
  revisionId: id, eventId: id.nullable().default(null), channelId: z.string().nullable().default(null),
  stage: z.string().regex(/^[a-z][a-z._]{0,63}$/),
  outcome: z.enum(['ok', 'failed', 'retry', 'blocked']),
  code: z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/),
  attempt: count.nullable().default(null), nextRetryAt: date.nullable().default(null),
});
export type StudioDiagnostic = z.output<typeof diagnosticRow> & { publicationVersion?: number; channelName?: string };

const distributionContext = z.object({
  articleId: id,
  events: z.array(z.object({
    eventId: id, publicationVersion: count, destinations: z.array(z.object({
      channelId: z.string(), channelName: z.string(),
    })),
  })),
});

export async function readStudioDiagnostics(input: DiagnosticsInput) {
  const parsed = diagnosticsInput.safeParse(input);
  if (!parsed.success) return { ok: false as const };
  try {
    const { articleId, scope, eventId, channelId, before } = parsed.data;
    const client = await createClient();
    const { data, error } = await client.rpc('owner_operational_diagnostics', {
      p_article_id: articleId, p_workflow: scope, p_event_id: eventId,
      p_channel_id: channelId, p_before_at: before?.at, p_before_id: before?.id,
      p_limit: diagnosticPageSize + 1,
    });
    const rows = z.array(diagnosticRow).max(diagnosticPageSize + 1).safeParse(data);
    if (error || !rows.success) return { ok: false as const };
    const page = normalizeDiagnosticPage<StudioDiagnostic>(rows.data);
    if (scope === 'distribution' && page.rows.some(row => row.eventId)) {
      // Context is best-effort; do not hide valid diagnostics if this lookup fails.
      try {
        const context = await client.rpc('owner_article_distribution', { p_article_id: articleId });
        const parsed = distributionContext.safeParse(context.data);
        if (!context.error && parsed.success && parsed.data.articleId === articleId) {
          const byEvent = new Map(parsed.data.events.map(item => [item.eventId, item]));
          page.rows = page.rows.map(row => {
            const event = row.eventId && byEvent.get(row.eventId);
            if (!event) return row;
            const channel = event.destinations.find(item => item.channelId === row.channelId);
            return { ...row, publicationVersion: event.publicationVersion, channelName: channel?.channelName };
          });
        }
      } catch { /* optional display context */ }
    }
    return { ok: true as const, ...page };
  } catch {
    return { ok: false as const };
  }
}

export const operationalWindows = ['24h', '7d', '30d'] as const;
export type OperationalWindow = typeof operationalWindows[number];
const metrics = z.object({
  stages: z.array(z.object({
    stage: z.string(), failures: count, retries: count, blocked: count, uncertain: count, failureRate: z.number().min(0).max(1).nullable(),
    samples: count, p50Ms: z.number().nonnegative().nullable(), p95Ms: z.number().nonnegative().nullable(),
  })),
  queues: z.array(z.object({
    queue: z.enum(['editorial', 'preview', 'delivery', 'reconciliation']),
    backlog: count, oldestSeconds: count.nullable(),
  })),
  delivery: z.object({ preview: count, draft: count, scheduled: count, published: count }),
  usage: z.object({
    costMicrousd: count.nullable(), measured: count,
    inputTokens: count.nullable(), outputTokens: count.nullable(), searches: count.nullable(),
  }),
});
export type OperationalMetrics = z.output<typeof metrics>;

export async function readOperationalMetrics(window: OperationalWindow): Promise<OperationalMetrics | null> {
  try {
    const client = await createClient();
    const { data, error } = await client.rpc('owner_operational_metrics', { p_window: window });
    const parsed = metrics.safeParse(data);
    return !error && parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}
