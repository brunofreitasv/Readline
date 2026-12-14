import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { saveRevision } from '@/features/articles/repository';
import { confirmArticlePair } from '@/features/translations/service';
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

async function publish(id: string, hash: string, findings: string[] = []) {
  const { data, error } = await client.rpc('approve_and_publish', {
    p_revision_id: id, p_expected_hash: hash, p_acknowledged_finding_ids: findings,
  });
  if (error) throw new Error(error.message);
  return data as string;
}

async function reviewPair(revision: Awaited<ReturnType<typeof saveRevision>>) {
  const target = await saveRevision(owner, {
    ...revision, locale: 'en', title: 'Translated title', body: 'Translated body', sourceRevisionId: revision.id,
  }, null);
  await confirmArticlePair(owner, revision.id, target.id, revision.hash, target.hash);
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
    await expect(publish(revision.id, revision.hash)).rejects.toThrow('REVIEW_REQUIRED');
    await reviewPair(revision);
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
    const [first, duplicate] = await Promise.all([
      publish(revisionId, revision.hash),
      publish(revisionId, revision.hash),
    ]);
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
    await reviewPair(findingRevision);
    const finding = crypto.randomUUID();
    const { error: insertError } = await client.from('review_findings').insert({ id: finding, revision_id: findingRevision.id, status: 'inconclusive' });
    if (insertError) throw insertError;
    await expect(publish(findingRevision.id, findingRevision.hash)).rejects.toThrow('FINDINGS_UNACKNOWLEDGED');
    const result = await publish(findingRevision.id, findingRevision.hash, [finding]);
    expect(result).toBeTruthy();
  });
});
