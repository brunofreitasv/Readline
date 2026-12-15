import { beforeEach, describe, expect, it, vi } from 'vitest';
import { decideFindingAction } from '@/features/ai/review-actions';
import { loadLocaleAction, saveRevisionAction } from '@/features/articles/actions';
import { saveRevision } from '@/features/articles/repository';

const m = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn() }));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => m }));
vi.mock('@/features/auth/owner', () => ({ requireOwner: async () => ({ id: 'owner' }) }));

const original = { id: 'original', article_id: 'article', locale: 'en', slug: 'original-url', tags: ['shared'],
  title: 'Guide', body: 'Count 42.', hash: 'a'.repeat(64), source_revision_id: null, created_at: '' };
const alternate = { ...original, id: 'alternate', locale: 'pt', slug: 'draft-url', title: 'Guia', body: 'Contagem 42.',
  source_revision_id: original.id };
const input = { articleId: 'article', locale: 'pt' as const, slug: '', tags: [], title: 'Guia', body: 'Contagem 42.',
  sourceRevisionId: original.id };

function setup({ target = false, liveSlug, withdrawn = false, explicitTargetSlug = false, findingLocale = 'pt', suggestion = '43' }:
  { target?: boolean; liveSlug?: string; withdrawn?: boolean; explicitTargetSlug?: boolean; findingLocale?: 'pt' | 'en'; suggestion?: string } = {}) {
  m.from.mockImplementation((table: string) => {
    const filters: Record<string, string> = {};
    const query = {
      select: () => query, eq: (field: string, value: string) => { filters[field] = value; return query; },
      is: () => query, order: async () => ({ data: [], error: null }),
      maybeSingle: async () => ({ error: null, data: {
        articles: { source_locale: 'en' },
        article_heads: { revision: filters.locale === 'en' ? original : target ? { ...alternate, explicit_target_slug: explicitTargetSlug } : null },
        publications: liveSlug && !withdrawn ? { slug: liveSlug } : null,
        review_findings: { revision_id: findingLocale === 'pt' ? alternate.id : original.id, quote: '42', suggestion,
          article_revisions: { article_id: 'article', locale: findingLocale } },
      }[table] }),
      single: async () => ({ data: alternate, error: null }),
    };
    return query;
  });
  m.rpc.mockImplementation(async (name: string) => ({
    data: name === 'read_article_target_publication_slug' ? liveSlug ?? null : 'saved', error: null,
  }));
}

describe('manual article translation', () => {
  beforeEach(() => vi.resetAllMocks());

  it('initializes the missing locale in the normal editor from the original metadata', async () => {
    setup();
    const { draft } = await loadLocaleAction('article', 'pt');
    expect(draft).toMatchObject({ slug: original.slug, tags: original.tags, sourceRevisionId: original.id });
  });

  it('saves the first target with the original metadata instead of deriving its URL from the translated title', async () => {
    setup();
    await saveRevision({ id: 'owner' }, input, null);
    expect(m.rpc).toHaveBeenCalledWith('save_article_revision_v2', expect.objectContaining({
      p_slug: original.slug, p_tags: original.tags, p_source_revision_id: original.id, p_expected_head_id: null,
    }));
  });

  it('keeps the published URL and shared tags when a normal target save supplies different metadata', async () => {
    setup({ target: true, liveSlug: 'live-url' });
    await saveRevision({ id: 'owner' }, { ...input, slug: 'unrequested', tags: ['different'] }, alternate.id);
    expect(m.rpc).toHaveBeenCalledWith('save_article_revision_v2', expect.objectContaining({
      p_slug: 'live-url', p_tags: original.tags, p_expected_head_id: alternate.id,
    }));
  });

  it('keeps the previous published slug even when withdrawn', async () => {
    setup({ target: true, liveSlug: 'withdrawn-url', withdrawn: true });
    await saveRevision({ id: 'owner' }, input, alternate.id);
    expect(m.rpc).toHaveBeenCalledWith('save_article_revision_v2', expect.objectContaining({ p_slug: 'withdrawn-url' }));
  });

  it('allows an explicit owner override, normalizes it, and still copies original tags', async () => {
    setup({ target: true, liveSlug: 'live-url' });
    await saveRevisionAction({ ...input, slug: 'ignored', tags: ['different'] }, alternate.id, ' Nova URL! ');
    expect(m.rpc).toHaveBeenCalledWith('save_article_explicit_target_slug', expect.objectContaining({
      p_slug: 'nova-url', p_tags: original.tags, p_expected_head_id: alternate.id,
    }));
  });

  it('carries a previously explicit target slug across a normal edit without trusting the input slug', async () => {
    setup({ target: true, liveSlug: 'live-url', explicitTargetSlug: true });
    await saveRevision({ id: 'owner' }, { ...input, slug: 'unrequested' }, alternate.id);
    expect(m.rpc).toHaveBeenCalledWith('save_article_explicit_target_slug', expect.objectContaining({
      p_slug: alternate.slug, p_expected_head_id: alternate.id,
    }));
  });

  it('rejects blank explicit overrides and stale expected targets before writing', async () => {
    setup({ target: true, liveSlug: 'live-url' });
    await expect(saveRevisionAction(input, alternate.id, ' ')).rejects.toThrow('INVALID_SLUG');
    await expect(saveRevisionAction(input, 'stale', 'new-url')).rejects.toThrow('CONFLICT');
    expect(m.rpc.mock.calls.every(([name]) => name === 'read_article_target_publication_slug')).toBe(true);
  });

  it('rejects changing an original number through a target finding before the decision RPC', async () => {
    setup({ target: true });
    expect(await decideFindingAction('finding', 'accepted')).toEqual({ ok: false, code: 'TRANSLATION_INTEGRITY' });
    expect(m.rpc).not.toHaveBeenCalled();
  });

  it('still allows a source finding to correct a number', async () => {
    setup({ findingLocale: 'en' });
    expect(await decideFindingAction('finding', 'accepted')).toMatchObject({ ok: true, revision: { body: 'Count 43.' } });
    expect(m.rpc).toHaveBeenCalledWith('decide_review_finding', expect.objectContaining({ p_new_body: 'Count 43.' }));
  });
});
