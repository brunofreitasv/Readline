import { defaultEditorialPrompt, editorialPromptVariants } from '@/features/ai/gemini';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { GeminiOutputError } from '@/features/ai/gemini';
import { socialPromptVariants } from '@/features/distribution/social-prompt';
import { previewValidation } from '@/features/distribution/preview';
import { BudgetExceeded, EvalBudget } from './budget';
import { grade, graderVersion, gradesSchema, type HumanGrade } from './grade';
import { liveConfig, liveLookup, liveTransport } from './live';
import { replayTransport, ReplayMismatch } from './replay';
import { compare, exitStatus, hash, statuses, summarize, unstableCases, type Attempt } from './report';
import { idSchema, loadSelection, scenarioSchema, stages, type Scenario } from './schema';
import { InvalidEdit, runStage } from './stages';

const help = `Readline editorial evals (no Studio or database)
  npm run eval -- [--mode replay|live] [--case ID] [--stage STAGE] [--family ID] [--split tuning|holdout]
                  [--smoke] [--include-negative] [--repeat 1..20] [--report NAME] [--json]
                  [--editorial-prompt baseline|two-looks|two-looks-context] [--social-prompt baseline|profiles] [--max-usd 0.05] [--env-file PATH] [--live-search] [--grades NAME] [--capture NAME]
  npm run eval:case -- --stage review|suggestions|facts|summary --id ID [--locale pt|en]
  npm run eval -- --baseline NAME --candidate NAME
  npm run eval -- --adjudicate NAME --grades NAME --report NAME
Exit: 0 all pass; 1 quality failure; 2 incomplete, error or invalid configuration.
Use --smoke for offline objective checks. Full runs may need human grading.`;

const files = {options:{mode:{type:'string'},case:{type:'string'},stage:{type:'string'},family:{type:'string'},
  split:{type:'string'},repeat:{type:'string'},report:{type:'string'},grades:{type:'string'},capture:{type:'string'},
  baseline:{type:'string'},candidate:{type:'string'},adjudicate:{type:'string'},'env-file':{type:'string'},'max-usd':{type:'string'},'live-search':{type:'boolean'},
  'editorial-prompt':{type:'string'},'social-prompt':{type:'string'},'include-negative':{type:'boolean'},smoke:{type:'boolean'},json:{type:'boolean'},help:{type:'boolean'}}} as const;
