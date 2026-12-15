import { describe, expect, it } from 'vitest';
import { applyEditorialEdits, parseEditorialSuggestions, parseFactualClaims, assessFactualClaim, reviewPhaseStatuses } from '@/features/ai/review';

describe('revision-bound review', () => {
  it('applies exact selected replacements, including deletion, without moving other spans', () => {
    expect(applyEditorialEdits('😀 First. Second. Last.', [
      { quote: 'Second. ', suggestion: '' }, { quote: 'First.', suggestion: 'Updated first.' },
    ])).toBe('😀 Updated first. Last.');
  });

  it.each([
    ['aaaa', [{ quote: 'aaa', suggestion: 'new' }], 'AMBIGUOUS_QUOTE'],
    ['foo bar', [{ quote: 'foo ', suggestion: 'x' }, { quote: ' bar', suggestion: 'y' }], 'OVERLAPPING_SPANS'],
    ['foo', [{ quote: 'foo', suggestion: 'foo' }], 'NO_CHANGE'],
  ] as const)('rejects invalid edits in %s', (body, edits, error) => {
    expect(() => applyEditorialEdits(body, edits)).toThrow(error);
  });

  it('ignores nonliteral, repeated, no-op, and tool instructions from editorial JSON', () => {
    const entry = { editorialCategory: 'clarity', suggestion: 'Rewrite.', explanation: 'Clearer.', action: 'publish' };
    const suggestions = parseEditorialSuggestions('Real. repeat repeat', [
      { ...entry, quote: 'Real.' }, { ...entry, quote: 'repeat' }, { ...entry, quote: 'invented' },
      { ...entry, quote: 'Real.', suggestion: 'Real.' },
    ]);
    expect(suggestions).toMatchObject([{ phase: 'editorial', editorialCategory: 'clarity', outcome: 'suggestion', quote: 'Real.' }]);
    expect(suggestions).toHaveLength(1);
    expect(suggestions[0]).not.toHaveProperty('action');
    expect(() => parseEditorialSuggestions('Real.', { action: 'publish' })).toThrow();
  });

  it('emits only fixed public search phrases: arbitrary terms, URLs and instructions never leave the server', () => {
    expect(parseFactualClaims('Specific private implementation. Public verification. An opinion.', [
      { quote: 'Specific private implementation.', explanation: 'Concrete.', searchTopic: 'databases', searchQuery: 'corp @person token' },
      { quote: 'Public verification.', explanation: 'Concrete.', searchTopic: 'https://private.example' },
      { quote: 'An opinion.', explanation: 'Opinion.', searchTopic: null, category: 'opinion' },
    ]).map(f => [f.quote, f.searchQuery])).toEqual([
      ['Specific private implementation.', 'database transactions isolation official documentation'],
      ['Public verification.', undefined],
    ]);
  });

  it('derives mixed or insufficient evidence only from exact returned excerpts and IDs', () => {
    const [claim] = parseFactualClaims('A factual assertion.', [{ quote: 'A factual assertion.', explanation: 'Check.', searchTopic: 'databases' }]);
    const sources = [
      { url: 'https://example.org/1', title: 'One', supportId: '1', excerpt: 'This is the exact evidence for the given test.', consultedAt: '2026-12-15T00:00:00Z' },
      { url: 'https://example.org/2', title: 'Two', supportId: '2', excerpt: 'This is a contradiction for the given test.', consultedAt: '2026-12-15T00:00:00Z' },
    ];
    const refs = [
      { id: '1', relation: 'supports', excerpt: sources[0].excerpt },
      { id: '2', relation: 'challenges', excerpt: sources[1].excerpt },
    ];
    const answer = { explanation: 'comparison', references: refs, status: 'supported', url: 'https://injected.example' };
    expect(assessFactualClaim(claim, answer, sources)).toMatchObject({
      outcome: 'mixed', suggestion: null, evidence: [{ url: sources[0].url }, { url: sources[1].url }],
    });
    expect(assessFactualClaim(claim, { ...answer, references: refs.slice(0, 1) }, sources).outcome).toBe('insufficient');
    expect(assessFactualClaim(claim, { ...answer, references: [refs[0], { id: '2', relation: 'irrelevant', excerpt: null }] }, sources).outcome).toBe('supported');
    expect(assessFactualClaim(claim, { ...answer, references: [{ id: '1', relation: 'irrelevant', excerpt: null }, refs[1]] }, sources).outcome).toBe('challenged');
    expect(assessFactualClaim(claim, answer, sources).evidence[0].provenance).toBe('tavily_snippet');
    for (const suspect of [{ ...refs[1], id: '9' }, { ...refs[1], excerpt: sources[1].excerpt + ' ' }]) {
      expect(assessFactualClaim(claim, { ...answer, references: [refs[0], suspect] }, sources))
        .toMatchObject({ outcome: 'insufficient', evidence: [] });
    }
  });

  it.each([' '.repeat(20), '!?'.repeat(10), '\u200b'.repeat(20)])('does not treat a content-free exact excerpt as evidence', excerpt => {
    const [claim] = parseFactualClaims('Relevant claim.', [{ quote: 'Relevant claim.', explanation: 'Secret and unverifiable model text.', searchTopic: 'databases' }]);
    const result = assessFactualClaim(claim, { explanation: 'Fabricated proof', references: [{ id: '1', relation: 'supports', excerpt }] },
      [{ url: 'https://example.org/doc', title: 'Doc', supportId: '1', excerpt: 'Start ' + excerpt + ' End', consultedAt: '2026-12-15T00:00:00Z' }]);
    expect(result).toMatchObject({ outcome: 'insufficient', evidence: [] });
    expect(result.explanation).not.toMatch(/Fabricated proof|unverifiable model text/);
  });

  it('maps vetted public aliases to claim-relevant queries without forwarding invented or private terms', () => {
    const claims = parseFactualClaims('.NET 8 option. Spec Kit tool. Private identifiers.', [
      { quote: '.NET 8 option.', explanation: 'check', searchTopic: 'dotnet8_configureawait', searchQuery: 'internal-secret' },
      { quote: 'Spec Kit tool.', explanation: 'check', searchTopic: 'spec_kit_swe_bench' },
      { quote: 'Private identifiers.', explanation: 'untrusted claim summary', searchTopic: 'my-company-secret' },
    ]);
    expect(claims.map(f => f.searchQuery)).toEqual([
      'site:learn.microsoft.com .NET 8 Task.ConfigureAwait ConfigureAwaitOptions',
      'GitHub Spec Kit SWE-bench coding agents benchmark published evaluation',
      undefined,
    ]);
    expect(claims[2].explanation).not.toContain('untrusted');
  });

  it('distinguishes disabled, unavailable, active, and failed factual work', () => {
    expect(reviewPhaseStatuses(null, false, false)).toEqual({ editorialStatus: 'disabled', factualStatus: 'disabled', active: false });
    expect(reviewPhaseStatuses(null, true, false)).toEqual({ editorialStatus: 'not_started', factualStatus: 'unavailable', active: false });
    expect(reviewPhaseStatuses({ status: 'queued', checkpoint: { version: 2, editorialStatus: 'completed', factualStatus: 'pending' } }, true, true))
      .toEqual({ editorialStatus: 'completed', factualStatus: 'pending', active: true });
    expect(reviewPhaseStatuses({ status: 'failed', checkpoint: { version: 2, editorialStatus: 'completed', factualStatus: 'pending' } }, true, true))
      .toEqual({ editorialStatus: 'completed', factualStatus: 'failed', active: false });
  });
});
