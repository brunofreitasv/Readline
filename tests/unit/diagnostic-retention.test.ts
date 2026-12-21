import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const hooks = vi.hoisted(() => ({
  after: vi.fn<(task: () => Promise<void>) => void>(),
  prune: vi.fn<() => Promise<void>>(),
}));
vi.mock('next/server', () => ({ after: hooks.after }));
vi.mock('@/features/observability/storage', () => ({ pruneDiagnostics: hooks.prune }));
vi.mock('@/features/jobs/runner', () => ({ runNext: async () => ({ processed: false }) }));
vi.mock('@/features/distribution/removal-worker', () => ({
  runArticleRemovalCleanup: vi.fn(async () => ({ processed: false })),
  pruneArticleRemovalReceipts: vi.fn(async () => undefined),
}));
vi.mock('@/features/distribution/outbox', () => ({ runPublicationOutbox: async () => ({ processed: false }) }));

const request = (secret = 'retention-test') => new Request('http://localhost/api/internal/worker', {
  method: 'POST', headers: { authorization: 'Bearer ' + secret },
});

beforeEach(() => {
  vi.resetModules();
  vi.resetAllMocks();
  vi.stubEnv('WORKER_SECRET', 'retention-test');
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-18T17:00:00Z'));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

it('schedules bounded maintenance after authentic worker ticks even with an idle queue, at most hourly per instance', async () => {
  const { POST } = await import('@/app/api/internal/worker/route');
  expect((await POST(request('wrong'))).status).toBe(401);
  expect(hooks.after).not.toHaveBeenCalled();
  const first = await POST(request());
  expect(await first.json()).toEqual({ processed: false });
  expect(hooks.after).toHaveBeenCalledOnce();
  expect(hooks.prune).not.toHaveBeenCalled();
  await hooks.after.mock.calls[0][0]();
  expect(hooks.prune).toHaveBeenCalledOnce();
  await POST(request());
  expect(hooks.after).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(3_600_000);
  await POST(request());
  expect(hooks.after).toHaveBeenCalledTimes(2);
});

it('does not fail or report business work if the maintenance callback rejects', async () => {
  const { POST } = await import('@/app/api/internal/worker/route');
  hooks.prune.mockRejectedValueOnce(new Error('private fixture'));
  const response = await POST(request());
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ processed: false });
  await expect(hooks.after.mock.calls[0][0]()).resolves.toBeUndefined();
});
