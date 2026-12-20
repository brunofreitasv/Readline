import { describe, expect, it, vi } from 'vitest';
import { assessCommunity, GeminiProvider } from '../../src/features/ai/gemini';
import type { Evidence, Finding } from '../../src/features/ai/contracts';

const finding: Finding = {
  id: 'idea', quote: 'Peer review can help agent teams catch errors.', category: 'opinion',
  status: 'inconclusive', explanation: 'A proposal for review.', suggestion: null, evidence: [],
};
const sources: Evidence[] = [
  { supportId: '1', url: 'https://example.org/one', title: 'Team experience',
    consultedAt: '2026-11-26', excerpt: 'Independent review caught errors in our workflow.' },
  { supportId: '2', url: 'https://example.org/two', title: 'Alternative experience',
    consultedAt: '2026-11-26', excerpt: 'Reviewers repeated the same mistakes in our workflow.' },
];
const reference = (id: number, relation: string) => ({
  id: String(id), relation, excerpt: sources[id - 1].excerpt,
});

describe('community assessment', () => {
  it('keeps support and challenge visible when sources disagree', () => {
    const result = assessCommunity(finding, { explanation: 'Results differ.', suggestion: null,
      references: [reference(1, 'supports'), reference(2, 'challenges')] }, sources);
    expect(result).toMatchObject({ category: 'opinion', status: 'inconclusive',
      evidence: [{ relation: 'supports' }, { relation: 'challenges' }] });
  });

  it('unsupported_citation_inconclusive', () => {
    const result = assessCommunity(finding, { explanation: 'Alleged proof.', suggestion: 'Rewrite.',
      references: [{ id: '1', relation: 'supports', excerpt: 'This quotation was fabricated by the model.' }] }, sources);
    expect(result).toMatchObject({ status: 'inconclusive', evidence: [], suggestion: null });
  });

  it('ignores model output fields outside the review contract', () => {
    const result = assessCommunity(finding, { explanation: 'A team reports similar results.', suggestion: null,
      references: [reference(1, 'supports')], action: 'publish' }, sources);
    expect(result).toMatchObject({ status: 'supported', evidence: [{ url: sources[0].url }] });
    expect(result).not.toHaveProperty('action');
  });
});


describe('editorial Gemini response contract', () => {
  const revision = { ...finding, articleId: 'article', locale: 'pt' as const,
    title: 'Exemplo', slug: 'exemplo', body: 'Escrevi uma frase muito longa.',
    tags: [], hash: 'hash', sourceRevisionId: null, createdAt: '2026-12-20' };
  const usageMetadata = { promptTokenCount: 350, candidatesTokenCount: 111 };
  const edit = { quote: revision.body, editorialCategory: 'clarity',
    explanation: 'Dá para encurtar.', suggestion: 'Escrevi uma frase longa.' };

  it('requests an explicit output schema from Gemini matching the local editorial contract', async () => {
    const generate = vi.fn(async () => ({ text: JSON.stringify([edit]), usageMetadata }));
    const provider = new GeminiProvider('fixture-key', 'fixture-model', generate);
    const result = await provider.extractEditorial(revision, AbortSignal.timeout(500));
    expect(generate).toHaveBeenCalledWith(expect.objectContaining({ config: expect.objectContaining({
      responseMimeType: 'application/json',
      responseJsonSchema: expect.objectContaining({
        type: 'array', maxItems: 10, items: expect.objectContaining({
          required: ['quote', 'editorialCategory', 'explanation', 'suggestion'],
          properties: expect.objectContaining({ editorialCategory: {
            type: 'string', enum: ['clarity', 'structure', 'grammar', 'repetition', 'argument'],
          } }),
        }),
      }),
    }) }));
    expect(result.findings).toMatchObject([edit]);
  });

  it.each([['', 'empty'], ['{', 'invalid_json'], ['[{}]', 'invalid_shape']])(
    'records only a bounded reason for invalid editorial output %s without discarding usage', async (text, reason) => {
      const provider = new GeminiProvider('fixture-key', 'fixture-model', async () => ({ text, usageMetadata }));
      await expect(provider.extractEditorial(revision, AbortSignal.timeout(500))).rejects.toMatchObject({
        message: 'AI_REVIEW_OUTPUT_INVALID', reason, usage: { inputTokens: 350, outputTokens: 111 },
      });
    },
  );
});
