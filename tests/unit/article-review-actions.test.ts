import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { applyReviewSuggestionsAction, loadRevisionReviewHistoryAction, loadReviewAction, recheckClaimAction, requestReviewAction, retryPhaseAction } from '@/features/ai/review-actions';

const mocks = vi.hoisted(() => ({
  requireOwner: vi.fn(), from: vi.fn(), rpc: vi.fn(),
  revisionHash: vi.fn(),
}));

vi.mock('@/features/auth/owner', () => ({ requireOwner: mocks.requireOwner }));
vi.mock('@/features/articles/repository', () => ({
  revisionHash: mocks.revisionHash,
  mapRevision: (r: Record<string, unknown>) => ({ ...r, articleId: r.article_id, sourceRevisionId: r.source_revision_id }),
}));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({ from: mocks.from, rpc: mocks.rpc, auth: { getUser: async () => ({ data: { user: owner } }) } }) }));

const owner = { id: 'owner' };
afterEach(() => vi.unstubAllEnvs());

beforeEach(() => {
  vi.resetAllMocks();
  mocks.requireOwner.mockResolvedValue(owner);
});

it.each(['editorial', 'factual'])('applies a unique %s edit to a separate revision', async (phase) => {
  const ids = {
    revision: '5364423b-068e-4caf-9109-73ec33aec1bf',
    next: '5364423b-068e-4caf-9109-73ec33aec1b0',
    finding: '5364423b-068e-4caf-9109-73ec33aec1b1',
  };
  const original = { id: ids.revision, article_id: 'article', locale: 'pt', source_revision_id: null,
    body: 'O Git foi criado em 2015', hash: 'a'.repeat(64), tags: [] };
  mocks.from.mockImplementation((table: string) => table === 'review_findings' ? ({
    select: () => ({ eq: () => ({ in: vi.fn().mockResolvedValue({ data: [{ id: ids.finding, quote: 'O Git foi criado em 2015', suggestion: 'O Git foi criado em 2005',
      phase, decision: null, outcome: 'challenged', evidence: [{relation:'challenges', provenance:'tavily_snippet'}] }] }) }) }),
  }) : ({
    select: () => ({ eq: (_key: string, id: string) => ({
      maybeSingle: () => Promise.resolve({ data: original }),
      single: () => Promise.resolve({ data: { ...original, id, body: 'O Git foi criado em 2005', hash: 'b'.repeat(64) } }),
    }) }),
  }));
  mocks.revisionHash.mockReturnValue('b'.repeat(64));
  mocks.rpc.mockResolvedValue({ data: ids.next, error: null });
  const result = await applyReviewSuggestionsAction({ revisionId: ids.revision, expectedHash: original.hash, findingIds: [ids.finding] });
  expect(result).toMatchObject({ ok: true, revision: { id: ids.next } });
  if (!result.ok) throw new Error(result.code);
  const next = result.revision;
  const previous = original;
  expect(next.body).toContain('O Git foi criado em 2005');
  expect(previous.body).toContain('2015');
  expect(mocks.rpc).toHaveBeenCalledWith(phase === 'factual' ? 'apply_review_suggestions' : 'apply_editorial_suggestions', {
    p_revision_id: ids.revision, p_expected_hash: original.hash, p_finding_ids: [ids.finding],
    p_new_body: 'O Git foi criado em 2005', p_new_hash: 'b'.repeat(64),
  });
});

it('loads the exact current review independently of a capped history', async () => {
  const revisionId = '5364423b-068e-4caf-9109-73ec33aec1bf';
  const jobId = '5364423b-068e-4caf-9109-73ec33aec1b0';
  const latest = { id: 'latest', jobId };
  const allHistory = Array.from({ length: 1100 }, (_, i) => ({ id: 'older-' + i, jobId: 'older' }));
  mocks.from.mockImplementation((table: string) => {
    if (table === 'jobs') {
      const query = {
        select: () => query, eq: () => query, order: () => query, limit: () => query,
        maybeSingle: async () => ({ data: { id: jobId, status: 'succeeded', kind: 'review', revision_id: revisionId, checkpoint: {} } }),
      };
      return query;
    }
    let rows = [...allHistory, latest];
    const query = {
      select: () => query,
      eq: (field: string, value: string) => {
        if (field === 'job_id') rows = rows.filter(row => row.jobId === value);
        return query;
      },
      or: (filter: string) => {
        expect(filter).toBe(`job_id.is.null,job_id.neq.${jobId}`);
        rows = allHistory;
        return query;
      },
      order: () => query,
      limit: (count: number) => { rows = rows.slice(0, count); return query; },
      then: (resolve: (value: unknown) => unknown) => resolve({ data: rows.slice(0, 1000), error: null }),
    };
    return query;
  });
  mocks.rpc.mockResolvedValue({ data: [], error: null });
  const result = await loadReviewAction(revisionId);
  expect(result.findings).toHaveLength(81);
  expect(result.findings.filter(finding => finding.jobId === jobId)).toEqual([latest]);
});

