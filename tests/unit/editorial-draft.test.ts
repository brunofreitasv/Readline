import { describe, expect, it } from 'vitest';
import { planEditorialDraft, renderEditorialDraft } from '@/features/ai/editorial-draft';

describe('automatic editorial draft', () => {
  it('merges overlapping quotes that independently change distinct words and reverts that region as one hunk', () => {
    const body = '# Título\n\nUm erro continua estranho.\n\nFrase longa demais.';
    const edits = [
      { id: 'b', quote: 'erro continua estranho.', suggestion: 'erro continua confuso.' },
      { id: 'a', quote: 'Um erro continua', suggestion: 'Um lapso continua' },
      { id: 'c', quote: 'longa demais', suggestion: 'longa' },
    ];
    const result = planEditorialDraft(body, edits);
    expect(result.body).toBe('# Título\n\nUm lapso continua confuso.\n\nFrase longa.');
    expect(result.hunks).toHaveLength(2);
    expect(result.deferredIds).toEqual([]);
    expect(renderEditorialDraft(body, result.hunks, [result.hunks[0].id]))
      .toBe('# Título\n\nUm erro continua estranho.\n\nFrase longa.');
    expect(renderEditorialDraft(body, result.hunks, result.hunks.map(hunk => hunk.id))).toBe(body);
    expect(planEditorialDraft(body, [...edits].reverse())).toEqual(result);
  });

  it('applies one replacement when proposals disagree, accepts duplicates and defers the incompatible finding', () => {
    const result = planEditorialDraft('O artigo é ruim.', [
      { id: 'c', quote: 'ruim', suggestion: 'longo' },
      { id: 'b', quote: 'ruim.', suggestion: 'confuso.' },
      { id: 'a', quote: 'ruim', suggestion: 'confuso' },
    ]);
    expect(result.body).toBe('O artigo é confuso.');
    expect(result.hunks).toHaveLength(1);
    expect(result.deferredIds).toEqual(['c']);
  });

  it('does not auto-apply an ambiguous quote, a missing quote, an unchanged suggestion, or an over-limit replacement', () => {
    const body = 'curto repetido e repetido. ' + 'x'.repeat(99_970);
    expect(planEditorialDraft(body, [
      { id: 'a', quote: 'repetido', suggestion: 'novo' },
      { id: 'b', quote: 'ausente', suggestion: 'novo' },
      { id: 'c', quote: 'curto', suggestion: 'curto' },
      { id: 'd', quote: 'curto', suggestion: 'longo demais para caber' },
    ])).toEqual({ body, hunks: [], deferredIds: ['a', 'b', 'c', 'd'] });
  });

  it('protects numbers, code, and web addresses even when a quote is only part of the token', () => {
    const body = 'Use 35 MB no `node app`. [Referência](https://example.test/ref).\n\n~~~js\nlet n = foo();\n~~~~\n\nFim tosco.';
    const result = planEditorialDraft(body, [
      { id: 'a', quote: '35', suggestion: '30' },
      { id: 'b', quote: '5 MB', suggestion: '4 MB' },
      { id: 'c', quote: 'node app', suggestion: 'node other' },
      { id: 'd', quote: 'example.test', suggestion: 'other.test' },
      { id: 'e', quote: 'foo()', suggestion: 'bar()' },
      { id: 'f', quote: 'tosco', suggestion: 'abrupto' },
    ]);
    expect(result.body).toBe(body.replace('tosco', 'abrupto'));
    expect(result.deferredIds).toEqual(['a', 'b', 'c', 'd', 'e']);
  });

  it('replays insertion and deletion independently without offset drift and rejects a stale base', () => {
    const body = 'A ideia segue. Frase inútil.\n';
    const { hunks, ...plan } = planEditorialDraft(body, [
      { id: 'a', quote: 'A ideia', suggestion: 'A nova ideia' },
      { id: 'b', quote: 'Frase inútil.', suggestion: '' },
    ]);
    expect(plan.body).toBe('A nova ideia segue. \n');
    expect(renderEditorialDraft(body, hunks, new Set(['a']))).toBe('A ideia segue. \n');
    expect(renderEditorialDraft(body, hunks, new Set(['b']))).toBe('A nova ideia segue. Frase inútil.\n');
    expect(() => renderEditorialDraft('A ideia segue. Frase útil.\n', hunks, new Set(['b']))).toThrow('STALE_EDITORIAL_DRAFT');
  });
});
