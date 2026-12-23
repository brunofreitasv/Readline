import { expect, it } from 'vitest';
import { inspectReviewSourceHints, reviewOptions, researchHints } from '@/features/ai/review-source-hints';
import { parseFactualClaims, assessFactualClaim } from '@/features/ai/review';

it('normalizes only explicit public phrases and plain HTTPS URLs into bounded hints', () => {
  const options = reviewOptions({ sources: '  Git history public docs  \nhttps://git-scm.com/book/en/v2/Getting-Started-A-Short-History-of-Git\n', recheck: true });
  expect(options).toMatchObject({ recheck:true, sources:['Git history public docs', 'https://git-scm.com/book/en/v2/Getting-Started-A-Short-History-of-Git'] });
  expect(researchHints(options)[1]).toMatchObject({ id:'author_source_2', domain:'git-scm.com', exactUrl:options.sources[1] });
});

it.each(['http://docs.example.com/','https://localhost:5443/token','https://127.0.0.1/docs',
  'https://api.internal/docs','https://user:password@example.com/docs','https://example.com/docs?token=private',
  'https://example.com/docs#private','Bearer super-secret-value','email@example.com','a\nb\nc\nd','api.internal','127.0.0.1','website https://example.com/'])('rejects unsafe or unbounded hints: %s', (sources) => {
  expect(() => reviewOptions({ sources, recheck:false })).toThrow('INVALID_REVIEW_OPTIONS');
});

it('selects only known author IDs or fixed public topics, never provider-authored searches', () => {
  const hints = researchHints(reviewOptions({ sources:'Git history public docs', recheck:false }));
  const result = parseFactualClaims('Git surgiu em 2015. Linux surgiu em 2020. PostgreSQL existe.', [
    {quote:'Git surgiu em 2015.',searchTopic:'author_source_1'},
    {quote:'Linux surgiu em 2020.',searchTopic:'attacker-controlled query'},
    {quote:'PostgreSQL existe.',searchTopic:'author_source_2'},
  ], 'pt', hints);
  expect(result.map(c => [c.searchHint ?? null, c.searchQuery ?? null])).toEqual([['author_source_1',null],[null,null],[null,null]]);
});

it('suggests a factual correction only with referenced literal contrary evidence', () => {
  const [claim] = parseFactualClaims('Git surgiu em 2015.', [{quote:'Git surgiu em 2015.',searchTopic:'git_history'}], 'pt');
  const excerpt = 'Git was created in 2005 by the Linux community.';
  const sources = [{url:'https://git-scm.com/book', title:'Git history',consultedAt:'2026-12-17T00:00:00Z',excerpt,supportId:'1'}];
  const answer = {explanation:'A fonte indica 2005.', references:[{id:'1',relation:'challenges',excerpt}],
    correction:{text:'Git surgiu em 2005.',supportIds:['1']}};
  expect(assessFactualClaim(claim, answer, sources, 'pt').suggestion).toBe('Git surgiu em 2005.');
  expect(assessFactualClaim(claim, {...answer, correction:{...answer.correction,text:'Git surgiu em 2019.'}}, sources, 'pt').suggestion).toBeNull();
  expect(assessFactualClaim(claim, {...answer, correction:{...answer.correction,supportIds:['2']}}, sources, 'pt').suggestion).toBeNull();
  expect(assessFactualClaim(claim, {...answer, references:[{...answer.references[0],excerpt:'Not a literal excerpt from the returned source.'}]}, sources, 'pt').suggestion).toBeNull();
  expect(assessFactualClaim(claim, {...answer, references:[{...answer.references[0],relation:'supports'}]}, sources, 'pt').suggestion).toBeNull();
});

it('locates an invalid or repeated source without echoing its contents', () => {
  expect(inspectReviewSourceHints('Git history\n\nhttp://git-scm.com/docs')).toEqual({ count: 2, issue: 'line', line: 3 });
  expect(inspectReviewSourceHints('Git history\n Git history ')).toEqual({ count: 2, issue: 'line', line: 2 });
  expect(inspectReviewSourceHints('a\nb\nc\nd')).toEqual({ count: 4, issue: 'limit' });
  expect(inspectReviewSourceHints('Git history\nhttps://git-scm.com/docs')).toEqual({ count: 2, issue: null });
});
