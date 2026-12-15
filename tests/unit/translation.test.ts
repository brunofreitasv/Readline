import { describe, expect, it } from 'vitest';

import { isTranslationCurrent, protectTranslationText, restoreTranslationText, TranslationError } from '../../src/features/translations/integrity';

describe('translation integrity', () => {
  it('preserves fenced code blocks and Markdown link destinations', () => {
    const source = 'Texto [guia](https://example.com/docs)\n\n```ts\nconst x = 1;\n```';
    const protectedText = protectTranslationText(source);
    const translated = protectedText.text.replace('Texto', 'Text').replace('[guia]', '[guide]');
    const restored = restoreTranslationText(translated, protectedText);
    expect([...restored.matchAll(/```[\s\S]*?```/g)].map(([block]) => block))
      .toEqual([...source.matchAll(/```[\s\S]*?```/g)].map(([block]) => block));
    expect([...restored.matchAll(/\]\(([^)]+)\)/g)].map(([, destination]) => destination))
      .toEqual([...source.matchAll(/\]\(([^)]+)\)/g)].map(([, destination]) => destination));
  });

  it('rejects missing or duplicated protection tokens', () => {
    const protectedText = protectTranslationText('[site](https://example.com)');
    expect(() => restoreTranslationText('translated link', protectedText)).toThrow(TranslationError);
    expect(() => restoreTranslationText(`one ${protectedText.text} two ${protectedText.text}`, protectedText)).toThrow('TRANSLATION_INTEGRITY');
  });

  it('requires opposite language, same article and the exact original revision in either direction', () => {
    const common = { articleId: 'a', title: '', slug: '', body: '', tags: [], hash: '', createdAt: '' };
    const en = { ...common, locale: 'en' as const, id: 'en-1', sourceRevisionId: null };
    const pt = { ...common, locale: 'pt' as const, id: 'pt-1', sourceRevisionId: null };
    const ptTarget = { ...pt, sourceRevisionId: en.id };
    expect(isTranslationCurrent(ptTarget, en)).toBe(true);
    expect(isTranslationCurrent({ ...en, sourceRevisionId: pt.id }, pt)).toBe(true);
    expect(isTranslationCurrent({ ...ptTarget, articleId: 'other' }, en)).toBe(false);
    expect(isTranslationCurrent(ptTarget, { ...en, id: 'en-2' })).toBe(false);
    expect(isTranslationCurrent({ ...ptTarget, locale: 'en' }, en)).toBe(false);
    expect(isTranslationCurrent(pt, en)).toBe(false);
  });

  it('rejects reordered link destinations', () => {
    const protectedText = protectTranslationText('[A](https://example.com/a) [B](https://example.com/b)');
    expect(() => restoreTranslationText('[A](ZXQ1QXZ) [B](ZXQ0QXZ)', protectedText)).toThrow('TRANSLATION_INTEGRITY');
  });

  it('protects nested fences, reference links and URLs with parentheses', () => {
    const source = [
      'Veja [guia](https://example.com/caso_(a)) e [outro][doc].',
      '', '[doc]: https://example.com/referencia', '', '- Exemplo:', '',
      '  ````js', '  console.log("$&");', '  ````',
    ].join('\n');
    const protectedText = protectTranslationText(source);
    expect(protectedText.text).not.toMatch(/https:|console\.log/);
    const translated = protectedText.text.replace('Veja', 'See').replace('[guia]', '[guide]');
    expect(restoreTranslationText(translated, protectedText)).toBe(source.replace('Veja', 'See').replace('[guia]', '[guide]'));
  });

  it('rejects indentation changes that would change the parsed code', () => {
    const protectedText = protectTranslationText('  ```js\n  const x = 1;\n  ```');
    expect(() => restoreTranslationText(protectedText.text.slice(1), protectedText)).toThrow('TRANSLATION_INTEGRITY');
  });
});
