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
  createAdminClient: () => ({ rpc: (name: string, args: unknown) => name === 'read_leased_review_revision'
    ? m.readRevision(args) : m.priorClaims(name, args) }),
}));

const job = { id: 'job', revisionId: 'rev', ownerId: 'owner', leaseToken: 'lease', kind: 'review', checkpoint: {}, attempts: 1 };
const usage = { model: 'test', inputTokens: 3, outputTokens: 4, searchRequests: 0 };
const finding = { phase: 'editorial', quote: 'Before.' };
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv('TAVILY_API_KEY', '');
  m.claimJob.mockResolvedValue(job);
  m.readConfig.mockReturnValue({ apiKey: 'test', model: 'test' });
  m.readRevision.mockResolvedValue({ data: { id: 'rev', body: 'Before.', title: 'Original', locale: 'pt' } });
  m.extractEditorial.mockResolvedValue({ findings: [finding], usage });
  m.reserve.mockResolvedValue('reservation');
  m.priorClaims.mockImplementation((name) => name === 'record_operational_diagnostic'
    ? { abortSignal: async () => ({data:true,error:null}) } : Promise.resolve({data:[],error:null}));
});

it('finishes Gemini-only review, retaining textual suggestions and factual unavailable without any Tavily call', async () => {
  await runNext();
  expect(m.readRevision).toHaveBeenCalledWith({ p_job_id: 'job', p_lease_token: 'lease' });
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

it.each(['full', 'factual'])('does not spend on a second assessment for a reusable literal claim in %s scope', async (reviewScope) => {
  vi.stubEnv('TAVILY_API_KEY', 'test');
  const current = { ...job, reviewScope, checkpoint: { version: 2, nextPhase: 'claims', editorialStatus: 'completed', factualStatus: 'pending', cursor: 0, claims: [], calls: [] } };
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

it.each([
  ['readRevision', 'review.load_revision', 'REVISION_READ_FAILED'],
  ['priorClaims', 'review.prior_claims', 'CONTINUITY_READ_FAILED'],
  ['finishJobStep', 'review.persist', 'WORKER_STEP_FAILED'],
] as const)('identifies %s without retaining raw errors', async (dependency, stage, code) => {
  if (dependency === 'priorClaims') {
    vi.stubEnv('TAVILY_API_KEY', 'fixture');
    m.claimJob.mockResolvedValue({ ...job, checkpoint: { version: 2, nextPhase: 'claims', editorialStatus: 'completed', factualStatus: 'pending', cursor: 0, claims: [], calls: [] } });
  }
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    m[dependency].mockRejectedValueOnce(new Error('DO_NOT_LOG_SENTINEL'));
    await runNext();
    expect(m.finishJobStep).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ status: 'failed', errorCode: dependency === 'readRevision' ? code : 'WORKER_STEP_FAILED' }));
    expect(log.mock.calls.flat().join(' ')).toContain(stage);
    expect(log.mock.calls.flat().join(' ')).toContain(code);
    expect(log.mock.calls.flat().join(' ')).not.toContain('DO_NOT_LOG_SENTINEL');
  } finally { log.mockRestore(); }
});

it('attributes a 429 to Gemini and preserves the existing retry', async () => {
  const log = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    m.extractEditorial.mockRejectedValueOnce(Object.assign(new Error('private message'), { status: 429 }));
    await runNext();
    expect(m.finishJobStep).toHaveBeenLastCalledWith(job, expect.objectContaining({status:'failed', errorCode:'AI_TEMPORARY', retry:true}));
    expect(log.mock.calls.flat().join(' ')).toContain('PROVIDER_RATE_LIMITED');
  } finally { log.mockRestore(); }
});

it('persists the same diagnostic ID as the sanitized server log', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    m.claimJob.mockResolvedValue({ ...job, id:'07fb5ad7-f580-4bc0-826b-dad33d8270cd' });
    m.readRevision.mockRejectedValueOnce(new Error('PRIVATE'));
    await runNext();
    const printed = log.mock.calls.map(call => JSON.parse(String(call[0]))).find(record => record.code === 'REVISION_READ_FAILED');
    expect(printed).toBeDefined();
    const recorded = m.priorClaims.mock.calls.find(call => call[0] === 'record_operational_diagnostic')?.[1].p_event;
    expect(recorded?.diagnosticId).toBe(printed.diagnosticId);
  } finally { log.mockRestore(); }
});

it('attributes Tavily failures to the search step and preserves the original retry policy', async () => {
  vi.stubEnv('TAVILY_API_KEY', 'fixture');
  const claim = { quote:'Before.', phase:'factual', searchHint:'author_source_1' };
  const current = { ...job, payload: { reviewOptions: { sources: ['Git public history'], recheck: false } }, checkpoint: {version:2, nextPhase:'assessment', editorialStatus:'completed', factualStatus:'pending', cursor:0, claims:[claim], calls:[]} };
  m.claimJob.mockResolvedValueOnce(current);
  m.search.mockRejectedValueOnce(Object.assign(new Error('search details'), {status:503}));
  const log = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    await runNext();
    expect(m.assessFact).not.toHaveBeenCalled();
    expect(m.finishJobStep).toHaveBeenCalledWith(current, expect.objectContaining({errorCode:'AI_TEMPORARY', retry:true}));
    expect(log.mock.calls.flat().join(' ')).toContain('review.tavily');
    expect(log.mock.calls.flat().join(' ')).toContain('SEARCH_FAILED');
    expect(log.mock.calls.flat().join(' ')).not.toContain('search details');
  } finally { log.mockRestore(); }
});

