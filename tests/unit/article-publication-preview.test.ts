import { expect, it, vi } from 'vitest';
import { getPublicationPreview } from '@/features/publishing/service';

const fixture = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn() }));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({ from: fixture.from, rpc: fixture.rpc }) }));

it('keeps a live historical translation in the withdrawal state, never as the editable original', async () => {
  const rows: Record<string, Array<Record<string, unknown>>> = {
    article_revisions: [{ id: 'draft', article_id: 'article', locale: 'en', source_revision_id: null,
      title: 'Fresh original', body: 'Private draft', tags: [], slug: 'new-name', hash: 'a'.repeat(64) }],
    articles: [{ id: 'article', owner_id: 'owner', source_locale: 'en', deleted_at: null }],
    article_heads: [{ article_id: 'article', locale: 'en', revision_id: 'draft' }],
    jobs: [
      { id: 'older', owner_id: 'owner', kind: 'review', revision_id: 'draft', review_generation: 1, status: 'succeeded' },
      { id: 'latest', owner_id: 'owner', kind: 'review', revision_id: 'draft', review_generation: 2, status: 'cancelled' },
    ],
    review_findings: [{ id: 'finding', revision_id: 'draft', job_id: 'older', status: 'inconclusive' }],
  };
  fixture.from.mockImplementation((table: string) => {
    let items = rows[table];
    const query = {
      select: () => query,
      eq: (column: string, value: string) => { items = items.filter((row) => row[column] === value); return query; },
      is: (column: string, value: null) => { items = items.filter((row) => row[column] === value); return query; },
      order: (column: string) => { items = [...items].sort((a,b) => Number(b[column]) - Number(a[column])); return query; },
      limit: (count: number) => { items = items.slice(0,count); return query; },
      single: async () => ({ data: items[0], error: null }),
      maybeSingle: async () => ({ data: items[0] ?? null, error: null }),
      then: (resolve: (result: { data: unknown; error: null }) => unknown) => resolve({ data: items, error: null }),
    };
    return query;
  });
  fixture.rpc.mockImplementation(async (name: string) => name === 'owner_review_continuity' ? {data: [], error: null} : ({ data: { lifecycleToken: 'a'.repeat(64), publishedRevisionId: null, publishedSlug: null,
    wasPublished: true, hasHistoricalPublication: true, publicationSourceConflict: true }, error: null }));
  const preview = await getPublicationPreview({ id: 'owner' }, 'draft');
  expect(preview).toMatchObject({ id: 'draft', locale: 'en', body: 'Private draft',
    review: { id: 'latest', status: 'cancelled' }, wasPublished: true, lifecycleToken: 'a'.repeat(64), findings: [], publishedRevisionId: null, publishedSlug: null, hasHistoricalPublication: true, publicationSourceConflict: true });
});
