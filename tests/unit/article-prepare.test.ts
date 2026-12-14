import { describe, expect, it } from 'vitest';
import { protectTranslationText, restoreTranslationText } from '@/features/translations/integrity';

describe('article preparation', () => {
  it('protects identifiers and numbers in headings and prose', () => {
    const protectedText = protectTranslationText('Call getUser() 42 times via GET /api/users.');
    expect(protectedText.text).not.toMatch(/getUser|42|GET|\/api\/users/);
    expect(restoreTranslationText(protectedText.text.replace('Call', 'Chame'), protectedText))
      .toBe('Chame getUser() 42 times via GET /api/users.');
  });
  it('rejects structural changes even if there are no protected tokens', () => {
    const protectedText = protectTranslationText('# Heading\n\n- Item');
    expect(() => restoreTranslationText('Heading\n\nItem', protectedText)).toThrow('TRANSLATION_INTEGRITY');
  });
});

import { beforeEach, vi } from 'vitest';
import type { Revision } from '@/features/articles/types';
import type { ArticleLeasedJob } from '@/features/jobs/types';
import { runTranslationJob } from '@/features/translations/worker';

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(), finish: vi.fn(), generate: vi.fn(), reserve: vi.fn(), settle: vi.fn(), config: vi.fn(), cost: vi.fn(), estimate: vi.fn(),
}));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => ({ rpc: mocks.rpc }) }));
vi.mock('@/features/jobs/queue', () => ({ finishJobStep: mocks.finish }));
vi.mock('@/features/ai/budget', () => ({ readAiConfig: mocks.config, reserveUsage: mocks.reserve, settleUsage: mocks.settle,
  actualUsage: mocks.cost, estimateUsage: mocks.estimate }));
vi.mock('@google/genai', () => ({ GoogleGenAI: class { models = { generateContent: mocks.generate }; } }));

const source: Revision = { id:'id', articleId:'article', locale:'en', title:'Guide', body:'`x` and 42.', slug:'guide',
  tags:['tag'], hash:'a'.repeat(64), sourceRevisionId:null, createdAt:'' };
const job: ArticleLeasedJob = { id:'job', revisionId:source.id, status:'running', leaseToken:'lease', kind:'translation',
  payload:{ sourceLocale:'en', targetLocale:'pt', expectedTargetRevisionId:null, targetSlug:'public-slug' },
  ownerId:'owner', attempts:1, createdAt:'', updatedAt:'', checkpoint:{}, errorCode:null };

