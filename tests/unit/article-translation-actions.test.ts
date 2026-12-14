import { beforeEach, describe, expect, it, vi } from 'vitest';
import { requestTranslationAction } from '@/features/translations/actions';
import { decideFindingAction } from '@/features/ai/review-actions';

const mocks = vi.hoisted(() => ({
  requireOwner: vi.fn(), from: vi.fn(), enqueue: vi.fn(), rpc: vi.fn(),
  getArticleSourceLocale: vi.fn(), getCurrentRevision: vi.fn(), revisionHash: vi.fn(),
}));

vi.mock('@/features/auth/owner', () => ({ requireOwner: mocks.requireOwner }));
vi.mock('@/features/articles/repository', () => ({
  getArticleSourceLocale: mocks.getArticleSourceLocale,
  getCurrentRevision: mocks.getCurrentRevision,
  revisionHash: mocks.revisionHash,
}));
vi.mock('@/features/jobs/queue', () => ({ enqueue: mocks.enqueue }));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({ from: mocks.from, rpc: mocks.rpc, auth: { getUser: async () => ({ data: { user: owner } }) } }) }));
vi.mock('@/features/publishing/service', () => ({ getPublicationPreview: vi.fn() }));
vi.mock('@/features/ai/budget', () => ({ readAiConfig: vi.fn() }));

const owner = { id: 'owner' };

beforeEach(() => {
  vi.resetAllMocks();
  mocks.requireOwner.mockResolvedValue(owner);
});

describe('article action concurrency', () => {
  it.each(['observed-target', null])('enqueues the displayed target (%s) without reading the latest one', async (observed) => {
    mocks.getCurrentRevision.mockResolvedValue({ id: 'newer-head' });
    mocks.rpc.mockResolvedValue({ data: { status: 'queued', job: null, target: null, reviewed: false } });

    await expect(requestTranslationAction('source', observed)).resolves.toMatchObject({ ok: true, status: 'queued' });
    expect(mocks.rpc).toHaveBeenCalledWith('prepare_article_translation', {
      p_source_revision_id: 'source', p_expected_target_id: observed, p_replace_manual_target: false,
    });
    expect(mocks.from).not.toHaveBeenCalled();
    expect(mocks.getCurrentRevision).not.toHaveBeenCalled();
  });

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
    mocks.getCurrentRevision.mockResolvedValue({ id: 'original', body: 'before' });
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
