import { publicationPreviewStatus } from "@/features/articles/article-preview-status";
import { expect, it, vi } from 'vitest';
import { approveAndPublish, getPublicationPreview } from '@/features/publishing/service';
import { publishGate } from '@/features/publishing/publish-gate';

const fixture = vi.hoisted(() => {
  const attestation = 'd502efa3-0ef0-4089-8bd1-6190578d2595';
  return {
    attestation,
    from: vi.fn(),
    rpc: vi.fn(),
    adminRpc: vi.fn().mockResolvedValue({ data: attestation, error: null }),
    persist: vi.fn().mockReturnValue({ abortSignal: async () => ({ data: true, error: null }) }),
  };
});
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => ({
  rpc: (name: string, args: unknown) => name === 'record_operational_diagnostic'
    ? fixture.persist(name, args) : fixture.adminRpc(name, args),
}) }));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({ from: fixture.from, rpc: fixture.rpc, auth: { getUser: async () => ({ data: { user: { id: 'owner' } } }) } }) }));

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
  const reads: Record<string, unknown> = {
    owner_review_coverage_input: [],
    owner_review_coverage: { gap: true, checkedRevisionId: null, claimOnly: false },
    owner_review_continuity: [],
    owner_publication_effects: { token: 'c'.repeat(64), channels: [] },
    owner_publication_requirements: { ids: [], gap: true, token: 'b'.repeat(64) },
    owner_publication_lifecycle: { lifecycleToken: 'a'.repeat(64), publishedRevisionId: null, publishedSlug: null,
      wasPublished: true, hasHistoricalPublication: true, publicationSourceConflict: true },
  };
  fixture.rpc.mockImplementation(async (name: string) => ({ data: reads[name], error: null }));
  fixture.adminRpc.mockResolvedValueOnce({ data: reads.owner_publication_effects, error: null });
  const preview = await getPublicationPreview({ id: 'owner' }, 'draft');
  expect(fixture.adminRpc).toHaveBeenCalledWith('owner_publication_effects', {
    p_owner_id: 'owner', p_article_id: 'article', p_runtime_mode: null,
  });
  expect(preview.effects).toEqual(reads.owner_publication_effects);
  expect(preview.renderedBody).toBe('<p>Private draft</p>');
  expect(preview.requirements).toEqual({ ids: [], gap: true, token: 'b'.repeat(64) });
  expect(preview).toMatchObject({ id: 'draft', locale: 'en', body: 'Private draft',
    review: { id: 'latest', status: 'cancelled' }, wasPublished: true, lifecycleToken: 'a'.repeat(64), findings: [], publishedRevisionId: null, publishedSlug: null, hasHistoricalPublication: true, publicationSourceConflict: true });
});

it('logs a release only after the atomic publication RPC acknowledges it', async () => {
  const info = vi.spyOn(console, 'info').mockImplementation(() => {});
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    const release = () => approveAndPublish({ id: 'owner' }, 'draft', 'a'.repeat(64), [], null, 'b'.repeat(64), false, 'c'.repeat(64), 'e'.repeat(64));
    fixture.rpc.mockResolvedValueOnce({ data: null, error: { message: 'REVIEW_STALE' } });
    await expect(release()).rejects.toThrow('REVIEW_STALE');
    expect(info.mock.calls.flat().join(' ')).not.toContain('publication.release');
    expect(error.mock.calls.flat().join(' ')).toContain('REVIEW_STALE');
    fixture.rpc.mockResolvedValueOnce({ data: 'publication', error: null });
    await expect(release()).resolves.toEqual({ publicationId: 'publication' });
    expect(fixture.adminRpc).toHaveBeenLastCalledWith('attest_publication_effects', {
      p_owner_id: 'owner', p_revision_id: 'draft', p_expected_effects_token: 'e'.repeat(64), p_runtime_mode: null,
    });
    expect(fixture.rpc).toHaveBeenLastCalledWith('approve_and_publish_review_v5', expect.objectContaining({
      p_revision_id: 'draft', p_expected_effects_token: 'e'.repeat(64), p_effects_attestation: fixture.attestation,
    }));
    expect(info.mock.calls.flat().join(' ')).toContain('publication.release');
    expect(info.mock.calls.flat().join(' ')).not.toContain('publication.enqueue');
  } finally { info.mockRestore(); error.mockRestore(); }
});

