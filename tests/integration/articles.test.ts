import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { getHistory, saveRevision } from '@/features/articles/repository';
import type { Owner } from '@/features/auth/owner';
import { integrationClient, removeArticleFixture, requiredIntegrationEnv } from './fixtures';

vi.mock('@/lib/supabase/server', () => ({ createClient: async () => client }));

let client: SupabaseClient;
let admin: SupabaseClient;
let owner: Owner;
let articleId: string;

describe('article revisions (local Supabase)', () => {
  beforeAll(() => {
    client = integrationClient('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'TEST_OWNER_ACCESS_TOKEN');
    admin = integrationClient('SUPABASE_SERVICE_ROLE_KEY');
    owner = { id: requiredIntegrationEnv('TEST_OWNER_USER_ID') };
  });

  afterAll(async () => {
    if (articleId) await removeArticleFixture(admin, articleId);
  });

  it('preserves_conflicting_edits', async () => {
    const initial = await saveRevision(owner, { articleId: '', locale: 'pt', title: 'Primeiro', slug: `teste-${crypto.randomUUID()}`, body: 'Base', tags: [], sourcePtRevisionId: null }, null);
    articleId = initial.articleId;
    const savedA = await saveRevision(owner, { ...initial, title: 'A' }, initial.id);
    await expect(saveRevision(owner, { ...initial, title: 'B' }, initial.id)).rejects.toMatchObject({ code: 'CONFLICT' });
    expect((await getHistory(owner, articleId, 'pt'))).toHaveLength(2);
    expect(savedA.title).toBe('A');
  });
});
