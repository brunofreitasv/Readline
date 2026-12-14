import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AiConfig } from '@/features/ai/budget';
import type { ContentTranslationRequest } from '@/features/translations/content-contracts';
import { translateContent } from '@/features/translations/content-ai';
import { runContentTranslationJob } from '@/features/translations/content-worker';
import type { ContentLeasedJob } from '@/features/jobs/types';

const { generate, rpc, finish } = vi.hoisted(() => ({ generate: vi.fn(), rpc: vi.fn(), finish: vi.fn() }));
vi.mock('@google/genai', () => ({ GoogleGenAI: class { models = { generateContent: generate }; } }));
vi.mock('@/lib/supabase/admin', () => ({ createAdminClient: () => ({ rpc }) }));
vi.mock('@/features/jobs/queue', () => ({ finishJobStep: finish }));

const config: AiConfig = { model: 'gemini-3-flash', apiKey: 'fake', monthly: BigInt(999999), inputPerMillion: BigInt(1000000),
  outputPerMillion: BigInt(1000000), searchPerRequest: BigInt(1000000) };
const identity: ContentTranslationRequest<'identity'> = { id: 'request', ownerId: 'owner', subject: 'identity', sourceLocale: 'pt',
  sourceVersion: 2, expectedDraftRevision: 9, source: { slogan: 'Futuro da engenharia' }, invalidatedAt: null, result: null };
const resume: ContentTranslationRequest<'resume'> = { ...identity, result: null, subject: 'resume', sourceLocale: 'en', source: {
  summary: 'I build C# systems at Acme Labs.\nI manage [tools](https://example.test/path).',
  experience: [
    { organization: 'Acme Labs', role: 'Lead engineer', start: '2021-03', highlights: ['Led systems', 'Mentored developers'] },
    { organization: 'Acme Labs', role: 'Engineer', start: '2019-06', end: '2021-02', highlights: [] },
  ],
  education: [{ institution: 'Example College', qualification: 'Computer science', end: '2019-04' }],
  skills: [{ label: 'Languages', skills: ['C#', 'SQL'] }, { label: 'Languages', skills: ['C#', 'SQL'] }],
} };
const job: ContentLeasedJob = { id: 'job', ownerId: identity.ownerId, revisionId: null, contentRequestId: identity.id, kind: 'content_translation',
  status: 'running', attempts: 1, leaseToken: 'lease', payload: {}, checkpoint: {}, errorCode: null, createdAt: '', updatedAt: '' };
const reply = (fields: unknown) => ({ text: JSON.stringify(fields), usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 2 } });
const run = () => runContentTranslationJob(job);
function workerRequests(source: unknown = identity.source) {
  rpc.mockImplementation(async (name: string) => name === 'check_content_translation_job'
    ? { data: { id: identity.id, owner_id: identity.ownerId, subject: identity.subject, source_locale: identity.sourceLocale,
      source_version: 2, expected_draft_revision: 9, source, invalidated_at: null, result: null }, error: null }
    : { data: 'reservation', error: null });
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv('GEMINI_API_KEY', config.apiKey);
  vi.stubEnv('GEMINI_MODEL', config.model);
  vi.stubEnv('AI_MONTHLY_BUDGET_MICROUSD', String(config.monthly));
  vi.stubEnv('AI_INPUT_MICROUSD_PER_MILLION', String(config.inputPerMillion));
  vi.stubEnv('AI_OUTPUT_MICROUSD_PER_MILLION', String(config.outputPerMillion));
  vi.stubEnv('AI_SEARCH_MICROUSD_PER_REQUEST', String(config.searchPerRequest));
});

