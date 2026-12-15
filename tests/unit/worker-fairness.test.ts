import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST } from '@/app/api/internal/worker/route';

vi.mock('@/features/distribution/outbox', () => ({ runPublicationOutbox: vi.fn() }));
vi.mock('@/features/jobs/runner', () => ({ runNext: vi.fn() }));

import { runPublicationOutbox } from '@/features/distribution/outbox';
import { runNext } from '@/features/jobs/runner';

const secret = 'fixture-worker-secret-for-fairness';
const request = () => new Request('http://localhost/api/internal/worker', {
  method: 'POST', headers: { authorization: `Bearer ${secret}` },
});

describe('worker queue fairness', () => {
  beforeEach(() => { vi.resetAllMocks(); vi.stubEnv('WORKER_SECRET', secret); });
  afterEach(() => vi.unstubAllEnvs());

  it.each([
    { blocked: 'review', slow: runNext, other: runPublicationOutbox },
    { blocked: 'outbox', slow: runPublicationOutbox, other: runNext },
  ])('runs the other queue even while $blocked is slow and eventually fails', async ({ slow, other }) => {
    let reject!: (error: Error) => void;
    const blocked = new Promise<{ processed: boolean }>((_, fail) => { reject = fail; });
    vi.mocked(slow).mockReturnValueOnce(blocked);
    vi.mocked(other).mockResolvedValueOnce({ processed: true });

    const response = POST(request());
    try {
      await Promise.resolve();
      expect(other).toHaveBeenCalledOnce();
    } finally {
      reject(new Error('synthetic queue failure'));
      await response.catch(() => undefined);
    }
    expect((await response).status).toBe(500);
  });
});