export function parseOptions(args:string[]) {
  const {values:v} = parseArgs({args, ...files});
  for (const field of ['case','family','report','grades','capture','baseline','candidate','adjudicate'] as const) {
    if (v[field]!==undefined) idSchema.parse(v[field]);
  }
  if (v.baseline || v.candidate) {
    if (!v.baseline || !v.candidate || Object.keys(v).some(k=>!['baseline','candidate','json'].includes(k))) throw new Error('INVALID_COMPARISON_OPTIONS');
  }
  if (v.adjudicate && (!v.grades || !v.report || Object.keys(v).some(k=>!['adjudicate','grades','report','json'].includes(k)))) {
    throw new Error('INVALID_ADJUDICATION_OPTIONS');
  }
  const mode = z.enum(['replay','live']).parse(v.mode ?? 'replay');
  const stage = z.enum(stages).optional().parse(v.stage);
  const split = z.enum(['tuning','holdout']).optional().parse(v.split);
  const repeat = v.repeat ?? '1';
  if (!/^(?:[1-9]|1\d|20)$/.test(repeat)) throw new Error('INVALID_REPEAT');
  if (mode==='replay' && (v['live-search'] || v['max-usd']!==undefined || v['env-file']!==undefined)) throw new Error('LIVE_OPTIONS_REQUIRE_LIVE_MODE');
  if (v['live-search'] && !v.case) throw new Error('LIVE_SEARCH_REQUIRES_EXPLICIT_CASE');
  if (v.smoke && (mode!=='replay' || v['include-negative'])) throw new Error('SMOKE_IS_OFFLINE_POSITIVE_ONLY');
  if (v.capture && v.capture===v.report) throw new Error('CAPTURE_REPORT_MUST_DIFFER');
  return {...v, mode,stage,split,repeat:Number(repeat),'editorial-prompt':z.enum(editorialPromptVariants).parse(v['editorial-prompt'] ?? defaultEditorialPrompt),
    'social-prompt':z.enum(socialPromptVariants).parse(v['social-prompt'] ?? 'profiles')};
}
function localFile(root:string, id:string) {
  return join(root,idSchema.parse(id)+'.json');
}
export function scaffold(root:string,stage:Scenario['stage'],id:string,locale:Scenario['locale']='pt') {
  const file = localFile(root,id);
  const pt = locale==='pt';
  const title = pt ? 'Um teste de documentação' : 'A documentation test';
  const body = pt ? 'Comparei dois exemplos e documentei como cada um funciona.' : 'I compared two examples and documented how each works.';
  let seed:Pick<Scenario,'input'|'replay'|'checks'>;
  if (stage==='summary') seed = {input:{title,body,canonicalUrl:`https://example.com/${pt?'pt/artigos':'en/articles'}/${id}`,service:'twitter'},
    replay:{summary:JSON.stringify([{channelId:'eval-channel',hook:pt?'Dois exemplos, lado a lado':'Two examples, side by side',summary:body}])},
    checks:[{kind:'canonical-link'}]};
  else if (stage==='facts') seed = {input:{title,body,factMode:'extraction'},replay:{claims:'[]'},checks:[{kind:'no-findings'}]};
  else seed = {input:{title,body},replay:{editorial:'[]'},checks:[{kind:'no-findings'}]};
  const parsed = scenarioSchema.parse({version:1,id,stage,locale,family:id,split:'tuning',severity:'normal',...seed});
  mkdirSync(root,{recursive:true});
  try { writeFileSync(file,JSON.stringify(parsed,null,2)+'\n',{flag:'wx'}); }
  catch (e) { if (errorCode(e)==='EEXIST') throw new Error('CASE_ALREADY_EXISTS'); throw e; }
  return file;
}
const errorCode = (e:unknown) => typeof e==='object' && e!==null && 'code' in e ? e.code : undefined;
const knownConfig = /^(?:LIVE_|SEARCH_CONFIG|GEMINI_|INVALID_EVAL_|SMOKE_|DUPLICATE_CASE$|NO_CASES_SELECTED$|FAMILY_SPLIT_LEAK$|CASE_ALREADY_EXISTS$|INCOMPARABLE_REPORTS$|CAPTURE_REPORT_|INVALID_CASE_FILE:|LOCAL_FILE_ALREADY_EXISTS$|INVALID_REPEAT$|INVALID_COMPARISON_OPTIONS$|INVALID_ADJUDICATION_OPTIONS$)/;
const jsonRead = (file:string):unknown => JSON.parse(readFileSync(file,'utf8'));
const emit = (text:string) => process.stdout.write(text+'\n');
function resolveCases(root:string) {
  return readdirSync(root,{withFileTypes:true}).filter(entry=>entry.isFile() && entry.name.endsWith('.json')).sort((a,b)=>a.name.localeCompare(b.name))
    .map(({name})=>{
      try {
        const c = scenarioSchema.parse(jsonRead(join(root,name)));
        if (c.id+'.json'!==name) throw new Error();
        return c;
      } catch { throw new Error('INVALID_CASE_FILE:'+ (idSchema.safeParse(name.slice(0,-5)).success ? name : '[invalid filename]')); }
    });
}
function exclusiveJson(root:string, name:string, value:unknown) {
  mkdirSync(root,{recursive:true,mode:0o700});
  writeFileSync(localFile(root,name),JSON.stringify(value,null,2)+'\n',{mode:0o600,flag:'wx'});
}
const zero = () => ({estimatedUsd:0,inputTokens:0,outputTokens:0,searchRequests:0,unknownUsage:0});
function classify(e:unknown):{status:Attempt['status']; reasons:string[]} {
  if (e instanceof BudgetExceeded) return {status:'NOT RUN',reasons:['BUDGET_EXHAUSTED']};
  if (e instanceof ReplayMismatch) return {status:'ERROR',reasons:[e.message]};
  if (e instanceof InvalidEdit) return {status:'FAIL',reasons:[e.message]};
  if (e instanceof GeminiOutputError) return {status:'FAIL',reasons:[e.message==='INVALID_PREVIEW'
    ? 'INVALID_PREVIEW:'+previewValidation(e.cause).reason : 'AI_REVIEW_OUTPUT_INVALID']};
  const status = typeof e==='object' && e!==null && 'status' in e ? e.status : undefined;
  const reason = status===401 || status===403 ? 'PROVIDER_AUTH' : status===429 ? 'PROVIDER_RATE_LIMIT'
    : e instanceof Error && ['AbortError','TimeoutError'].includes(e.name) ? 'PROVIDER_TIMEOUT'
    : e instanceof Error && ['AI_USAGE_MISSING','AI_USAGE_INVALID'].includes(e.message) ? e.message : 'PROVIDER_OR_RUNNER_ERROR';
  return {status:'ERROR',reasons:[reason]};
}
const attemptSchema = z.object({
  id:idSchema,stage:z.enum(stages),split:z.enum(['tuning','holdout']),severity:z.enum(['normal','critical']),index:z.int().positive(),
  status:z.enum(statuses),reasons:z.array(z.string()),latencyMs:z.number().nonnegative(),estimatedUsd:z.number().nonnegative(),
  inputTokens:z.int().nonnegative(),outputTokens:z.int().nonnegative(),searchRequests:z.int().nonnegative(),unknownUsage:z.int().nonnegative(),
  editorialCoverage:z.object({expected:z.int().positive(),detected:z.int().nonnegative(),unexpected:z.int().nonnegative()}).optional(),
  outputFingerprint:z.string().regex(/^[a-f0-9]{64}$/).optional(),modelVersions:z.array(z.string()).optional(),
  retrieval:z.object({queries:z.int(),sources:z.int(),skipped:z.int(),expectedSourcesFound:z.int(),expectedSourcesMissing:z.int()}).optional(),
});
const rateSchema = z.object({inputUsdPerMillion:z.number(),outputUsdPerMillion:z.number(),searchUsdPerRequest:z.number()});
const reportSchema = z.object({version:z.literal(1),mode:z.enum(['live','replay']),sources:z.enum(['live-tavily','frozen']),
  editorialPrompt:z.enum(editorialPromptVariants).optional(),socialPrompt:z.enum(socialPromptVariants).optional(),repeat:z.int().positive(),asOf:z.iso.datetime(),model:z.string(),rates:rateSchema.nullable(),capUsd:z.number().nullable(),
  commit:z.string().nullable(),promptAndPipelineFingerprint:z.string(),gradeInputFingerprint:z.string(),graderVersion:z.string(),
  configurationFingerprint:z.string(),fingerprint:z.string(),budgetOverrun:z.boolean(),attempts:z.array(attemptSchema).min(1)});