describe('structured translations', () => {
  it('translates by position without sending or altering invariant data', async () => {
    generate.mockImplementationOnce(async ({ contents, config: options }) => {
      expect(options.systemInstruction).toContain('English into clear Portuguese');
      for (const invariant of ['Acme Labs','Example College','2021-03','2019-04','example.test','C#','SQL','request','owner']) {
        expect(contents).not.toContain(invariant);
      }
      const fields: {path: string; text: string}[] = JSON.parse(contents);
      return reply(fields.map(({ path, text }) => ({ path, text: text.replace('engineer', 'engenheiro').replace('Languages', 'Linguagens') })));
    });
    const { target, usage } = await translateContent(resume, config, AbortSignal.timeout(1000));
    expect(target).toEqual({ ...resume.source, experience: [{ ...resume.source.experience[0], role: 'Lead engenheiro' }, resume.source.experience[1]],
      skills: resume.source.skills.map((group) => ({ ...group, label: 'Linguagens' })) });
    expect(usage.searchRequests).toBe(0);
    expect(generate).toHaveBeenCalledTimes(1);
  });

  it('translates uppercase ordinary prose while preserving a real opaque acronym', async () => {
    generate.mockImplementationOnce(async ({ contents }) => {
      const [{ path, text }] = JSON.parse(contents);
      expect(text).toContain('FUTURO DA ENGENHARIA');
      expect(text).not.toContain('SQL');
      return reply([{ path, text: text.replace('FUTURO DA ENGENHARIA', 'FUTURE OF ENGINEERING') }]);
    });
    const {target} = await translateContent({ ...identity, source: { slogan: 'FUTURO DA ENGENHARIA SQL' } }, config, AbortSignal.timeout(1000));
    expect(generate).toHaveBeenCalledTimes(1);
    expect(target.slogan).toBe('FUTURE OF ENGINEERING SQL');
  });

  it('copies an opaque acronym without a provider call', async () => {
    const { target } = await translateContent({ ...identity, source: { slogan: 'SQL' } }, config, AbortSignal.timeout(1000));
    expect(target.slogan).toBe('SQL');
    expect(generate).not.toHaveBeenCalled();
  });

  it.each(['extra', 'missing', 'duplicate', 'reordered', 'invalid-json', 'oversize', 'token', 'empty-filled', 'line-break', 'added-line-break'])('rejects %s output', async (mode) => {
    const original: ContentTranslationRequest<'profile'> = { ...identity, result: null, subject: 'profile', source: {
      title: mode === 'empty-filled' ? '' : 'Perfil SQL', bio: 'Texto inicial\nPróxima linha',
    }};
    generate.mockImplementationOnce(async ({ contents }) => {
      const fields = JSON.parse(contents);
      if (mode === 'extra') fields.push({ path: 'shared', text: 'bogus' });
      if (mode === 'missing') fields.pop();
      if (mode === 'duplicate') fields[1].path = fields[0].path;
      if (mode === 'reordered') fields.reverse();
      if (mode === 'invalid-json') return { ...reply([]), text: 'not JSON' };
      if (mode === 'oversize') fields[0].text = 'a'.repeat(50000);
      if (mode === 'token') fields[0].text = 'Profile NOSQL';
      if (mode === 'empty-filled') fields.push({ path: 'title', text: 'Invented' });
      if (mode === 'added-line-break') fields[1].text += '\nExtra line';
      if (mode === 'line-break') fields[1].text = fields[1].text.replace(/\r?\n|ZXQ\d+QXZ/g, ' ');
      return reply(fields);
    });
    await expect(translateContent(original, config, AbortSignal.timeout(1000))).rejects.toThrow('AI_TRANSLATION_FAILED');
  });
});

describe('structured job metering', () => {
  it.each(['', 'https://example.test/only', 'ZXQ0QXZ'])('does not reserve or call Gemini for local-only input %s', async (slogan) => {
    workerRequests({ slogan });
    await run();
    expect(generate).not.toHaveBeenCalled();
    expect(rpc.mock.calls.map(([name]) => name)).not.toContain('reserve_ai_usage');
  });

  it('does not call Gemini when the budget refuses a reservation', async () => {
    workerRequests();
    rpc.mockImplementationOnce(async () => ({ data: { id: identity.id, owner_id: identity.ownerId, subject: identity.subject, source_locale: 'pt',
      source_version: 2, expected_draft_revision: 9, source: identity.source, invalidated_at: null, result: null } }));
    rpc.mockResolvedValueOnce({ error: { message: 'BUDGET_EXCEEDED' } });
    await run();
    expect(generate).not.toHaveBeenCalled();
    expect(finish).toHaveBeenCalledWith(job, { status: 'failed', errorCode: 'BUDGET_EXCEEDED' });
  });

  it('meters the serialized provider input and settles actual usage before persisting', async () => {
    workerRequests();
    generate.mockResolvedValueOnce(reply([{ path: 'slogan', text: 'Future of engineering' }]));
    await run();
    expect(rpc.mock.calls.map(([name]) => name)).toEqual(['check_content_translation_job', 'reserve_ai_usage',
      'settle_metered_ai_usage', 'finish_content_translation_job']);
    const [input] = generate.mock.calls[0];
    expect(input.config.systemInstruction).toContain('Portuguese into clear English');
    expect(input.config.responseMimeType).toBe('application/json');
    expect(input.config.tools).toBeUndefined();
    expect(rpc.mock.calls[1][1].p_estimated_microusd).toBe(String(
      Buffer.byteLength(JSON.stringify({ contents: input.contents, systemInstruction: input.config.systemInstruction })) + 8192 + 16384));
    expect(rpc.mock.calls[2][1]).toMatchObject({ p_actual_microusd: '7', p_search_requests: 0 });
    expect(rpc.mock.calls[3][1].p_result).toEqual({ slogan: 'Future of engineering' });
  });
});
