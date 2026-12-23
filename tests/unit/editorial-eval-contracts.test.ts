import { expect, it } from 'vitest';
import { loadSelection, scenarioSchema } from '../../evals/schema';
import { summarize, compare, exitStatus, type Attempt } from '../../evals/report';

const sample = { version:1, id:'one', stage:'review', locale:'en', family:'sample', split:'holdout', severity:'normal',
  input:{title:'Article',body:'A sentence.'}, replay:{editorial:'[]'}, checks:[{kind:'no-findings'}] };
it('rejects incompatible input, unsafe evidence, duplicate IDs or empty selections', () => {
  const parsed = scenarioSchema.parse(sample);
  expect(scenarioSchema.safeParse({...sample, input:{...sample.input, service:'twitter'}}).success).toBe(false);
  expect(scenarioSchema.safeParse({...sample, rubric:[]}).success).toBe(false);
  expect(loadSelection([parsed], {})).toHaveLength(1);
  expect(() => loadSelection([parsed,parsed], {})).toThrow('DUPLICATE_CASE');
  expect(() => loadSelection([parsed], {family:'missing'})).toThrow('NO_CASES_SELECTED');
});
const attempt = (status: Attempt['status'], index = 1): Attempt => ({
  id:'one', stage:'review', split:'holdout', severity:'critical', index, status, reasons:[], latencyMs:10, estimatedUsd:0.01,
  inputTokens:0,outputTokens:0,unknownUsage:0,searchRequests:0,
});
it('does not turn incomplete runs or empty denominators green', () => {
  expect(summarize([attempt('ERROR'),attempt('NOT RUN',2)])).toMatchObject({passRate:null, completion:0, notRun:1,costPerPass:null});
  expect(exitStatus([attempt('PASS'),attempt('PENDING',2)])).toBe(2);
  expect(exitStatus([attempt('PASS'),attempt('FAIL',2)])).toBe(1);
  expect(exitStatus([])).toBe(2);
});
it('shows critical regression and unstable attempts without best-of-N', () => {
  const a = { fingerprint:'same', attempts:[attempt('PASS'),attempt('PASS',2)] };
  const b = { fingerprint:'same', attempts:[attempt('PASS'),attempt('FAIL',2)] };
  expect(compare(a,b)).toMatchObject({criticalRegressions:['one'],unstable:['one'],newlyFailing:['one']});
  expect(() => compare(a,{...b,fingerprint:'different'})).toThrow('INCOMPARABLE_REPORTS');
});