it('does not silently attach to a concurrent review with different factual options', async () => {
  const revisionId = '5364423b-068e-4caf-9109-73ec33aec1bf';
  for (const [key,value] of Object.entries({
    GEMINI_API_KEY:'dummy',GEMINI_MODEL:'gemini-3-flash',AI_MONTHLY_BUDGET_MICROUSD:'10000',
    AI_INPUT_MICROUSD_PER_MILLION:'1',AI_OUTPUT_MICROUSD_PER_MILLION:'1',AI_SEARCH_MICROUSD_PER_REQUEST:'1',TAVILY_API_KEY:'dummy',
  })) vi.stubEnv(key,value);
  mocks.rpc.mockResolvedValue({ data: { id:'review', revision_id:revisionId, kind:'review', payload:{} }, error:null });
  expect(await requestReviewAction(revisionId,{sources:'Git public history',recheck:false})).toEqual({ok:false,code:'REVIEW_ACTIVE'});
  expect(mocks.rpc).toHaveBeenCalledWith('enqueue_job',{p_kind:'review',p_revision_id:revisionId,
    p_payload:{reviewOptions:{sources:['Git public history'],recheck:false}}});
  const options = {sources:'https://private.local/path',recheck:false};
  mocks.rpc.mockClear();
  expect(await requestReviewAction(revisionId,options)).toEqual({ok:false,code:'INVALID_REVIEW_OPTIONS'});
  expect(mocks.rpc).not.toHaveBeenCalled();
  vi.stubEnv('TAVILY_API_KEY','');
  expect(await requestReviewAction(revisionId,{sources:'Git public history',recheck:true})).toEqual({ok:false,code:'REVIEW_SEARCH_DISABLED'});
  expect(mocks.rpc).not.toHaveBeenCalled();
});

it('passes the owner’s observed phase generation to the retry queue', async () => {
  const revisionId = '5364423b-068e-4caf-9109-73ec33aec1bf';
  const next = '5364423b-068e-4caf-9109-73ec33aec1b0';
  mocks.rpc.mockResolvedValue({ data: next, error: null });
  expect(await retryPhaseAction(revisionId, 'factual', 4)).toBe(next);
  expect(mocks.rpc).toHaveBeenCalledWith('retry_review_phase', {
    p_revision_id: revisionId, p_phase: 'factual', p_expected_generation: 4,
  });
});

it.each(['queued', 'running'])('reports factual checking unavailable during a %s full review without Tavily', async status => {
  const revisionId = '5364423b-068e-4caf-9109-73ec33aec1bf';
  for (const [key, value] of Object.entries({
    GEMINI_API_KEY: 'dummy', GEMINI_MODEL: 'gemini-3-flash', AI_MONTHLY_BUDGET_MICROUSD: '10000',
    AI_INPUT_MICROUSD_PER_MILLION: '1', AI_OUTPUT_MICROUSD_PER_MILLION: '1', AI_SEARCH_MICROUSD_PER_REQUEST: '1',
    TAVILY_API_KEY: '',
  })) vi.stubEnv(key, value);
  const query = {
    select: () => query, eq: () => query, order: () => query, limit: () => query, or: () => query,
    maybeSingle: async () => ({ data: { id: 'job', status, kind: 'review', revision_id: revisionId, checkpoint: {} } }),
    then: (resolve: (value: unknown) => unknown) => resolve({ data: [], error: null }),
  };
  mocks.from.mockReturnValue(query);
  mocks.rpc.mockResolvedValue({ data: [], error: null });
  expect(await loadReviewAction(revisionId)).toMatchObject({
    active: true, searchEnabled: false, editorialStatus: 'pending', factualStatus: 'unavailable',
  });
});


it('queues a recheck for the applied finding and current version', async () => {
  const revision = '5364423b-068e-4caf-9109-73ec33aec1bf';
  const finding = '5364423b-068e-4caf-9109-73ec33aec1b0';
  const next = '5364423b-068e-4caf-9109-73ec33aec1b1';
  for (const [key, value] of Object.entries({
    GEMINI_API_KEY: 'dummy', GEMINI_MODEL: 'gemini-3-flash', AI_MONTHLY_BUDGET_MICROUSD: '10000',
    AI_INPUT_MICROUSD_PER_MILLION: '1', AI_OUTPUT_MICROUSD_PER_MILLION: '1', AI_SEARCH_MICROUSD_PER_REQUEST: '1',
    TAVILY_API_KEY: 'dummy',
  })) vi.stubEnv(key, value);
  mocks.rpc.mockResolvedValue({ data: next, error: null });
  expect(await recheckClaimAction(revision, finding)).toBe(next);
  expect(mocks.rpc).toHaveBeenCalledWith('recheck_review_claim', { p_revision_id: revision, p_finding_id: finding });
});

it('loads recorded findings for an older revision without asking the head-only review endpoints', async () => {
  const revisionId = '5364423b-068e-4caf-9109-73ec33aec1bf';
  const findings = [{ id: 'historic-finding', evidence: [{ url: 'https://example.org/source' }] }];
  const query = { select: vi.fn(() => query), eq: vi.fn(() => query), order: vi.fn(() => query),
    limit: vi.fn().mockResolvedValue({ data: findings, error: null }) };
  mocks.from.mockReturnValue(query);
  expect(await loadRevisionReviewHistoryAction(revisionId)).toEqual(findings);
  expect(mocks.requireOwner).toHaveBeenCalledOnce();
  expect(mocks.from).toHaveBeenCalledWith('review_findings');
  expect(query.eq).toHaveBeenCalledWith('revision_id', revisionId);
  expect(mocks.rpc).not.toHaveBeenCalled();
});
