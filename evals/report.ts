import { createHash } from 'node:crypto';
import type { Scenario } from './schema';

export const statuses = ['PASS','FAIL','ERROR','PENDING','NOT RUN'] as const;
export type EditorialCoverage = {expected:number;detected:number;unexpected:number};
export type Attempt = {
  id:string; stage:Scenario['stage']; split:Scenario['split']; severity:Scenario['severity']; index:number;
  status:typeof statuses[number]; reasons:string[]; latencyMs:number; estimatedUsd:number;
  inputTokens:number; outputTokens:number; searchRequests:number; unknownUsage:number;
  editorialCoverage?:EditorialCoverage;
  outputFingerprint?:string; modelVersions?:string[]; retrieval?:{queries:number;sources:number;skipped:number;expectedSourcesFound:number;expectedSourcesMissing:number};
};
export type ComparableReport = {fingerprint:string; attempts:Attempt[]};
export const hash = (value:unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const exitStatus = (rows:Attempt[]) => !rows.length || rows.some(r => r.unknownUsage>0 || !['PASS','FAIL'].includes(r.status))
  ? 2 : rows.some(r=>r.status==='FAIL') ? 1 : 0;
export function summarize(rows: Attempt[]) {
  const count = (status:Attempt['status']) => rows.filter(r=>r.status===status).length;
  const pass = count('PASS'), fail = count('FAIL'), error = count('ERROR'), pending = count('PENDING'), notRun = count('NOT RUN');
  const attempted = rows.length-notRun;
  const estimatedUsd = rows.reduce((sum,r)=>sum+r.estimatedUsd,0);
  const totalLatencyMs = rows.reduce((sum,r)=>sum+r.latencyMs,0);
  const checked = rows.flatMap(r=>r.editorialCoverage ? [r.editorialCoverage] : []);
  const editorialCoverage = checked.length ? checked.reduce((a,b)=>({expected:a.expected+b.expected,
    detected:a.detected+b.detected,unexpected:a.unexpected+b.unexpected}),{expected:0,detected:0,unexpected:0}) : null;
  return {editorialCoverage,pass,fail,error,pending,notRun,attempted,selected:rows.length,passRate:pass+fail ? pass/(pass+fail) : null,
    completion:attempted ? (pass+fail)/attempted : null, coverage:rows.length ? (pass+fail)/rows.length : null,
    estimatedUsd,totalLatencyMs,costPerPass:pass ? estimatedUsd/pass : null,
    inputTokens:rows.reduce((sum,r)=>sum+r.inputTokens,0),outputTokens:rows.reduce((sum,r)=>sum+r.outputTokens,0),
    searchRequests:rows.reduce((sum,r)=>sum+r.searchRequests,0),
    unknownUsage:rows.reduce((sum,r)=>sum+r.unknownUsage,0)};
}
export function unstableCases(rows: Attempt[]) {
  const states = new Map<string, Set<Attempt['status']>>();
  for (const row of rows) {
    const state = states.get(row.id) ?? new Set();
    state.add(row.status);
    states.set(row.id,state);
  }
  return [...states].filter(([,s])=>s.has('PASS') && s.has('FAIL')).map(([id])=>id).sort();
}
export function compare(baseline:ComparableReport,candidate:ComparableReport) {
  const key = (x:Attempt)=>JSON.stringify([x.id,x.stage,x.split,x.severity,x.index]);
  const previous = new Map(baseline.attempts.map(r=>[key(r),r]));
  const current = new Set(candidate.attempts.map(key));
  if (!current.size || !baseline.fingerprint || baseline.fingerprint !== candidate.fingerprint || current.size !== candidate.attempts.length
    || previous.size !== baseline.attempts.length || previous.size !== current.size || [...current].some(k=>!previous.has(k))) {
    throw new Error('INCOMPARABLE_REPORTS');
  }
  const flipped = (from:Attempt['status'], to:Attempt['status'], critical = false) => [...new Set(candidate.attempts
    .filter(r=>r.status===to && previous.get(key(r))?.status===from && (!critical || r.severity==='critical')).map(r=>r.id))].sort();
  const a=summarize(baseline.attempts), b=summarize(candidate.attempts);
  return { newlyPassing:flipped('FAIL','PASS'),newlyFailing:flipped('PASS','FAIL'),criticalRegressions:flipped('PASS','FAIL',true),
    unstable:unstableCases(candidate.attempts), baselineUnstable:unstableCases(baseline.attempts),
    incomplete:[...new Set([...baseline.attempts,...candidate.attempts].filter(r=>!['PASS','FAIL'].includes(r.status)).map(r=>r.id))].sort(),
    editorialCoverage:{baseline:a.editorialCoverage,candidate:b.editorialCoverage},
    deltaInputTokens:b.inputTokens-a.inputTokens,deltaOutputTokens:b.outputTokens-a.outputTokens,
    deltaUsd:b.estimatedUsd-a.estimatedUsd,deltaLatencyMs:b.totalLatencyMs-a.totalLatencyMs };
}
