import { expect, it, vi } from 'vitest';
import { runNext } from '@/features/jobs/runner';
import type { ArticleLeasedJob, ContentLeasedJob } from '@/features/jobs/types';

const calls = vi.hoisted(() => ({ claim: vi.fn(), finish: vi.fn(), client: vi.fn() }));
vi.mock('@/features/jobs/queue', () => ({ claimJob: calls.claim, finishJobStep: calls.finish }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: calls.client }));

it('does not dispatch an old translation lease, even during an app-first rollout', async () => {
  const job: ArticleLeasedJob = {
    id: 'job', kind: 'translation', revisionId: 'revision', ownerId: 'owner', status: 'running',
    leaseToken: 'lease', errorCode: null, attempts: 1, checkpoint: {}, payload: { mode: 'published_edition' },
    createdAt: '', updatedAt: '',
  };
  calls.claim.mockResolvedValue(job);
  await expect(runNext()).resolves.toEqual({ processed: true });
  expect(calls.client).not.toHaveBeenCalled();
  expect(calls.finish).toHaveBeenCalledExactlyOnceWith(job, { status: 'failed', errorCode: 'ARTICLE_TRANSLATION_RETIRED' });
});

it('does not dispatch a legacy Settings/CV translation lease during an app-first rollout', async () => {
  vi.clearAllMocks();
  const job: ContentLeasedJob = {
    id: 'content-job', kind: 'content_translation', revisionId: null, contentRequestId: 'request',
    ownerId: 'owner', status: 'running', leaseToken: 'lease', errorCode: null, attempts: 1,
    checkpoint: {}, payload: {}, createdAt: '', updatedAt: '',
  };
  calls.claim.mockResolvedValue(job);
  await expect(runNext()).resolves.toEqual({ processed: true });
  expect(calls.client).not.toHaveBeenCalled();
  expect(calls.finish).toHaveBeenCalledExactlyOnceWith(job, { status: 'failed', errorCode: 'CONTENT_TRANSLATION_RETIRED' });
});
