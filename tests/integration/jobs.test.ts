import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { integrationClient, removeArticleFixture, requireIdleIntegrationQueue } from './fixtures';

describe('job concurrency (local Supabase)', () => {
  let admin: ReturnType<typeof integrationClient>;
  let owner: ReturnType<typeof integrationClient>;
  let articleId: string | undefined;
  let jobId = '';

  beforeEach(async () => {
    admin = integrationClient('SUPABASE_SERVICE_ROLE_KEY');
    owner = integrationClient('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'TEST_OWNER_ACCESS_TOKEN');
    await requireIdleIntegrationQueue(admin);
    const revision = await owner.rpc('save_article_revision_v2', {
      p_article_id: null, p_locale: 'pt', p_title: 'Revisão', p_slug: `job-${crypto.randomUUID()}`,
      p_body: 'Texto', p_tags: [], p_hash: '0'.repeat(64),
      p_source_revision_id: null, p_expected_head_id: null,
    });
    if (revision.error) throw revision.error;
    const row = await owner.from('article_revisions').select('article_id').eq('id', revision.data).single();
    if (row.error) throw row.error;
    articleId = row.data.article_id;
    const job = await owner.rpc('enqueue_job', { p_kind: 'review', p_revision_id: revision.data });
    if (job.error) throw job.error;
    jobId = job.data.id;
  });

  afterEach(async () => {
    if (jobId) {
      const { error } = await admin.from('ai_usage_reservations').delete().eq('job_id', jobId);
      if (error) throw error;
      jobId = '';
    }
    if (articleId) await removeArticleFixture(admin, articleId);
    articleId = undefined;
  });

  async function lease() {
    const job = await admin.rpc('claim_job');
    if (job.error) throw job.error;
    expect(job.data.id).toBe(jobId);
    return job.data.lease_token as string;
  }

  it('a new lease on a requeued job fences the preceding worker token', async () => {
    const previous = await lease();
    const requeued = await admin.rpc('finish_job_step', {
      p_job_id: jobId, p_lease_token: previous, p_status: 'queued', p_checkpoint: {},
    });
    expect(requeued.error).toBeNull();
    const active = await lease();
    expect(active).not.toBe(previous);
    const staleUpdate = await admin.rpc('finish_job_step', {
      p_job_id: jobId, p_lease_token: previous, p_status: 'succeeded', p_checkpoint: {},
    });
    expect(staleUpdate.error?.message).toBe('STALE_LEASE');
    const completed = await admin.rpc('finish_job_step', {
      p_job_id: jobId, p_lease_token: active, p_status: 'succeeded', p_checkpoint: {},
    });
    expect(completed.error).toBeNull();
  });

  it('budget_reservation_is_atomic', async () => {
    const token = await lease();
    const reserve = (suffix: string) => admin.rpc('reserve_ai_usage', {
      p_job_id: jobId, p_attempt_key: `${token}:${suffix}`, p_estimated_microusd: '60', p_month_limit_microusd: '100',
    });
    const results = await Promise.all([reserve('one'), reserve('two')]);
    expect(results.filter(({ error }) => !error)).toHaveLength(1);
    expect(results.find(({ error }) => error)?.error?.message).toBe('BUDGET_EXCEEDED');
  });

  it('cancel_survives_reload', async () => {
    const cancelled = await owner.rpc('cancel_job', { p_job_id: jobId });
    expect(cancelled.error).toBeNull();
    const reloaded = integrationClient('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'TEST_OWNER_ACCESS_TOKEN');
    const result = await reloaded.from('jobs').select('status').eq('id', jobId).single();
    expect(result.data).toEqual({ status: 'cancelled' });
  });
});
