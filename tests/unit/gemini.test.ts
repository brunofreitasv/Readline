import { describe, expect, it } from 'vitest';
import { assessCommunity } from '../../src/features/ai/gemini';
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

