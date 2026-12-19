import { beforeEach, describe, expect, it, vi } from 'vitest';
import { applyReviewSuggestionsAction } from '@/features/ai/review-actions';
import { saveWorkingArticleAction } from '@/features/articles/actions';

const m = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn() }));
vi.mock('@/lib/security/same-origin', () => ({ isSameOriginRequest: async () => true }));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => m }));
vi.mock('@/features/auth/owner', () => ({ requireOwner: async () => ({ id: 'owner' }) }));

const findingId = '5364423b-068e-4caf-9109-73ec33aec1b1';
const original = { id: '5364423b-068e-4caf-9109-73ec33aec1bf', article_id: 'article', locale: 'en', slug: 'original-url', tags: ['shared'],
  title: 'Guide', body: 'Count 42.', hash: 'a'.repeat(64), source_revision_id: null, created_at: '' };
const alternate = { ...original, id: '5364423b-068e-4caf-9109-73ec33aec1b2', locale: 'pt', source_revision_id: original.id };
const input = { articleId: '5364423b-068e-4caf-9109-73ec33aec1b3', locale: 'en' as const, slug: 'New URL!', tags: ['shared'],
  title: 'Guide', body: original.body, sourceRevisionId: null };

function setup(findingLocale: 'pt' | 'en' = 'en') {
  m.from.mockImplementation((table: string) => {
    const query = {
      select: () => query, eq: () => query, is: () => query,
      in: async () => ({ data: [{ id: findingId, quote: '42', suggestion: '43', phase: 'editorial', decision: null }] }),
      maybeSingle: async () => ({ error: null, data: {
        articles: { source_locale: 'en' },
        article_revisions: findingLocale === 'en' ? original : alternate,
      }[table] }),
      single: async () => ({ data: { ...original, body: 'Count 43.' }, error: null }),
    };
    return query;
  });
  m.rpc.mockResolvedValue({ data: 'saved', error: null });
}

describe('original article edits', () => {
  beforeEach(() => vi.resetAllMocks());

  it('rejects linked translations before calling the draft RPC', async () => {
    setup();
    expect(await saveWorkingArticleAction({ ...input, locale: 'pt', sourceRevisionId: original.id }, null, null, true)).toEqual({ ok: false, code: 'FAILED' });
    expect(m.rpc).not.toHaveBeenCalled();
  });

  it('preserves an explicit source URL edit and the expected head', async () => {
    setup();
    m.rpc.mockResolvedValue({ data: { revisionId: original.id, token: null, savedAt: null }, error: null });
    expect(await saveWorkingArticleAction(input, original.id, null, true)).toMatchObject({ ok: true, savedAt: null });
    expect(m.rpc).toHaveBeenCalledOnce();
    expect(m.rpc).toHaveBeenCalledWith('save_working_article', expect.objectContaining({
      p_slug: 'new-url', p_locale: 'en', p_expected_head_id: original.id, p_checkpoint: true,
    }));
  });

  it('does not normalize a partially typed slug until a checkpoint', async () => {
    setup();
    const savedAt = '2026-12-19T21:44:00.000Z';
    m.rpc.mockResolvedValue({ data: { revisionId: null, token: original.id, savedAt }, error: null });
    expect(await saveWorkingArticleAction(input, original.id, null, false)).toMatchObject({ ok: true, savedAt, token: original.id });
    expect(m.rpc).toHaveBeenCalledWith('save_working_article', expect.objectContaining({
      p_slug: input.slug, p_expected_head_id: original.id, p_checkpoint: false,
    }));
  });

  it('returns the persisted save time when reopening a working draft', async () => {
    const savedAt = '2026-12-19T21:44:00.000Z';
    m.from.mockImplementation(() => {
      const query = { select: vi.fn(() => query), eq: vi.fn(() => query), maybeSingle: async () => ({ data: { token: original.id,
        base_revision_id: original.id, title: 'Guide', slug: 'guide', body: original.body, tags: [], saved_at: savedAt }, error: null }) };
      return query;
    });
    const { getWorkingArticle } = await import('@/features/articles/repository');
    expect(await getWorkingArticle(input.articleId)).toMatchObject({ saved_at: savedAt });
    expect(m.from).toHaveBeenCalledWith('article_working_drafts');
  });

  it('keeps an archived target read-only even when a review suggests a change', async () => {
    setup('pt');
    expect(await applyReviewSuggestionsAction({ revisionId: alternate.id, expectedHash: alternate.hash, findingIds: [findingId] })).toEqual({ ok: false, code: 'ORIGINAL_ONLY' });
    expect(m.rpc).not.toHaveBeenCalled();
  });

  it('still allows a source finding to correct a number', async () => {
    setup();
    expect(await applyReviewSuggestionsAction({ revisionId: original.id, expectedHash: original.hash, findingIds: [findingId] })).toMatchObject({ ok: true, revision: { body: 'Count 43.' } });
    expect(m.rpc).toHaveBeenCalledWith('apply_editorial_suggestions', expect.objectContaining({ p_new_body: 'Count 43.' }));
  });
});
