import { beforeEach, describe, expect, it, vi } from 'vitest';
import { decideFindingAction } from '@/features/ai/review-actions';
import { saveRevisionAction } from '@/features/articles/actions';

const m = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn() }));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => m }));
vi.mock('@/features/auth/owner', () => ({ requireOwner: async () => ({ id: 'owner' }) }));

const original = { id: 'original', article_id: 'article', locale: 'en', slug: 'original-url', tags: ['shared'],
  title: 'Guide', body: 'Count 42.', hash: 'a'.repeat(64), source_revision_id: null, created_at: '' };
const alternate = { ...original, id: 'alternate', locale: 'pt', source_revision_id: original.id };
const input = { articleId: 'article', locale: 'en' as const, slug: 'New URL!', tags: ['shared'],
  title: 'Guide', body: original.body, sourceRevisionId: null };

function setup(findingLocale: 'pt' | 'en' = 'en') {
  m.from.mockImplementation((table: string) => {
    const query = {
      select: () => query, eq: () => query, is: () => query,
      maybeSingle: async () => ({ error: null, data: {
        articles: { source_locale: 'en' },
        article_heads: { revision: findingLocale === 'en' ? original : alternate },
        review_findings: { revision_id: findingLocale === 'en' ? original.id : alternate.id, quote: '42', suggestion: '43',
          article_revisions: { article_id: 'article', locale: findingLocale } },
      }[table] }),
      single: async () => ({ data: original, error: null }),
    };
    return query;
  });
  m.rpc.mockResolvedValue({ data: 'saved', error: null });
}

describe('original article edits', () => {
  beforeEach(() => vi.resetAllMocks());

  it('rejects linked or unlinked target writes at the authoring action', async () => {
    setup();
    await expect(saveRevisionAction({ ...input, locale: 'pt', sourceRevisionId: original.id }, null)).rejects.toThrow('ORIGINAL_ONLY');
    await expect(saveRevisionAction({ ...input, locale: 'pt' }, null)).rejects.toThrow('ORIGINAL_ONLY');
    expect(m.rpc).not.toHaveBeenCalled();
  });

  it('preserves an explicit source URL edit and the expected head', async () => {
    setup();
    await saveRevisionAction(input, original.id);
    expect(m.rpc).toHaveBeenCalledOnce();
    expect(m.rpc).toHaveBeenCalledWith('save_article_revision_v2', expect.objectContaining({
      p_slug: 'new-url', p_locale: 'en', p_source_revision_id: null, p_expected_head_id: original.id,
    }));
  });

  it('keeps an archived target read-only even when a review suggests a change', async () => {
    setup('pt');
    expect(await decideFindingAction('finding', 'accepted')).toEqual({ ok: false, code: 'ORIGINAL_ONLY' });
    expect(m.rpc).not.toHaveBeenCalled();
  });

  it('still allows a source finding to correct a number', async () => {
    setup();
    expect(await decideFindingAction('finding', 'accepted')).toMatchObject({ ok: true, revision: { body: 'Count 43.' } });
    expect(m.rpc).toHaveBeenCalledWith('decide_review_finding', expect.objectContaining({ p_new_body: 'Count 43.' }));
  });
});
