import { expect,it } from 'vitest';
import { mkdtempSync,rmSync,readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { adjudicate, parseOptions, scaffold } from '../../evals/cli';
import { grade } from '../../evals/grade';
import { scenarioSchema } from '../../evals/schema';
it('creates exactly one valid fixture without overwriting or accepting traversal',()=>{
  const root = mkdtempSync(join(tmpdir(),'readline-eval-'));
  try {
    expect(()=>scaffold(root,'summary','../unsafe')).toThrow();
    const file = scaffold(root,'summary','my-case');
    const c = scenarioSchema.parse(JSON.parse(readFileSync(file,'utf8')));
    expect(c.id).toBe('my-case');
    expect(()=>scaffold(root,'summary','my-case')).toThrow('CASE_ALREADY_EXISTS');
  } finally { rmSync(root,{recursive:true,force:true}); }
});
it('rejects invalid repeats and network flags in offline mode',()=>{
  expect(()=>parseOptions(['--repeat','0'])).toThrow();
  expect(()=>parseOptions(['--live-search'])).toThrow();
  expect(()=>parseOptions(['--mode','live','--live-search','--case','one'])).not.toThrow();
});
it('binds human decisions to the exact output and rubric',()=>{
  const c = scenarioSchema.parse({version:1,id:'test-grade',stage:'review',locale:'pt',family:'demo',split:'tuning',severity:'normal',
    input:{title:'Teste',body:'Texto.'},replay:{editorial:'[]'},checks:[{kind:'no-findings'}],
    rubric:[{id:'voz',question:'Preservou a voz?'}]});
  const output = {findings:[]};
  const first = grade(c,output);
  expect(first.status).toBe('PENDING');
  const grades = [{fingerprint:first.fingerprint,decisions:{voz:'PASS' as const}}];
  expect(grade(c,output,grades).status).toBe('PASS');
  expect(grade({...c,rubric:[{id:'voz',question:'Preservou o sentido?'}]},output,grades).status).toBe('PENDING');
  expect(grade(c,{...output,editedBody:'changed'},grades).status).toBe('PENDING');
});

it('adjudicates a saved pending result without running the provider or overriding objective failures',()=>{
  const fingerprint = 'a'.repeat(64);
  const row = {id:'sample',stage:'review',split:'tuning',severity:'normal',index:1,latencyMs:0,estimatedUsd:0,
    inputTokens:0,outputTokens:0,searchRequests:0,unknownUsage:0,status:'PENDING',outputFingerprint:fingerprint,
    reasons:['human-pending:voice','human-pending:useful']} as const;
  const one = [{fingerprint,decisions:{voice:'PASS' as const}}];
  expect(adjudicate([{...row,reasons:[...row.reasons]}],one)[0]).toMatchObject({status:'PENDING',reasons:['human-pending:useful']});
  expect(adjudicate([{...row,reasons:[...row.reasons]}],[{fingerprint,decisions:{voice:'PASS',useful:'PASS'}}])[0].status).toBe('PASS');
  const fail = {...row,status:'FAIL' as const,reasons:['check-1:finding']};
  expect(adjudicate([fail],one)[0]).toEqual(fail);
});
