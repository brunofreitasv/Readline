import { beforeEach, describe, expect, it, vi } from 'vitest';
import { changePublishedTranslationAction, requestPublishedTranslationAction } from '@/features/translations/actions';
import { decideFindingAction } from '@/features/ai/review-actions';

const mocks = vi.hoisted(() => ({
  requireOwner: vi.fn(), from: vi.fn(), enqueue: vi.fn(), rpc: vi.fn(), headers: vi.fn(), config: vi.fn(),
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
vi.mock('@/features/ai/budget', () => ({ readAiConfig: mocks.config }));
vi.mock('next/headers', () => ({ headers: mocks.headers }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

const validId = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const shown = {
  articleId: validId(1),
  source: { id: validId(2), revisionId: validId(3), hash: 'a'.repeat(64), publishedAt: '2026-12-15T00:00:00.123456+00:00' },
  targetRevisionId: validId(4),
  targetWithdrawnAt: null,
  replaceManual: true,
  retryJobId: null,
};

const owner = { id: 'owner' };

beforeEach(() => {
  vi.resetAllMocks();
  mocks.requireOwner.mockResolvedValue(owner);
  mocks.headers.mockResolvedValue(new Headers({ origin: 'https://readline.example.test', host: 'readline.example.test' }));
  mocks.config.mockReturnValue({ apiKey: 'synthetic' });
});

describe('article action concurrency', () => {
  it('passes the shown release and manual replacement target to the owner RPC, without rereading drafts', async () => {
    mocks.rpc.mockResolvedValue({ data: { status: 'queued' } });
    await expect(requestPublishedTranslationAction(shown)).resolves.toEqual({ ok: true });
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('request_published_translation', {
      p_article_id: shown.articleId, p_source_publication_id: shown.source.id, p_expected_source_revision_id: shown.source.revisionId,
      p_expected_source_hash: shown.source.hash, p_expected_source_published_at: shown.source.publishedAt,
      p_expected_target_revision_id: shown.targetRevisionId, p_expected_target_withdrawn_at: null, p_replace_manual: true, p_retry_job_id: null,
    });
    expect(mocks.from).not.toHaveBeenCalled();
    expect(mocks.getCurrentRevision).not.toHaveBeenCalled();
  });

  it('does not enqueue with the provider disabled', async () => {
    mocks.config.mockReturnValue(null);
    await expect(requestPublishedTranslationAction(shown)).resolves.toEqual({ ok: false, code: 'AI_DISABLED' });
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('requires a same-origin request before authorizing the optional edition', async () => {
    mocks.headers.mockResolvedValue(new Headers({ origin: 'https://unrelated.example.test', host: 'readline.example.test' }));
    await expect(requestPublishedTranslationAction(shown)).resolves.toEqual({ ok: false, code: 'UNAUTHORIZED' });
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it('withdraws only the exact public release shown to the owner', async () => {
    mocks.rpc.mockResolvedValue({ error:null });
    await expect(changePublishedTranslationAction(shown.articleId, {
      operation:'withdraw', revisionId:shown.source.revisionId, publicationId:shown.source.id, publishedAt:shown.source.publishedAt,
    })).resolves.toEqual({ ok:true });
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('change_published_translation', {
      p_article_id:shown.articleId, p_operation:'withdraw', p_expected_id:shown.source.revisionId,
      p_expected_publication_id:shown.source.id, p_expected_published_at:shown.source.publishedAt,
    });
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
