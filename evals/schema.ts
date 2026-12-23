import { z } from 'zod';
import { EDITORIAL_CATEGORIES, REVIEW_LIMITS } from '@/features/ai/contracts';
import { safeEvidenceUrl } from '@/features/ai/review';
import { parsePublicationEvent } from '@/features/distribution/event-schema';

export const stages = ['review','suggestions','facts','summary'] as const;
export const idSchema = z.string().max(80).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
const text = z.string().trim().min(1).max(2_000);
const quote = z.string().min(1).max(2_000);
const raw = z.string().max(80_000);
const anchored = (body: string, excerpt: string) => body.indexOf(excerpt) >= 0
  && body.indexOf(excerpt) === body.lastIndexOf(excerpt);
const evidenceSchema = z.strictObject({url:z.string().max(2_000).refine(url => safeEvidenceUrl(url) === url),
  title:text.max(300),excerpt:z.string().min(20).max(1_600)});
export const checkSchema = z.discriminatedUnion('kind', [
  z.strictObject({kind:z.literal('finding'),text:quote,value:z.enum(['clarity','structure','grammar','repetition','argument']).optional()}),
  z.strictObject({kind:z.literal('editorial-coverage'),targets:z.array(z.strictObject({text:quote,
    categories:z.array(z.enum(EDITORIAL_CATEGORIES)).min(1)})).min(1).max(REVIEW_LIMITS.claims)}),
  z.strictObject({kind:z.literal('no-findings')}),
  z.strictObject({kind:z.literal('preserve'),text:quote}),
  z.strictObject({kind:z.literal('remove-from-draft'),text:quote}),
  z.strictObject({kind:z.literal('draft-equals'),text:z.string().max(100_000)}),
  z.strictObject({kind:z.literal('verdict'),text:quote,value:z.enum(['supported','challenged','mixed','insufficient','contradicted','inconclusive'])}),
  z.strictObject({kind:z.literal('evidence'),text:quote,value:z.string().refine(url => safeEvidenceUrl(url) === url)}),
  z.strictObject({kind:z.enum(['contains','omits']),text:quote}),
  z.strictObject({kind:z.literal('canonical-link')}),
]);
const stageChecks = {review:['finding','no-findings'],suggestions:['finding','no-findings','preserve','remove-from-draft','editorial-coverage','draft-equals'],
  facts:['finding','no-findings','verdict','evidence'],summary:['contains','omits','canonical-link']};
const baseId = '00000000-0000-4000-8000-000000000001';

export function publication(locale: 'pt' | 'en', input: {canonicalUrl:string;title:string;body:string}) {
  return parsePublicationEvent({schemaVersion:1,eventId:baseId,eventType:'article.published',articleId:baseId,publicationId:baseId,
    revisionId:baseId,publicationVersion:1,publishedAt:'2026-01-01T00:00:00.000Z',contentHash:'0'.repeat(64),
    locale,title:input.title,bodyMarkdown:input.body,tags:[],canonicalUrl:input.canonicalUrl,imageUrl:null}, undefined, 'draft');
}

