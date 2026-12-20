import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { requestScopedReviewAction } from '@/features/ai/review-actions';

const { rpc, requireOwner } = vi.hoisted(() => ({ rpc: vi.fn(), requireOwner: vi.fn() }));
vi.mock('@/features/auth/owner', () => ({ requireOwner }));
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => ({ rpc }) }));

const revision = '5364423b-068e-4caf-9109-73ec33aec1bf';
const job = '5364423b-068e-4caf-9109-73ec33aec1b0';

beforeEach(() => {
  vi.resetAllMocks();
  requireOwner.mockResolvedValue({ id: 'owner' });
  rpc.mockResolvedValue({ data: job, error: null });
  for (const [key, value] of Object.entries({
    GEMINI_API_KEY: 'dummy', GEMINI_MODEL: 'gemini-3-flash', AI_MONTHLY_BUDGET_MICROUSD: '10000',
    AI_INPUT_MICROUSD_PER_MILLION: '1', AI_OUTPUT_MICROUSD_PER_MILLION: '1',
    AI_SEARCH_MICROUSD_PER_REQUEST: '1', TAVILY_API_KEY: 'dummy',
  })) vi.stubEnv(key, value);
});
afterEach(() => vi.unstubAllEnvs());

it('can enqueue editorial-only work without Tavily', async () => {
  vi.stubEnv('TAVILY_API_KEY', '');
  expect(await requestScopedReviewAction(revision, 'editorial')).toEqual({ ok: true });
  expect(rpc).toHaveBeenCalledWith('enqueue_scoped_review', { p_revision_id: revision, p_phase: 'editorial', p_payload: {} });
});

it('normalizes optional public hints and keeps factual jobs independently configurable', async () => {
  expect(await requestScopedReviewAction(revision, 'factual', { sources: 'Git   public history', recheck: true })).toEqual({ ok: true });
  expect(rpc).toHaveBeenCalledWith('enqueue_scoped_review', { p_revision_id: revision, p_phase: 'factual',
    p_payload: { reviewOptions: { sources: ['Git public history'], recheck: true } } });
});

it('rejects factual jobs without search and refuses hints on editorial jobs', async () => {
  vi.stubEnv('TAVILY_API_KEY', '');
  expect(await requestScopedReviewAction(revision, 'factual')).toEqual({ ok: false, code: 'REVIEW_SEARCH_DISABLED' });
  expect(await requestScopedReviewAction(revision, 'editorial', { sources: ['Git'], recheck: false }))
    .toEqual({ ok: false, code: 'INVALID_REVIEW_OPTIONS' });
  expect(rpc).not.toHaveBeenCalled();
});

it.each(['REVIEW_ACTIVE', 'STALE'])('returns the queue boundary diagnostic %s', async (code) => {
  rpc.mockResolvedValue({ data: null, error: { message: code } });
  expect(await requestScopedReviewAction(revision, 'factual')).toEqual({ ok: false, code });
});