const reportMetrics = (attempts:Attempt[])=>({totals:summarize(attempts),
  byStage:Object.fromEntries(stages.map(s=>[s,summarize(attempts.filter(a=>a.stage===s))])),
  bySplit:Object.fromEntries(['tuning','holdout'].map(s=>[s,summarize(attempts.filter(a=>a.split===s))])),
  unstable:unstableCases(attempts)});
export function adjudicate(attempts:Attempt[], grades:HumanGrade[]):Attempt[] {
  const byFingerprint = new Map(grades.map(row=>[row.fingerprint,row.decisions]));
  return attempts.map(row=>{
    if (row.status!=='PENDING' || !row.outputFingerprint) return row;
    const decisions = byFingerprint.get(row.outputFingerprint);
    if (!decisions || !row.reasons.length || row.reasons.some(reason=>!reason.startsWith('human-pending:'))) return row;
    const reasons = row.reasons.flatMap(reason=>{
      const id=reason.slice('human-pending:'.length);
      return decisions[id]==='FAIL' ? ['human-fail:'+id] : decisions[id]==='PASS' ? [] : [reason];
    });
    const status = reasons.some(r=>r.startsWith('human-fail:')) ? 'FAIL' : reasons.length ? 'PENDING' : 'PASS';
    return {...row,reasons,status};
  });
}