it('does not attach a rejected form revision to another article’s diagnostics', async () => {
  const foreign = '2e53212c-ed2e-4ad7-908f-5e63b7cdbbdc';
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    fixture.adminRpc.mockResolvedValueOnce({ data: null, error: { message: 'NOT_FOUND' } });
    await expect(approveAndPublish({ id: 'owner' }, foreign, 'a'.repeat(64), [], null, 'b'.repeat(64), false, 'c'.repeat(64), 'e'.repeat(64))).rejects.toThrow('NOT_FOUND');
    const record = log.mock.calls.map(call => JSON.parse(String(call[0]))).find(row => row.code === 'NOT_FOUND');
    expect(record).toBeDefined();
    expect(record).not.toHaveProperty('revisionId');
    expect(log.mock.calls.flat().join(' ')).not.toContain(foreign);
  } finally { log.mockRestore(); }
});

it('correlates a release failure only after a bounded owner-scoped revision lookup', async () => {
  const ownerRevision = '2e53212c-ed2e-4ad7-908f-5e63b7cdbbdc';
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  const query = {select:vi.fn(), eq:vi.fn(), is:vi.fn(), abortSignal:vi.fn(), maybeSingle:vi.fn()};
  query.select.mockReturnValue(query);
  query.eq.mockReturnValue(query);
  query.is.mockReturnValue(query);
  query.abortSignal.mockReturnValue(query);
  query.maybeSingle.mockResolvedValue({ data: { id: ownerRevision }, error: null });
  fixture.from.mockReturnValueOnce(query);
  try {
    fixture.rpc.mockResolvedValueOnce({ data: null, error: { message: 'REVIEW_STALE' } });
    await expect(approveAndPublish({ id: 'owner' }, ownerRevision, 'a'.repeat(64), [], null, 'b'.repeat(64), false, 'c'.repeat(64), 'e'.repeat(64))).rejects.toThrow('REVIEW_STALE');
    expect(query.eq).toHaveBeenCalledWith('articles.owner_id', 'owner');
    expect(query.abortSignal).toHaveBeenCalledWith(expect.any(AbortSignal));
    const record = log.mock.calls.map(call => JSON.parse(String(call[0]))).find(row => row.code === 'REVIEW_STALE');
    expect(record).toMatchObject({ revisionId: ownerRevision });
    expect(fixture.persist).toHaveBeenCalledWith('record_operational_diagnostic', { p_event: expect.objectContaining({
      diagnosticId: record.diagnosticId, revisionId: ownerRevision, code: 'REVIEW_STALE',
    }) });
  } finally { log.mockRestore(); }
});

it('gates publication in conflict, save, review, confirmation, live, then ready order', () => {
  const ready = { conflict: false, dirty: false, active: false, pending: false, live: false };
  expect(publishGate({ ...ready, active: true, pending: true })).toBe('wait');
  expect(publishGate({ ...ready, pending: true })).toBe('confirm');
  expect(publishGate({ ...ready, live: true })).toBe('live');
  expect(publishGate({ ...ready, dirty: true, active: true, pending: true })).toBe('save');
  expect(publishGate({ ...ready, conflict: true, dirty: true })).toBe('conflict');
  expect(publishGate(ready)).toBe('ready');
});

it('waits for matching revision and body before displaying publication HTML', () => {
  expect(publicationPreviewStatus('b', 'text', { key: 'a', body: 'text', failed: false })).toBe('loading');
  expect(publicationPreviewStatus('b', 'new', { key: 'b', body: 'old', failed: false })).toBe('loading');
  expect(publicationPreviewStatus('b', 'text', null)).toBe('loading');
});
it('distinguishes rendering error from a matched, legitimately empty preview', () => {
  expect(publicationPreviewStatus('b', '', { key: 'b', body: '', failed: false })).toBe('ready');
  expect(publicationPreviewStatus('b', 'text', { key: 'b', body: 'text', failed: true })).toBe('error');
});
