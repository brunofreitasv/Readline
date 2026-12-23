import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST } from '@/app/api/internal/worker/route';
import { createDiagnosticIds, getDiagnosticRunId, type DiagnosticEvent } from '@/features/observability/events';
import { emitEvent } from '@/features/observability/logger';
import { runNext } from '@/features/jobs/runner';
import { runPublicationOutbox } from '@/features/distribution/outbox';

vi.mock('@/features/distribution/removal-worker', () => ({
  runArticleRemovalCleanup: vi.fn(async () => ({ processed: false })),
  pruneArticleRemovalReceipts: vi.fn(async () => undefined),
}));
vi.mock('@/features/distribution/outbox', () => ({ runPublicationOutbox: vi.fn() }));
vi.mock('@/features/jobs/runner', () => ({ runNext: vi.fn() }));

const sentinel = 'fixture-private-value';
const request = () => new Request('http://localhost/api/internal/worker', {
  method: 'POST', headers: { authorization: `Bearer ${sentinel}`, 'x-run-id': sentinel },
  body: JSON.stringify({ secret: sentinel }),
});

describe('worker observability', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubEnv('WORKER_SECRET', sentinel);
    vi.spyOn(console, 'info').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

  it('correlates both worker slots with a local run ID without changing the response', async () => {
    const observed: Array<string | undefined> = [];
    vi.mocked(runNext).mockImplementation(async () => {
      await Promise.resolve();
      observed.push(getDiagnosticRunId());
      return { processed: true };
    });
    vi.mocked(runPublicationOutbox).mockImplementation(async () => {
      observed.push(getDiagnosticRunId());
      return { processed: false };
    });
    const first = await POST(request());
    const second = await POST(request());
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ processed: true });
    expect(await second.json()).toEqual({ processed: true });
    const entries = vi.mocked(console.info).mock.calls.map(([line]) => JSON.parse(line));
    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({ workflow: 'worker', stage: 'cycle', outcome: 'ok', code: 'WORKER_PROCESSED' });
    expect(entries[0].runId).toMatch(/^[a-f0-9-]{36}$/);
    expect(entries[0].runId).not.toBe(entries[1].runId);
    expect(entries[0].diagnosticId).not.toBe(entries[0].runId);
    expect(observed).toEqual([entries[0].runId, entries[0].runId, entries[1].runId, entries[1].runId]);
    expect(getDiagnosticRunId()).toBeUndefined();
  });

  it('never logs raw rejection details or request data', async () => {
    vi.mocked(runNext).mockRejectedValue(new Error(sentinel));
    vi.mocked(runPublicationOutbox).mockResolvedValue({ processed: false });
    const response = await POST(request());
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'WORKER_FAILED' });
    const [[line]] = vi.mocked(console.error).mock.calls;
    expect(line).not.toContain(sentinel);
    expect(JSON.parse(line)).toMatchObject({ outcome: 'failed', code: 'REVIEW_QUEUE_FAILED' });
  });

  it('does not log idle work or let a broken log sink change the response', async () => {
    vi.mocked(runNext).mockResolvedValue({ processed: false });
    vi.mocked(runPublicationOutbox).mockResolvedValue({ processed: false });
    expect(await (await POST(request())).json()).toEqual({ processed: false });
    expect(console.info).not.toHaveBeenCalled();
    vi.mocked(console.info).mockImplementation(() => { throw new Error(sentinel); });
    vi.mocked(runNext).mockResolvedValue({ processed: true });
    expect(await (await POST(request())).json()).toEqual({ processed: true });
    expect(vi.mocked(console.warn).mock.calls[0][0]).not.toContain(sentinel);
  });

  it('drops unrecognized keys and malformed optional values at runtime', () => {
    emitEvent({
      ...createDiagnosticIds(), workflow: 'worker', stage: 'cycle', outcome: 'ok', code: 'WORKER_PROCESSED',
      durationMs: Number.NaN, attempt: -1, nextRetryAt: sentinel, httpStatus: 900,
      jobId: sentinel, revisionId: sentinel, payload: { secret: sentinel },
    } as DiagnosticEvent);
    const [[line]] = vi.mocked(console.info).mock.calls;
    const parsed = JSON.parse(line);
    for (const key of ['durationMs', 'attempt', 'nextRetryAt', 'httpStatus', 'jobId', 'revisionId', 'payload']) {
      expect(parsed).not.toHaveProperty(key);
    }
    expect(line).not.toContain(sentinel);
  });

  it('logs only an allowlisted review validation reason for the matching diagnostic', () => {
    const event = { ...createDiagnosticIds(), workflow: 'review', stage: 'review.gemini',
      outcome: 'failed', code: 'AI_REVIEW_OUTPUT_INVALID' } as const;
    emitEvent({ ...event, reviewValidation: 'invalid_shape' });
    emitEvent({ ...event, reviewValidation: sentinel } as unknown as DiagnosticEvent);
    emitEvent({ ...event, stage: 'review.persist', reviewValidation: 'invalid_shape' });
    const logged = vi.mocked(console.error).mock.calls.map(([line]) => JSON.parse(line));
    expect(logged[0]).toMatchObject({ diagnosticId: event.diagnosticId, reviewValidation: 'invalid_shape' });
    expect(logged[1]).not.toHaveProperty('reviewValidation');
    expect(logged[2]).not.toHaveProperty('reviewValidation');
  });

  it('rejects workflow objects even when key coercion would accept them', () => {
    const workflow = { toString: () => 'worker', secret: sentinel };
    emitEvent({
      ...createDiagnosticIds(), workflow, stage: 'cycle', outcome: 'ok', code: 'WORKER_PROCESSED',
    } as unknown as DiagnosticEvent);
    expect(console.info).not.toHaveBeenCalled();
    expect(JSON.parse(vi.mocked(console.warn).mock.calls[0][0])).toEqual({
      level: 'warn', code: 'TELEMETRY_INVALID',
    });
  });

  it('rejects unknown required enum values without copying them into fallback logs', () => {
    emitEvent({
      ...createDiagnosticIds(), workflow: 'worker', stage: 'cycle', outcome: 'ok', code: sentinel,
    } as unknown as DiagnosticEvent);
    expect(console.info).not.toHaveBeenCalled();
    expect(vi.mocked(console.warn).mock.calls[0][0]).not.toContain(sentinel);
    expect(JSON.parse(vi.mocked(console.warn).mock.calls[0][0])).toMatchObject({ code: 'TELEMETRY_INVALID' });
  });
});
