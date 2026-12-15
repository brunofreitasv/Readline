import { expect, it, vi } from 'vitest';
import { getPublicationPreview } from '@/features/publishing/service';

const fixture = vi.hoisted(() => ({ from: vi.fn() }));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({ from: fixture.from }) }));

it('keeps a live historical translation in the withdrawal state, never as the editable original', async () => {
  const rows: Record<string, Array<Record<string, unknown>>> = {
    article_revisions: [{ id: 'draft', article_id: 'article', locale: 'en', source_revision_id: null,
      title: 'Fresh original', body: 'Private draft', tags: [], slug: 'new-name', hash: 'a'.repeat(64) }],
    articles: [{ id: 'article', owner_id: 'owner', source_locale: 'en', deleted_at: null }],
    article_heads: [{ article_id: 'article', locale: 'en', revision_id: 'draft' }],
    review_findings: [],
    publications: [
      { article_id: 'article', locale: 'en', source_revision_id: 'pt-source', revision_id: 'old-en-translation', withdrawn_at: null, slug: 'historic-edition' },
      { article_id: 'article', locale: 'pt', source_revision_id: null, revision_id: 'pt-source', withdrawn_at: null, slug: 'true-old-original' },
    ],
  };
  fixture.from.mockImplementation((table: string) => {
    let items = rows[table];
    const query = {
      select: () => query,
      eq: (column: string, value: string) => { items = items.filter((row) => row[column] === value); return query; },
      is: (column: string, value: null) => { items = items.filter((row) => row[column] === value); return query; },
      single: async () => ({ data: items[0], error: null }),
      maybeSingle: async () => ({ data: items[0] ?? null, error: null }),
      then: (resolve: (result: { data: unknown; error: null }) => unknown) => resolve({ data: items, error: null }),
    };
    return query;
  });
  const preview = await getPublicationPreview({ id: 'owner' }, 'draft');
  expect(preview).toMatchObject({ id: 'draft', locale: 'en', body: 'Private draft',
    publishedRevisionId: null, publishedSlug: null, hasHistoricalPublication: true, publicationSourceConflict: true });
});