it('does not announce a retry when the retry write fails', async () => {
  m.extractEditorial.mockRejectedValueOnce(Object.assign(new Error('temporary failure'), {status:429}));
  m.finishJobStep.mockRejectedValueOnce(new Error('retry write failed'));
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    await runNext();
    expect(warn.mock.calls.flat().join(' ')).not.toContain('"outcome":"retry"');
    expect(m.finishJobStep).toHaveBeenLastCalledWith(job, expect.objectContaining({status:'failed', errorCode:'WORKER_STEP_FAILED'}));
  } finally { warn.mockRestore(); }
});

it('handles a lost review lease without spending or trying to finish it', async () => {
  m.readRevision.mockResolvedValueOnce({ data: null, error: { code: '40001', message: 'STALE_LEASE' } });
  expect(await runNext()).toEqual({ processed: true });
  expect(m.finishJobStep).not.toHaveBeenCalled();
  expect(m.reserve).not.toHaveBeenCalled();
});

it('preserves the classified revision-read failure without exposing the database response', async () => {
  m.readRevision.mockResolvedValueOnce({ data: null, error: { code: '42501', message: 'PRIVATE' } });
  expect(await runNext()).toEqual({ processed: true });
  expect(m.finishJobStep).toHaveBeenCalledWith(job, expect.objectContaining({ status: 'failed', errorCode: 'REVISION_READ_FAILED' }));
  expect(m.reserve).not.toHaveBeenCalled();
});

it('finishes a replaced source revision without starting editorial AI', async () => {
  m.readRevision.mockResolvedValueOnce({ data: null, error: { code: '40001', message: 'STALE_REVISION' } });
  expect(await runNext()).toEqual({ processed: true });
  expect(m.finishJobStep).toHaveBeenCalledWith(job, expect.objectContaining({ status: 'failed', errorCode: 'STALE_REVISION' }));
  expect(m.reserve).not.toHaveBeenCalled();
  expect(m.extractEditorial).not.toHaveBeenCalled();
});
it('runs only factual extraction for a factual retry', async () => {
  vi.stubEnv('TAVILY_API_KEY', 'test');
  const editorialProvider = m.extractEditorial;
  const retry = { ...job, reviewScope: 'factual' };
  m.claimJob.mockResolvedValue(retry);
  m.extractFactualClaims.mockResolvedValue({ findings: [], usage });
  await runNext();
  expect(editorialProvider).not.toHaveBeenCalled();
  expect(m.finishJobStep).toHaveBeenCalledWith(retry, expect.objectContaining({
    status: 'succeeded', checkpoint: expect.objectContaining({ factualStatus: 'completed' }),
  }));
});

it('extracts only the linked correction during a claim recheck', async () => {
  const correction = 'O Git foi criado em 2005.';
  const current = { ...job, reviewScope: 'claim', reviewFindingId: 'origin', payload: { claimQuote: correction } };
  vi.stubEnv('TAVILY_API_KEY', 'test');
  m.claimJob.mockResolvedValue(current);
  m.readRevision.mockResolvedValue({ data: { id: 'rev', title: 'Git', locale: 'pt', body: correction + ' Outra afirmação.' } });
  const linked = { id: 'linked', quote: correction, phase: 'factual', outcome: 'insufficient' };
  m.extractFactualClaims.mockResolvedValue({ findings: [{ ...linked, id: 'unrelated', quote: 'Outra afirmação.' }, linked], usage });
  await runNext();
  expect(m.extractFactualClaims).toHaveBeenCalledWith(expect.objectContaining({ body: correction }), expect.any(AbortSignal), []);
  expect(m.finishJobStep).toHaveBeenCalledWith(current, expect.objectContaining({
    status: 'queued', checkpoint: expect.objectContaining({ claims: [linked] }), findings: [],
  }));
  expect(m.extractEditorial).not.toHaveBeenCalled();
  expect(m.priorClaims).not.toHaveBeenCalledWith('review_prior_claims', expect.anything());
});

it('persists sanitized provider and validator counts on an empty editorial receipt', async () => {
  m.extractEditorial.mockResolvedValue({ findings: [], usage, editorialCounts: { proposed: 2, accepted: 0 } });
  await runNext();
  expect(m.finishJobStep).toHaveBeenCalledWith(job, expect.objectContaining({
    status: 'succeeded', checkpoint: expect.objectContaining({ editorialCounts: { proposed: 2, accepted: 0 } }),
  }));
});
