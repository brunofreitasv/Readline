import { expect, it, vi } from 'vitest';
import { readStudioDiagnostics } from '@/features/observability/studio-read';

const rpc = vi.hoisted(() => vi.fn());
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({ rpc }) }));

const articleId = '00000000-0000-4000-8000-000000000001';
const revisionId = '00000000-0000-4000-8000-000000000002';
const diagnosticId = '00000000-0000-4000-8000-000000000003';
const runId = '00000000-0000-4000-8000-000000000004';
const createdAt = '2026-12-18T11:22:33.123456+00:00';

it('reads stripped SQL rows and preserves the exact timestamp in the pagination cursor', async () => {
  rpc.mockResolvedValueOnce({ data: [{
    diagnosticId, runId, revisionId, createdAt, stage: 'review.gemini',
    outcome: 'failed', code: 'PROVIDER_UNAVAILABLE', providerBody: 'SHOULD_NOT_REACH_STUDIO',
  }], error: null });
  const result = await readStudioDiagnostics({ articleId, scope: 'review', before: { at: createdAt, id: diagnosticId } });
  expect(rpc.mock.lastCall).toEqual(['owner_operational_diagnostics', {
    p_article_id: articleId, p_workflow: 'review', p_before_at: createdAt, p_before_id: diagnosticId, p_limit: 21,
  }]);
  expect(result).toEqual({
    ok: true, hasMore: false, rows: [{
      diagnosticId, runId, revisionId, createdAt, stage: 'review.gemini',
      outcome: 'failed', code: 'PROVIDER_UNAVAILABLE', eventId: null, channelId: null, attempt: null, nextRetryAt: null,
    }],
  });
});

it('never exposes a raw RPC failure and validates the client-supplied scope', async () => {
  rpc.mockResolvedValueOnce({ data: null, error: new Error('SHOULD_NOT_REACH_STUDIO') });
  await expect(readStudioDiagnostics({ articleId, scope: 'review' })).resolves.toEqual({ ok: false });
  rpc.mockClear();
  await expect(readStudioDiagnostics({ articleId, scope: 'review', eventId: diagnosticId })).resolves.toEqual({ ok: false });
  expect(rpc).not.toHaveBeenCalled();
});

it('reads only publication events for the Blog section of publishing diagnostics', async () => {
  rpc.mockResolvedValueOnce({ data: [], error: null });
  await readStudioDiagnostics({ articleId, scope: 'publication' });
  expect(rpc.mock.lastCall?.[1]).toMatchObject({ p_workflow: 'publication' });
});

it('passes the selected publication event through to the diagnostics query', async () => {
  const eventId = '00000000-0000-4000-8000-000000000008';
  rpc.mockResolvedValueOnce({ data: [], error: null });
  await readStudioDiagnostics({ articleId, scope: 'distribution', eventId });
  expect(rpc.mock.lastCall?.[1]).toMatchObject({ p_event_id: eventId, p_workflow: 'distribution' });
});

it('attaches channel display names and publication numbers only for the matching publication and channel', async () => {
  const eventId = '00000000-0000-4000-8000-000000000005';
  const previousEventId = '00000000-0000-4000-8000-000000000006';
  const key = { diagnosticId, runId, revisionId, createdAt, stage: 'distribution.buffer',
    outcome: 'ok', code: 'BUFFER_DRAFT_ACCEPTED', channelId: 'channel' };
  rpc.mockResolvedValueOnce({ data: [{ ...key, eventId }, { ...key, eventId: previousEventId }], error: null });
  rpc.mockResolvedValueOnce({ data: { articleId, events: [
    { eventId, publicationVersion: 3, destinations: [{ channelId: 'channel', channelName: 'X principal', previewText: 'private-preview' }] },
    { eventId: previousEventId, publicationVersion: 2, destinations: [{ channelId: 'channel', channelName: 'X anterior' }] },
  ] }, error: null });
  const result = await readStudioDiagnostics({ articleId, scope: 'distribution' });
  expect(result.ok).toBe(true);
  if (!result.ok) return;
  expect(result.rows[0]).toMatchObject({ publicationVersion: 3, channelName: 'X principal' });
  expect(result.rows[1]).toMatchObject({ publicationVersion: 2, channelName: 'X anterior' });
  expect(JSON.stringify(result)).not.toContain('private-preview');
});
