import { beforeEach, expect, it, vi } from 'vitest';
import { runNext } from '@/features/jobs/runner';

const m = vi.hoisted(() => ({
  claimJob: vi.fn(), finishJobStep: vi.fn(), extractEditorial: vi.fn(), extractFactualClaims: vi.fn(),
  assessFact: vi.fn(), reserve: vi.fn(), settle: vi.fn(), readConfig: vi.fn(), search: vi.fn(),
  readRevision: vi.fn(), priorClaims: vi.fn(),
}));
vi.mock('@/features/jobs/queue', () => ({ claimJob: m.claimJob, finishJobStep: m.finishJobStep }));
vi.mock('@/features/ai/gemini', () => ({
  GeminiProvider: class {
    extractEditorial = m.extractEditorial;
    extractFactualClaims = m.extractFactualClaims;
    assessFact = m.assessFact;
  },
  ReviewOutputError: class extends Error {},
}));
vi.mock('@/features/ai/budget', () => ({
  actualUsage: () => BigInt(10), estimateUsage: (_config: unknown, _serialized: string, search: boolean) => search ? BigInt(100) : BigInt(50),
  reserveUsage: m.reserve, settleUsage: m.settle, readAiConfig: m.readConfig,
  readReviewSearchKey: () => process.env.TAVILY_API_KEY || undefined,
}));
vi.mock('@/features/ai/search', () => ({ searchCommunity: m.search }));
vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: () => ({ rpc: m.priorClaims, from: () => ({ select: () => ({ eq: () => ({
    eq: () => ({ is: () => ({ maybeSingle: m.readRevision }) }),
  }) }) }) }),
}));

const job = { id: 'job', revisionId: 'rev', ownerId: 'owner', leaseToken: 'lease', kind: 'review', checkpoint: {}, attempts: 1 };
const usage = { model: 'test', inputTokens: 3, outputTokens: 4, searchRequests: 0 };
const finding = { phase: 'editorial', quote: 'Before.' };
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv('TAVILY_API_KEY', '');
  m.claimJob.mockResolvedValue(job);
  m.readConfig.mockReturnValue({ apiKey: 'test', model: 'test' });
  m.readRevision.mockResolvedValue({ data: { body: 'Before.', title: 'Original', locale: 'pt' } });
  m.extractEditorial.mockResolvedValue({ findings: [finding], usage });
  m.reserve.mockResolvedValue('reservation');
  m.priorClaims.mockResolvedValue({data:[],error:null});
});

it('finishes Gemini-only review, retaining textual suggestions and factual unavailable without any Tavily call', async () => {
  await runNext();
  expect(m.reserve).toHaveBeenCalledWith('job', 'lease:review:editorial', BigInt(50), expect.any(Object));
  expect(m.settle).toHaveBeenCalledWith('reservation', BigInt(10), usage);
  expect(m.finishJobStep).toHaveBeenCalledWith(job, expect.objectContaining({
    status: 'succeeded', checkpoint: expect.objectContaining({ version: 2, editorialStatus: 'completed', factualStatus: 'unavailable' }),
    findings: [finding],
  }));
  expect(m.search).not.toHaveBeenCalled();
  expect(m.extractFactualClaims).not.toHaveBeenCalled();
});

it('does not reserve or call providers when Gemini is disabled', async () => {
  m.readConfig.mockReturnValue(null);
  await runNext();
  expect(m.finishJobStep).toHaveBeenCalledWith(job, expect.objectContaining({
    status: 'failed', errorCode: 'AI_DISABLED',
    checkpoint: expect.objectContaining({ editorialStatus: 'disabled', factualStatus: 'disabled' }),
  }));
  expect(m.reserve).not.toHaveBeenCalled();
  expect(m.extractEditorial).not.toHaveBeenCalled();
});

