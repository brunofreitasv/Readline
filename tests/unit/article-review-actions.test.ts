import { beforeEach, describe, expect, it, vi } from 'vitest';
import { decideFindingAction } from '@/features/ai/review-actions';

const mocks = vi.hoisted(() => ({
  requireOwner: vi.fn(), from: vi.fn(), rpc: vi.fn(),
  getArticleSourceLocale: vi.fn(), getCurrentRevision: vi.fn(), revisionHash: vi.fn(),
}));

vi.mock('@/features/auth/owner', () => ({ requireOwner: mocks.requireOwner }));
vi.mock('@/features/articles/repository', () => ({
  getArticleSourceLocale: mocks.getArticleSourceLocale,
  getCurrentRevision: mocks.getCurrentRevision,
  revisionHash: mocks.revisionHash,
}));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({ from: mocks.from, rpc: mocks.rpc, auth: { getUser: async () => ({ data: { user: owner } }) } }) }));

const owner = { id: 'owner' };

beforeEach(() => {
  vi.resetAllMocks();
  mocks.requireOwner.mockResolvedValue(owner);
});

describe('review action concurrency', () => {
  it('joins the finding to its reviewed revision, not its accepted revision', async () => {
    const relationship = 'revision_id,quote,suggestion,article_revisions!review_findings_revision_id_fkey(article_id,locale)';
    const select = vi.fn((query: string) => ({
      eq: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue(query === relationship ? { data: {
        revision_id: 'original', quote: 'before', suggestion: 'after',
        article_revisions: { article_id: 'article', locale: 'pt' },
      } } : { data: null, error: { code: 'PGRST201' } }),
    }));
    mocks.from.mockReturnValue({ select });
    mocks.getCurrentRevision.mockResolvedValue({ id: 'original', articleId: 'article', locale: 'pt', sourceRevisionId: null, body: 'before' });
    mocks.getArticleSourceLocale.mockResolvedValue('pt');
    mocks.revisionHash.mockReturnValue('hash');
    mocks.rpc.mockResolvedValue({ data: null, error: null });

    const result = await decideFindingAction('finding', 'accepted');
    expect(select).toHaveBeenCalledWith(relationship);
    expect(result.ok).toBe(true);
    expect(mocks.rpc).toHaveBeenCalledWith('decide_review_finding', {
      p_finding_id: 'finding', p_decision: 'accepted', p_new_body: 'after', p_new_hash: 'hash',
    });
  });
});
