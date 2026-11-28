import { describe, expect, it } from 'vitest';
import { replaceFindingQuote } from '../../src/features/ai/review';

describe('review suggestions', () => {
  it('replaces only the exact selected source passage', () => {
    expect(replaceFindingQuote('Before. Old claim. After.', 'Old claim.', 'Refined claim.'))
      .toBe('Before. Refined claim. After.');
  });

  it('rejects an ambiguous quote', () => {
    expect(() => replaceFindingQuote('old old', 'old', 'new')).toThrow('AMBIGUOUS_QUOTE');
  });
});
