import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { saveRevision } from '@/features/articles/repository';
import type { Owner } from '@/features/auth/owner';
import { integrationClient, removeArticleFixture, requiredIntegrationEnv } from './fixtures';

vi.mock('@/lib/supabase/server', () => ({ createClient: async () => client }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => admin }));

let client: SupabaseClient;
let admin: SupabaseClient;
let owner: Owner;
let articleId: string;
let revisionId: string;
const articleFixtures: string[] = [];

async function preparePublication(id: string, hash: string, findings: string[] = [], review: { id: string; status: string } | null = null, acknowledgedGap = false) {
  const article = await client.from('article_revisions').select('article_id').eq('id', id).single();
  if (article.error) throw new Error(article.error.message);
  const preview = await client.rpc('owner_publication_lifecycle', { p_article_id: article.data.article_id });
  if (preview.error) throw new Error(preview.error.message);
  const requirements = await client.rpc('owner_publication_requirements', { p_revision_id: id });
  if (requirements.error) throw new Error(requirements.error.message);
  const effects = await admin.rpc('owner_publication_effects', { p_owner_id: owner.id, p_article_id: article.data.article_id, p_runtime_mode: null });
  if (effects.error) throw new Error(effects.error.message);
  const attestation = await admin.rpc('attest_publication_effects', {
    p_owner_id: owner.id, p_revision_id: id, p_expected_effects_token: effects.data.token, p_runtime_mode: null,
  });
  if (attestation.error) throw new Error(attestation.error.message);
  const confirmation = {
    p_expected_effects_token: effects.data.token, p_effects_attestation: attestation.data,
    p_acknowledged_gap: acknowledgedGap, p_expected_requirements_token: requirements.data.token,
    p_expected_lifecycle_token: preview.data.lifecycleToken,
    p_revision_id: id, p_expected_hash: hash, p_acknowledged_finding_ids: findings,
    p_expected_review_job_id: review?.id ?? null, p_expected_review_status: review?.status ?? null,
  };
  return async () => {
    const { data, error } = await client.rpc('approve_and_publish_review_v5', confirmation);
    if (error) throw new Error(error.message);
    return data as string;
  };
}

async function publish(...inputs: Parameters<typeof preparePublication>) {
  const confirm = await preparePublication(...inputs);
  return confirm();
}

describe('explicit blog publication (local Supabase)', () => {
  beforeAll(async () => {
    client = integrationClient('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'TEST_OWNER_ACCESS_TOKEN');
    admin = integrationClient('SUPABASE_SERVICE_ROLE_KEY');
    owner = { id: requiredIntegrationEnv('TEST_OWNER_USER_ID') };
    const revision = await saveRevision(owner, {
      articleId: '', locale: 'pt', title: 'Publicável', slug: `publicavel-${crypto.randomUUID()}`,
      body: 'Snapshot original', tags: ['teste'], sourceRevisionId: null,
    }, null);
    articleId = revision.articleId;
    revisionId = revision.id;
    articleFixtures.push(articleId);
  });

  afterAll(async () => {
    await Promise.all(articleFixtures.map((id) => removeArticleFixture(admin, id)));
  });

  it('rejects_stale_hash', async () => {
    await expect(publish(revisionId, '0'.repeat(64))).rejects.toThrow('STALE');
  });

  it('publishes_once_and_keeps_the_snapshot_immutable', async () => {
    const { data: revision, error } = await client.from('article_revisions').select('hash').eq('id', revisionId).single();
    expect(error).toBeNull();
    if (!revision) throw new Error('Expected the saved revision');
    const confirm = await preparePublication(revisionId, revision.hash);
    const [first, duplicate] = await Promise.all([confirm(), confirm()]);
    expect(first).toBe(duplicate);
    expect((await client.from('publications').select('id').eq('revision_id', revisionId)).data).toHaveLength(1);
    const later = await saveRevision(owner, {
      articleId, locale: 'pt', title: 'Rascunho posterior', slug: 'rascunho-posterior',
      body: 'Novo rascunho', tags: [], sourceRevisionId: null,
    }, revisionId);
    expect(later.id).not.toBe(revisionId);
    const { data: snapshot } = await client.from('publications').select('title,body').eq('revision_id', revisionId).single();
    expect(snapshot).toMatchObject({ title: 'Publicável', body: 'Snapshot original' });
  });

  it('requires_acknowledged_findings', async () => {
    const findingRevision = await saveRevision(owner, {
      articleId: '', locale: 'pt', title: 'Com apontamento', slug: `com-apontamento-${crypto.randomUUID()}`,
      body: 'Texto sujeito a revisão', tags: [], sourceRevisionId: null,
    }, null);
    articleFixtures.push(findingRevision.articleId);
    const { data: job, error: jobError } = await client.rpc('enqueue_job', {
      p_kind: 'review', p_revision_id: findingRevision.id,
    });
    if (jobError || !job) throw jobError ?? new Error('Missing review job');
    const { error: cancelError } = await client.rpc('cancel_job', { p_job_id: job.id });
    if (cancelError) throw cancelError;
    const review = { id: job.id, status: 'cancelled' };
    const finding = crypto.randomUUID();
    const { error: insertError } = await admin.from('review_findings').insert({
      id: finding, revision_id: findingRevision.id, job_id: job.id, status: 'inconclusive',
      phase: 'factual', outcome: 'insufficient', quote: findingRevision.body,
    });
    if (insertError) throw insertError;
    await expect(publish(findingRevision.id, findingRevision.hash)).rejects.toThrow('REVIEW_STALE');
    await expect(publish(findingRevision.id, findingRevision.hash, [], review)).rejects.toThrow('FINDINGS_UNACKNOWLEDGED');
    await expect(publish(findingRevision.id, findingRevision.hash, [finding], review)).rejects.toThrow('FINDINGS_UNACKNOWLEDGED');
    const result = await publish(findingRevision.id, findingRevision.hash, [finding], review, true);
    expect(result).toBeTruthy();
  });
});