export async function runCli(args:string[],command:'run'|'case',cwd=process.cwd()):Promise<number> {
  const root = join(cwd,'evals','cases');
  const output = join(cwd,'evals','.local');
  try {
    if (command==='case') {
      const {values:v} = parseArgs({args,options:{stage:{type:'string'},id:{type:'string'},locale:{type:'string'},help:{type:'boolean'}}});
      if (v.help) { emit(help); return 0; }
      scaffold(root,z.enum(stages).parse(v.stage),idSchema.parse(v.id),z.enum(['pt','en']).parse(v.locale ?? 'pt'));
      emit('Created evals/cases/'+v.id+'.json. Replace the sample with a labeled public or synthetic regression.');
      return 0;
    }
    const o = parseOptions(args);
    if (o.help) { emit(help); return 0; }
    if (o.baseline && o.candidate) {
      const baseline = reportSchema.parse(jsonRead(localFile(output,o.baseline)));
      const candidate = reportSchema.parse(jsonRead(localFile(output,o.candidate)));
      const editorialChanged = Boolean(baseline.editorialPrompt && candidate.editorialPrompt && baseline.editorialPrompt!==candidate.editorialPrompt);
      const socialChanged = Boolean(baseline.socialPrompt && candidate.socialPrompt && baseline.socialPrompt!==candidate.socialPrompt);
      if ((editorialChanged && socialChanged) || ((editorialChanged || socialChanged)
        && (baseline.configurationFingerprint!==candidate.configurationFingerprint
          || baseline.promptAndPipelineFingerprint!==candidate.promptAndPipelineFingerprint
          || baseline.gradeInputFingerprint!==candidate.gradeInputFingerprint))) throw new Error('INCOMPARABLE_REPORTS');
      const result = compare(baseline,candidate);
      emit(JSON.stringify(result,null,2));
      return result.incomplete.length || baseline.budgetOverrun || candidate.budgetOverrun
        || [...baseline.attempts,...candidate.attempts].some(row=>row.unknownUsage>0) ? 2
        : candidate.attempts.some(row=>row.status==='FAIL') ? 1 : 0;
    }
    if (o.adjudicate && o.grades && o.report) {
      const saved = reportSchema.parse(jsonRead(localFile(output,o.adjudicate)));
      const grades = gradesSchema.parse(jsonRead(localFile(output,o.grades)));
      const attempts=adjudicate(saved.attempts,grades);
      const report={...saved,gradeInputFingerprint:hash([saved.gradeInputFingerprint,grades]),attempts,...reportMetrics(attempts)};
      exclusiveJson(output,o.report,report);
      emit(JSON.stringify(o.json ? report : report.totals,null,2));
      return saved.budgetOverrun ? 2 : exitStatus(attempts);
    }
    const allCases = resolveCases(root);
    loadSelection(allCases,{includeNegative:true});
    const cases = loadSelection(o.smoke ? allCases.filter(c=>!c.rubric) : allCases,
      {id:o.case,stage:o.stage,split:o.split,family:o.family,includeNegative:o['include-negative']});
    const search = o['live-search']===true;
    if (search && (cases.length!==1 || !cases[0].input.liveSearch || cases[0].input.factMode!=='combined')) {
      throw new Error('LIVE_SEARCH_CASE_NOT_APPROVED');
    }
    if ([o.report,o.capture].some(name=>name && existsSync(localFile(output,name)))) {
      throw new Error('LOCAL_FILE_ALREADY_EXISTS');
    }
    if (o['env-file']) process.loadEnvFile(o['env-file']);
    const config = o.mode==='live' ? liveConfig(o['max-usd'],search) : undefined;
    const budget = config ? new EvalBudget(config.maxUsd,config.rates) : undefined;
    const send = config && budget ? liveTransport(config,budget) : undefined;
    const lookup = search && config && budget ? liveLookup(config,budget) : undefined;
    const grades = o.grades ? gradesSchema.parse(jsonRead(localFile(output,o.grades))) : [];
    const attempts:Attempt[] = [];
    const captures:unknown[] = [];
    let exhausted = false;
    for (const c of cases) for (let index=1;index<=o.repeat;index++) {
      const start = performance.now();
      const before = budget?.snapshot() ?? zero();
      const replay = o.mode==='replay' ? replayTransport(c) : undefined;
      const models = new Set<string>();
      const raw:string[] = [];
      const base = {id:c.id,stage:c.stage,split:c.split,severity:c.severity,index};
      let result:Pick<Attempt,'status'|'reasons'|'outputFingerprint'|'editorialCoverage'>;
      let retrieval;
      let callStarted = false;
      try {
        if (exhausted) throw new BudgetExceeded();
        const evaluated = await runStage(c,async request=>{
          callStarted = true;
          const answer = await (send ?? replay!.generate)(request);
          if (answer.modelVersion && /^[\w./-]{1,100}$/.test(answer.modelVersion)) models.add(answer.modelVersion);
          if (o.capture) raw.push(answer.text ?? '');
          return answer;
        },config?.model,lookup,o['editorial-prompt'],o['social-prompt']);
        replay?.verify();
        retrieval = evaluated.retrieval;
        const graded = grade(c,evaluated,grades);
        result = {status:graded.status,reasons:graded.reasons,outputFingerprint:graded.fingerprint,editorialCoverage:graded.editorialCoverage};
        if (o.capture) captures.push({fingerprint:graded.fingerprint,rubric:c.rubric ?? [],output:evaluated,raw});
      } catch (e) {
        if (e instanceof BudgetExceeded) exhausted=true;
        result=classify(e);
        if (o.capture && raw.length) captures.push({fingerprint:hash([c.id,index,raw]),error:result.reasons,raw});
      }
      const after = budget?.snapshot() ?? zero();
      if (result.status==='NOT RUN' && callStarted && (after.inputTokens!==before.inputTokens
        || after.unknownUsage!==before.unknownUsage || after.searchRequests!==before.searchRequests)) {
        result={status:'ERROR',reasons:['BUDGET_EXHAUSTED_MID_CASE']};
      }
      attempts.push({...base,...result,latencyMs:Math.round(performance.now()-start),
        estimatedUsd:after.estimatedUsd-before.estimatedUsd,inputTokens:after.inputTokens-before.inputTokens,
        outputTokens:after.outputTokens-before.outputTokens,searchRequests:after.searchRequests-before.searchRequests,
        unknownUsage:after.unknownUsage-before.unknownUsage,modelVersions:[...models],...(retrieval ? {retrieval} : {})});
    }
    let commit:string|null = null;
    try { commit=execFileSync('git',['rev-parse','HEAD'],{cwd,stdio:['ignore','pipe','ignore'],encoding:'utf8'}).trim(); } catch {}
    const stageSources = ['src/features/ai/gemini.ts','src/features/ai/review.ts','src/features/ai/editorial-protection.ts','src/features/ai/editorial-draft.ts','src/features/distribution/preview.ts','src/features/distribution/copy-validation.ts','src/features/distribution/social-prompt.ts','evals/stages.ts'];
    const gradingSources = ['evals/schema.ts','evals/grade.ts','evals/report.ts'];
    const digest = (paths:string[])=>hash(paths.map(p=>readFileSync(join(cwd,p),'utf8')));
    const comparable = cases.map(c=>{
      if (o.mode==='replay') return c;
      const fixture: Partial<Scenario> = {...c};
      delete fixture.replay;
      return fixture;
    });
    const report = {version:1,mode:o.mode,sources:search?'live-tavily':'frozen',repeat:o.repeat,asOf:new Date().toISOString(),
      editorialPrompt:o['editorial-prompt'],socialPrompt:o['social-prompt'],model:config?.model ?? 'replay',rates:config?.rates ?? null,capUsd:config?.maxUsd ?? null,commit,
      promptAndPipelineFingerprint:digest(stageSources),graderVersion,gradeInputFingerprint:hash(grades),
      configurationFingerprint:hash([config?.model,config?.rates,config?.maxUsd,search]),
      budgetOverrun:Boolean(config && budget && budget.snapshot().estimatedUsd>config.maxUsd),
      fingerprint:hash([o.mode,search,o.repeat,digest(gradingSources),comparable]),attempts,...reportMetrics(attempts)};
    if (o.report) exclusiveJson(output,o.report,report);
    if (o.capture) exclusiveJson(output,o.capture,{version:1,captures});
    if (o.json) emit(JSON.stringify(report,null,2));
    else {
      emit(search ? 'LIVE — Gemini + Tavily' : o.mode==='live' ? 'LIVE — Gemini, frozen evidence' : 'REPLAY — contract checks, not model quality');
      attempts.forEach(r=>emit(`${r.status.padEnd(7)} ${r.id} #${r.index}${r.reasons.length ? ' · '+r.reasons.join(', ') : ''}`));
      const t=report.totals;
      const percent=(n:number|null)=>n===null?'n/a':(n*100).toFixed(1)+'%';
      emit(`PASS ${t.pass} | FAIL ${t.fail} | ERROR ${t.error} | PENDING ${t.pending} | NOT RUN ${t.notRun} | pass rate ${percent(t.passRate)} | completion ${percent(t.completion)} | coverage ${percent(t.coverage)}`);
      emit(`Estimated USD ${t.estimatedUsd.toFixed(6)} | USD/pass ${t.costPerPass?.toFixed(6) ?? 'n/a'} | unknown usage ${t.unknownUsage} | ${t.totalLatencyMs}ms`);
      if (t.editorialCoverage) emit(`Editorial defects: ${t.editorialCoverage.detected}/${t.editorialCoverage.expected} | unexpected edits: ${t.editorialCoverage.unexpected}`);
      if (report.budgetOverrun) emit('BUDGET_OVERRUN: observed estimate exceeded the local cap.');
      if (t.unknownUsage) emit('Usage incomplete: the estimate includes reservations for unknown usage.');
      if (report.unstable.length) emit('Unstable: '+report.unstable.join(', '));
    }
    return report.budgetOverrun ? 2 : exitStatus(attempts);
  } catch (e) {
    const reason=e instanceof Error && knownConfig.test(e.message) ? e.message
      : errorCode(e)==='EEXIST' ? 'LOCAL_FILE_ALREADY_EXISTS' : 'INVALID_OPTIONS_OR_LOCAL_FILE';
    process.stderr.write(reason+'\n');
    return 2;
  }
}
