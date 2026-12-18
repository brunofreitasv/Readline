import { expect, test } from 'vitest';
import { coherentReviewSnapshot } from '@/features/ai/editorial-snapshot';

const finding = { id: 'one', jobId: 'latest', quote: 'A literal claim.', phase: 'factual' as const };
const job = { id: 'latest', status: 'succeeded' as const };
const detail = { job, findings: [finding, { ...finding, id: 'old-item', jobId: 'old' }] };
const preview = { review: job, findings: [{ id: finding.id, quote: finding.quote, phase: finding.phase }] };

test('only the full exact latest job/state/finding set can authorize the publication UI', () => {
  expect(coherentReviewSnapshot(detail, preview)).toBe(true);
  expect(coherentReviewSnapshot({ ...detail, job: { ...job, id: 'old' } }, preview)).toBe(false);
  expect(coherentReviewSnapshot({ ...detail, job: { ...job, status: 'running' } }, preview)).toBe(false);
  expect(coherentReviewSnapshot({ job, findings: [] }, preview)).toBe(false);
  expect(coherentReviewSnapshot(detail, { ...preview, findings: [] })).toBe(false);
  expect(coherentReviewSnapshot({ job, findings: [finding, finding] }, preview)).toBe(false);
  expect(coherentReviewSnapshot({ job, findings: [{ ...finding, phase: 'editorial' }] }, preview)).toBe(false);
  expect(coherentReviewSnapshot({ job, findings: [{ ...finding, quote: 'different quote' }] }, preview)).toBe(false);
});

test('matching no-review reads are valid, but a failed read cannot count as no review', () => {
  const none = { review: null, findings: [] };
  expect(coherentReviewSnapshot({ job: null, findings: [{ ...finding, jobId: null }] }, none)).toBe(true);
  expect(coherentReviewSnapshot(null, none)).toBe(false);
  expect(coherentReviewSnapshot({ job: null, findings: [] }, null)).toBe(false);
});

test('requires identical inherited acknowledgments even before a fresh job', () => {
  const inherited = { id: 'inherited', quote: 'Historical fact.', phase: 'factual' as const, sourceRevisionId: 'previous', contextChanged: true };
  const detail = { job: null, findings: [], continuity: [{ ...inherited, outcome: 'challenged' as const }] };
  expect(coherentReviewSnapshot(detail, { review: null, findings: [inherited] })).toBe(true);
  expect(coherentReviewSnapshot(detail, { review: null, findings: [] })).toBe(false);
  expect(coherentReviewSnapshot(detail, { review: null, findings: [{...inherited,contextChanged:false}] })).toBe(false);
});
test('requires matching editorial and factual attempts even when their findings match', () => {
  const editorial = { jobId: 'old', status: 'completed' as const, generation: 1 };
  const factual = { jobId: 'latest', status: 'failed' as const, generation: 2 };
  const phases = { editorial, factual };
  const next = { ...preview, phases: { editorial, factual: { ...factual, generation: 3 } } };
  expect(coherentReviewSnapshot({ ...detail, phases }, { ...preview, phases })).toBe(true);
  expect(coherentReviewSnapshot({ ...detail, phases }, next)).toBe(false);
});
