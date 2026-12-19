import { describe, expect, it } from 'vitest';
import { visibleText } from '../../src/lib/markdown';
import { replaceFindingQuote, reviewEditPreview } from '../../src/features/ai/review';

describe('review suggestions', () => {
  it('replaces only the exact selected source passage', () => {
    expect(replaceFindingQuote('Before. Old claim. After.', 'Old claim.', 'Refined claim.'))
      .toBe('Before. Refined claim. After.');
  });

  it('rejects an ambiguous quote', () => {
    expect(() => replaceFindingQuote('old old', 'old', 'new')).toThrow('AMBIGUOUS_QUOTE');
  });
});

it('refuses to apply a factual correction with repeated source text', () => {
  const finding = { quote: 'O Git foi criado em 2015', suggestion: 'O Git foi criado em 2005',
    phase: 'factual', outcome: 'challenged', evidence: [{relation:'challenges', provenance:'tavily_snippet'}] } as const;
  const ambiguous = reviewEditPreview('O Git foi criado em 2015. O Git foi criado em 2015.', finding);
  expect(ambiguous.canApply).toBe(false);
});

it('compares the visible title and text while preserving block and repetition changes', async () => {
  expect(await visibleText('Git', '**bem** bem\n\n[Git](https://git-scm.com)')).toBe(
    await visibleText('Git', '*bem* bem\n\nGit'));
  expect(await visibleText('Git', 'bem bem')).not.toBe(await visibleText('Git', 'bem'));
  expect(await visibleText('Git', 'bem\n\nbem')).not.toBe(await visibleText('Git', 'bem bem'));
  expect(await visibleText('Git', 'bem')).not.toBe(await visibleText('Outra', 'bem'));
  expect(await visibleText('Git', '```sh\na  b\n```')).not.toBe(await visibleText('Git', '```sh\na b\n```'));
});
