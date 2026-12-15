import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ArticleLeasedJob } from '@/features/jobs/types';
import * as worker from '@/features/translations/worker';

const m = vi.hoisted(() => ({ rpc: vi.fn(), finish: vi.fn(), generate: vi.fn(), settle: vi.fn(), config: vi.fn() }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => ({ rpc: m.rpc }) }));
vi.mock('@/features/jobs/queue', () => ({ finishJobStep: m.finish }));
vi.mock('@/features/ai/budget', () => ({ readAiConfig: m.config, settleUsage: m.settle, actualUsage: () => BigInt(42), estimateUsage: () => BigInt(70) }));
vi.mock('@google/genai', () => ({ GoogleGenAI: class { models = { generateContent: m.generate }; } }));

const source = { id: 'revision', articleId: 'article', locale: 'pt', title: 'Guia',
  body: 'Use `x` e 42.', slug: 'guia', tags: ['IA'], hash: 'a'.repeat(64), sourceRevisionId: null, createdAt: '' };
const job: ArticleLeasedJob = { id: 'job', ownerId: 'owner', revisionId: 'revision', status: 'running', kind: 'translation',
  leaseToken: 'lease', attempts: 1, payload: { mode: 'published_edition' }, checkpoint: {}, errorCode: null, createdAt: '', updatedAt: '' };

describe('optional published translation worker', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    m.config.mockReturnValue({ apiKey: 'synthetic', model: 'gemini-test', monthly: BigInt(500) });
    m.rpc.mockResolvedValueOnce({ data: { source, slug: 'already-live-slug' }, error: null })
      .mockResolvedValueOnce({ data: 'reservation', error: null })
      .mockResolvedValue({ data: 'publication', error: null });
  });

  it('uses only the fenced public snapshot, charges protected input, then publishes validated content with the stable slug', async () => {
    m.generate.mockResolvedValue({ text: JSON.stringify({ title: 'Guide', body: 'Use ZXQ0QXZ and ZXQ1QXZ.' }),
      usageMetadata: { promptTokenCount: 12, candidatesTokenCount: 13 } });
    await worker.runPublishedTranslationJob(job);
    expect(m.rpc.mock.calls.map(([name]) => name)).toEqual([
      'check_published_translation_job', 'start_published_translation_job', 'finish_published_translation_job',
    ]);
    expect(m.rpc.mock.calls[1][1]).toMatchObject({ p_estimated_microusd: '70', p_month_limit_microusd: '500' });
    expect(m.generate.mock.calls[0][0].contents).toContain('ZXQ0QXZ');
    expect(m.settle.mock.invocationCallOrder[0]).toBeLessThan(m.rpc.mock.invocationCallOrder[2]);
    expect(m.rpc.mock.calls[2][1]).toMatchObject({ p_body: 'Use `x` and 42.', p_slug: 'already-live-slug', p_tags: ['IA'] });
    expect(m.finish).not.toHaveBeenCalled();
  });

  it.each(['BUDGET_EXCEEDED', 'PROVIDER_ALREADY_STARTED', 'PROVIDER_IN_FLIGHT', 'STALE_SOURCE', 'STALE_LEASE'])('does not call Gemini when the start fence rejects with %s', async (message) => {
    m.rpc.mockReset().mockResolvedValueOnce({data: {source,slug:'guia'},error:null}).mockResolvedValueOnce({error:{message}});
    await worker.runPublishedTranslationJob(job);
    expect(m.generate).not.toHaveBeenCalled();
    expect(m.settle).not.toHaveBeenCalled();
    expect(m.rpc).toHaveBeenCalledTimes(2);
  });

  it.each([{ body: 'lost the code and number' }, { body: 'ZXQ1QXZ then ZXQ0QXZ.' },
    { body: 'ZXQ0QXZ ZXQ0QXZ and ZXQ1QXZ.' }, { title: ' ' }, { title: 'x'.repeat(1001) }, { extra: 'invented' }])
    ('accounts malformed output %j without publishing or retrying it', async (override) => {
    m.generate.mockResolvedValue({ text: JSON.stringify({title:'Guide',body:'Use ZXQ0QXZ and ZXQ1QXZ.',...override}),
      usageMetadata: { promptTokenCount: 12 } });
    await worker.runPublishedTranslationJob(job);
    expect(m.rpc).toHaveBeenCalledTimes(2);
    expect(m.settle).toHaveBeenCalledWith('reservation', BigInt(42), expect.objectContaining({ inputTokens: 12 }));
    expect(m.finish).toHaveBeenCalledWith(job, { status: 'failed', errorCode: 'AI_TRANSLATION_FAILED' });
  });

  it('holds an uncertain charge without scheduling a second call on a network timeout', async () => {
    m.generate.mockRejectedValue(new DOMException('timed out', 'TimeoutError'));
    await worker.runPublishedTranslationJob(job);
    expect(m.rpc).toHaveBeenCalledTimes(2);
    expect(m.settle).toHaveBeenCalledWith('reservation', null);
    expect(m.finish).toHaveBeenCalledWith(job, { status: 'uncertain', errorCode: 'TRANSLATION_USAGE_UNKNOWN' });
  });

  it('does not reserve or contact Gemini with no configuration', async () => {
    m.config.mockReturnValue(null);
    await worker.runPublishedTranslationJob(job);
    expect(m.rpc).toHaveBeenCalledTimes(1);
    expect(m.generate).not.toHaveBeenCalled();
    expect(m.finish).toHaveBeenCalledWith(job, { status: 'failed', errorCode: 'AI_DISABLED' });
  });
  it('retires any legacy job before reading a source or contacting the provider', async () => {
    const legacy = { ...job, payload: {} };
    await worker.runPublishedTranslationJob(legacy);
    expect(m.rpc).not.toHaveBeenCalled();
    expect(m.generate).not.toHaveBeenCalled();
    expect(m.finish).toHaveBeenCalledWith(legacy, { status:'failed', errorCode:'LEGACY_TRANSLATION_RETIRED' });
  });
});