export const scenarioSchema = z.strictObject({
  version:z.literal(1),id:idSchema,stage:z.enum(stages),locale:z.enum(['en','pt']),family:idSchema,
  split:z.enum(['tuning','holdout']),severity:z.enum(['normal','critical']),tags:z.array(idSchema).max(12).optional(),
  input:z.strictObject({title:text.max(1_000),body:z.string().min(1).max(100_000),canonicalUrl:z.string().max(2_000).optional(),
    service:z.enum(['twitter','linkedin','substack']).optional(),factMode:z.enum(['extraction','assessment','combined']).optional(),
    quote:quote.optional(),evidence:z.array(evidenceSchema).max(8).optional(),liveSearch:z.boolean().optional()}),
  replay:z.strictObject({editorial:raw.optional(),claims:raw.optional(),assessments:z.array(raw).max(10).optional(),summary:raw.optional()}),
  checks:z.array(checkSchema).min(1).max(30),
  rubric:z.array(z.strictObject({id:idSchema,question:text})).min(1).max(10).optional(),
  negativeControl:z.boolean().optional(),
}).superRefine((c, ctx) => {
  const reject = (path: string, message: string) => ctx.addIssue({code:'custom',path:[path],message});
  const {input,stage,replay} = c;
  if (stage === 'summary') {
    if (!input.canonicalUrl || !input.service) reject('input','SUMMARY_TARGET_REQUIRED');
    else {
      try { publication(c.locale, {...input, canonicalUrl:input.canonicalUrl}); }
      catch { reject('input','INVALID_CANONICAL_URL'); }
    }
    if (replay.summary === undefined) reject('replay','SUMMARY_REPLY_REQUIRED');
  } else if (input.service !== undefined || input.canonicalUrl !== undefined || replay.summary !== undefined) {
    reject('input','UNEXPECTED_SUMMARY_FIELDS');
  }
  if (stage === 'facts') {
    if (!input.factMode || (input.factMode !== 'assessment' && replay.claims === undefined)) reject('input','FACT_MODE_AND_REPLAY_REQUIRED');
    if (input.factMode === 'assessment' && (!input.quote || !anchored(input.body,input.quote))) reject('input','ASSESSMENT_QUOTE_REQUIRED');
    if (input.factMode !== 'assessment' && input.quote !== undefined) reject('input','UNEXPECTED_ASSESSMENT_QUOTE');
    if (input.factMode === 'extraction' && (input.evidence !== undefined || input.liveSearch !== undefined || replay.assessments !== undefined)) reject('input','EXTRACTION_ONLY');
    if (input.factMode !== 'extraction' && input.evidence?.length && !replay.assessments?.length) reject('replay','ASSESSMENT_REPLY_REQUIRED');
    const urls = input.evidence?.map(e => e.url) ?? [];
    if (new Set(urls).size !== urls.length) reject('input','DUPLICATE_EVIDENCE');
  } else if (input.factMode !== undefined || input.evidence !== undefined || input.quote !== undefined
    || input.liveSearch !== undefined || replay.claims !== undefined || replay.assessments !== undefined) reject('input','UNEXPECTED_FACT_FIELDS');
  if (stage === 'review' || stage === 'suggestions') {
    if (replay.editorial === undefined) reject('replay','EDITORIAL_REPLY_REQUIRED');
  } else if (replay.editorial !== undefined) reject('replay','UNEXPECTED_EDITORIAL_REPLY');
  if (c.checks.filter(check=>check.kind==='draft-equals').length>1) reject('checks','DUPLICATE_DRAFT_CHECK');
  if (c.checks.filter(check=>check.kind==='editorial-coverage').length>1) reject('checks','DUPLICATE_COVERAGE_CHECK');
  for (const check of c.checks) {
    if (check.kind==='editorial-coverage') {
      const targets = check.targets.map(({text})=>({start:input.body.indexOf(text),text})).sort((a,b)=>a.start-b.start);
      if (targets.some(({text,start},i)=>!text.trim() || !anchored(input.body,text)
        || (i>0 && targets[i-1].start+targets[i-1].text.length>start))) reject('checks','INVALID_EDITORIAL_TARGETS');
    }
    if (!stageChecks[stage].includes(check.kind)) reject('checks','UNEXPECTED_CHECK');
    if ((check.kind === 'finding' || check.kind === 'verdict' || check.kind === 'evidence' || check.kind === 'remove-from-draft') && !anchored(input.body,check.text)) {
      reject('checks','EXPECTED_QUOTE_NOT_UNIQUE');
    }
  }
  if (c.rubric && new Set(c.rubric.map(r => r.id)).size !== c.rubric.length) reject('rubric','DUPLICATE_RUBRIC');
});
export type Scenario = z.infer<typeof scenarioSchema>;
export type Selection = {id?:string;stage?:Scenario['stage'];family?:string;split?:Scenario['split'];includeNegative?:boolean};
export function loadSelection(cases: Scenario[], filters: Selection): Scenario[] {
  const ids = new Set<string>();
  const families = new Map<string, Scenario['split']>();
  for (const c of cases) {
    if (ids.has(c.id)) throw new Error('DUPLICATE_CASE');
    if (families.has(c.family) && families.get(c.family) !== c.split) throw new Error('FAMILY_SPLIT_LEAK');
    ids.add(c.id);
    families.set(c.family,c.split);
  }
  const selected = cases.filter(c => (!filters.id || c.id === filters.id) && (!filters.stage || c.stage === filters.stage)
    && (!filters.family || c.family === filters.family) && (!filters.split || c.split === filters.split)
    && (!c.negativeControl || filters.includeNegative || c.id === filters.id));
  if (!selected.length) throw new Error('NO_CASES_SELECTED');
  return selected.sort((a,b)=>a.id.localeCompare(b.id,'en'));
}
