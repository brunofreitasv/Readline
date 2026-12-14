import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AiConfig } from '@/features/ai/budget';
import type { Revision } from '@/features/articles/types';
import { prepareTranslationInput, translateRevision } from '@/features/translations/ai';

const { generateContent } = vi.hoisted(() => ({ generateContent: vi.fn() }));
vi.mock('@google/genai', () => ({
  GoogleGenAI: class { models = { generateContent }; },
}));

const source: Revision = {
  id: 'original', articleId: 'article', locale: 'en', title: 'Guide',
  slug: 'guide', body: 'Read the [guide](https://example.test/docs).', tags: ['sql'],
  hash: 'a'.repeat(64), sourceRevisionId: null, createdAt: '',
};
const config: AiConfig = { apiKey: 'synthetic', model: 'gemini-test', monthly: BigInt(100),
  inputPerMillion: BigInt(1), outputPerMillion: BigInt(1), searchPerRequest: BigInt(0) };

describe('article translation provider', () => {
  beforeEach(() => generateContent.mockReset());

  it.each([
    ['en', 'pt', 'English', 'Portuguese'], ['pt', 'en', 'Portuguese', 'English'],
  ] as const)('translates %s→%s once and derives provenance, slug and tags from the original',
    async (from, to, sourceLanguage, targetLanguage) => {
      generateContent.mockResolvedValueOnce({
        text: JSON.stringify({ title: 'Translated', body: 'Read the [manual](ZXQ0QXZ).' }),
        usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 20 },
      });
      const result = await translateRevision(prepareTranslationInput({ ...source, locale: from }), config, new AbortController().signal);
      expect(generateContent).toHaveBeenCalledTimes(1);
      expect(generateContent.mock.calls[0][0].config.systemInstruction)
        .toContain(`${sourceLanguage} article into clear ${targetLanguage}`);
      expect(generateContent.mock.calls[0][0].contents).not.toContain('https://example.test/docs');
      expect(result).toMatchObject({
        input: { locale: to, articleId: source.articleId, sourceRevisionId: source.id,
          slug: source.slug, tags: source.tags, body: 'Read the [manual](https://example.test/docs).' },
        usage: { inputTokens: 10, outputTokens: 20, searchRequests: 0 },
      });
    });

  it('rejects an unexpected provider field instead of accepting altered article metadata', async () => {
    generateContent.mockResolvedValueOnce({
      text: JSON.stringify({ title: 'Translated', body: 'Read the [manual](ZXQ0QXZ).', slug: 'invented' }),
      usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 20 },
    });
    await expect(translateRevision(prepareTranslationInput({ ...source, locale: 'pt' }), config, new AbortController().signal))
      .rejects.toMatchObject({ message: 'AI_TRANSLATION_FAILED', usage: { inputTokens: 10, outputTokens: 20 } });
    expect(generateContent).toHaveBeenCalledTimes(1);
  });
});