it('persists text before factual work and retains that completed stage on terminal provider failure', async () => {
  vi.stubEnv('TAVILY_API_KEY', 'test');
  await runNext();
  const queued = m.finishJobStep.mock.calls[0][1];
  expect(queued).toMatchObject({ status: 'queued', findings: [finding],
    checkpoint: { nextPhase: 'claims', editorialStatus: 'completed', factualStatus: 'pending' } });
  const next = { ...job, attempts: 3, leaseToken: 'later', checkpoint: queued.checkpoint };
  m.claimJob.mockResolvedValue(next);
  m.extractFactualClaims.mockRejectedValue(Object.assign(new Error('provider'), { status: 503 }));
  await runNext();
  expect(m.settle).toHaveBeenLastCalledWith('reservation', null);
  expect(m.finishJobStep).toHaveBeenLastCalledWith(next, expect.objectContaining({
    status: 'failed', retry: false, checkpoint: expect.objectContaining({ editorialStatus: 'completed', factualStatus: 'failed' }),
  }));
});

it('does not spend on a second assessment for a reusable literal claim', async () => {
  vi.stubEnv('TAVILY_API_KEY', 'test');
  const current = { ...job, checkpoint: { version: 2, nextPhase: 'claims', editorialStatus: 'completed', factualStatus: 'pending', cursor: 0, claims: [], calls: [] } };
  m.claimJob.mockResolvedValue(current);
  m.priorClaims.mockResolvedValue({ data: [{ quote: 'Before.', outcome: 'challenged', sourceRevisionId: 'prior' }], error: null });
  m.extractFactualClaims.mockResolvedValue({ findings: [{ phase: 'factual', quote: 'Before.' }], usage });
  await runNext();
  expect(m.priorClaims).toHaveBeenCalledWith('review_prior_claims', { p_job_id:'job', p_lease_token:'lease' });
  expect(m.finishJobStep).toHaveBeenCalledWith(current, expect.objectContaining({ status: 'succeeded', findings: [],
    checkpoint: expect.objectContaining({ factualStatus: 'completed', claims: [] }) }));
  expect(m.search).not.toHaveBeenCalled();
});

it('finishes a still-owned stale revision without contacting a provider', async () => {
  vi.stubEnv('TAVILY_API_KEY', 'test');
  const current = { ...job, checkpoint: { version: 2, nextPhase: 'claims', editorialStatus: 'completed', factualStatus: 'pending', cursor: 0, claims: [], calls: [] } };
  m.claimJob.mockResolvedValue(current);
  m.priorClaims.mockResolvedValue({ data: null, error: { message: 'STALE_REVISION' } });
  await runNext();
  expect(m.finishJobStep).toHaveBeenCalledWith(current, expect.objectContaining({ status: 'failed', errorCode: 'STALE_REVISION' }));
  expect(m.reserve).not.toHaveBeenCalled();
});

it('performs a fresh assessment when the owner supplies a source', async () => {
  vi.stubEnv('TAVILY_API_KEY', 'test');
  const current = { ...job, payload: { reviewOptions: { sources: ['Git public history'], recheck: false } },
    checkpoint: { version: 2, nextPhase: 'claims', editorialStatus: 'completed', factualStatus: 'pending', cursor: 0, claims: [], calls: [] } };
  const claim = { quote:'Before.',phase:'factual',searchHint:'author_source_1' };
  m.claimJob.mockResolvedValue(current);
  m.priorClaims.mockResolvedValue({ data: [{ quote: 'Before.', outcome: 'challenged', sourceRevisionId: 'prior' }], error: null });
  m.extractFactualClaims.mockResolvedValue({findings:[claim], usage});
  await runNext();
  const result = m.finishJobStep.mock.lastCall?.[1];
  expect(result).toMatchObject({status:'queued',checkpoint:{nextPhase:'assessment',claims:[claim]}});
  const next = {...current,checkpoint:result.checkpoint};
  m.claimJob.mockResolvedValue(next);
  m.search.mockResolvedValue([{ url:'https://git-scm.com/book',excerpt:'Git arose in 2005.' }]);
  m.assessFact.mockResolvedValue({ findings:[claim],usage });
  await runNext();
  expect(m.search).toHaveBeenCalledWith('Git public history','test',expect.any(AbortSignal),{id:'author_source_1',query:'Git public history'});
  expect(m.finishJobStep).toHaveBeenLastCalledWith(next, expect.objectContaining({ status:'succeeded',findings:[claim] }));
});