describe('guarded translation worker', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.config.mockReturnValue({ model:'gemini-test', apiKey:'synthetic' });
    mocks.reserve.mockResolvedValue('reservation');
    mocks.estimate.mockReturnValue(BigInt(70));
    mocks.cost.mockReturnValue(BigInt(20));
    mocks.rpc.mockResolvedValue({ data:null, error:null });
  });

  it('copies corrected metadata-only text without reading the provider configuration or reserving usage', async () => {
    mocks.rpc.mockResolvedValueOnce({data:{ title:'Guia', body:'`x` e 42.' }, error:null});
    await runTranslationJob({...job, payload:{...job.payload, copy:true}}, source);
    expect(mocks.config).not.toHaveBeenCalled();
    expect(mocks.reserve).not.toHaveBeenCalled();
    expect(mocks.generate).not.toHaveBeenCalled();
    expect(mocks.rpc).toHaveBeenLastCalledWith('finish_translation_job', expect.objectContaining({
      p_title:'Guia',p_body:'`x` e 42.',p_slug:'public-slug',p_tags:['tag'] }));
  });

  it('does not contact the provider on an expired lease or exhausted budget', async () => {
    mocks.rpc.mockResolvedValueOnce({ data:null, error:{ message:'STALE_LEASE' } });
    await runTranslationJob(job,source);
    expect(mocks.reserve).not.toHaveBeenCalled();
    mocks.reserve.mockRejectedValueOnce(new Error('BUDGET_EXCEEDED'));
    await expect(runTranslationJob(job,source)).rejects.toThrow('BUDGET_EXCEEDED');
    expect(mocks.generate).not.toHaveBeenCalled();
  });

  it.each([{ title:' ' }, { title:'x'.repeat(1001) }, { body:'ZXQ1QXZ e ZXQ0QXZ.' }, { body:'ZXQ0QXZ e 42.' },
    { body:'ZXQ0QXZ ZXQ0QXZ e ZXQ1QXZ.' }, { extra:'invented' }])('settles usage and does not persist invalid output %j', async (override) => {
    mocks.generate.mockResolvedValueOnce({ text:JSON.stringify({title:'Guia',body:'ZXQ0QXZ e ZXQ1QXZ.',...override}),
      usageMetadata:{promptTokenCount:11,candidatesTokenCount:12} });
    await runTranslationJob(job,source);
    expect(mocks.generate).toHaveBeenCalledTimes(1);
    expect(mocks.settle).toHaveBeenCalledWith('reservation',BigInt(20),expect.objectContaining({ inputTokens:11 }));
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
    expect(mocks.finish).toHaveBeenCalledWith(job,{status:'failed',errorCode:'AI_TRANSLATION_FAILED',retry:false});
  });

  it('reserves for the exact protected request before calling Gemini', async () => {
    mocks.generate.mockResolvedValueOnce({ text: JSON.stringify({ title: 'Guia', body: 'ZXQ0QXZ e ZXQ1QXZ.' }),
      usageMetadata: { promptTokenCount: 11, candidatesTokenCount: 12 } });
    await runTranslationJob(job, source);
    const request = mocks.generate.mock.calls[0][0];
    expect(request.contents).toBe(JSON.stringify({ title: 'Guide', body: 'ZXQ0QXZ and ZXQ1QXZ.' }));
    expect(mocks.estimate.mock.calls[0][1]).toBe(JSON.stringify({
      contents: request.contents, systemInstruction: request.config.systemInstruction,
    }));
    expect(mocks.reserve.mock.invocationCallOrder[0]).toBeLessThan(mocks.generate.mock.invocationCallOrder[0]);
  });

  it('fails on a local token collision without reserving or settling usage', async () => {
    await runTranslationJob(job, { ...source, body: 'Reserved marker ZXQ0QXZ.' });
    expect(mocks.reserve).not.toHaveBeenCalled();
    expect(mocks.settle).not.toHaveBeenCalled();
    expect(mocks.generate).not.toHaveBeenCalled();
    expect(mocks.finish).toHaveBeenCalledWith(job, { status: 'failed', errorCode: 'TRANSLATION_INTEGRITY' });
  });

  it('settles a completed provider call before reporting persistence conflict', async () => {
    mocks.rpc.mockResolvedValueOnce({data:null,error:null}).mockResolvedValueOnce({error:{ message:'CONFLICT' }});
    mocks.generate.mockResolvedValueOnce({ text:JSON.stringify({title:'Guia',body:'ZXQ0QXZ e ZXQ1QXZ.'}),
      usageMetadata:{promptTokenCount:11,candidatesTokenCount:12} });
    await runTranslationJob(job,source);
    expect(mocks.settle.mock.invocationCallOrder[0]).toBeLessThan(mocks.rpc.mock.invocationCallOrder[1]);
    expect(mocks.finish).toHaveBeenCalledWith(job,{status:'failed',errorCode:'CONFLICT'});
  });

  it('records uncertainty and delegates bounded retries on provider timeout', async () => {
    mocks.generate.mockRejectedValueOnce(new DOMException('timeout','TimeoutError'));
    await runTranslationJob(job,source);
    expect(mocks.generate).toHaveBeenCalledTimes(1);
    expect(mocks.settle).toHaveBeenCalledWith('reservation',null);
    expect(mocks.finish).toHaveBeenCalledWith(job,{status:'failed',errorCode:'AI_TEMPORARY',retry:true});
  });
});
