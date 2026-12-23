import { GeminiProvider, type GeminiTransport, type EditorialPromptVariant } from '@/features/ai/gemini';
import { parseFactualClaims } from '@/features/ai/review';
import { planEditorialDraft } from '@/features/ai/editorial-draft';
import type { Evidence, ReviewV2Finding } from '@/features/ai/contracts';
import type { Revision } from '@/features/articles/types';
import type { SocialPromptVariant } from '@/features/distribution/social-prompt';
import { generateDistributionPreview } from '@/features/distribution/preview';
import { publication, type Scenario } from './schema';

type SourceLookup = (query:string) => Promise<Evidence[]>;
export type StageResult = { findings: Omit<ReviewV2Finding,'id'>[]; copy?:string; editedBody?:string;
  retrieval?:{queries:number; sources:number; skipped:number; expectedSourcesFound:number; expectedSourcesMissing:number}; discardedFindings?:number };
type StrippedFinding = Omit<ReviewV2Finding,'id'>;
function withoutId(finding: ReviewV2Finding):StrippedFinding {
  const result:Partial<ReviewV2Finding>={...finding};
  delete result.id;
  return result as StrippedFinding;
}
export class InvalidEdit extends Error { constructor() { super('EDIT_APPLICATION_REJECTED'); } }
export async function runStage(c:Scenario, transport:GeminiTransport, model = 'replay', lookup?:SourceLookup, prompt?:EditorialPromptVariant, socialPrompt?:SocialPromptVariant): Promise<StageResult> {
  const signal = () => AbortSignal.timeout(30_000);
  if (c.stage==='summary') {
    const event = publication(c.locale, {...c.input,canonicalUrl:c.input.canonicalUrl!});
    const {copies} = await generateDistributionPreview(event,[{accountId:'eval-account',organizationId:'eval-org',channelId:'eval-channel',
      service:c.input.service!,generation:1,mode:'draft'}],signal(),{model,apiKey:'',monthly:BigInt(0),inputPerMillion:BigInt(0),
        outputPerMillion:BigInt(0),searchPerRequest:null}, transport, socialPrompt);
    return {findings:[],copy:copies[0].text};
  }
  let listedFindings = 0;
  const provider = new GeminiProvider('',model,async request=>{
    const answer = await transport(request);
    try {
      const parsed:unknown = JSON.parse(answer.text ?? '');
      if (Array.isArray(parsed)) listedFindings += parsed.length;
    } catch { /* The production parser owns the error and usage classification. */ }
    return answer;
  });
  const revision:Revision = {id:'eval-revision',articleId:'eval-article',locale:c.locale,title:c.input.title,slug:c.id,
    body:c.input.body,tags:[],hash:'',sourceRevisionId:null,createdAt:'2026-01-01T00:00:00.000Z'};
  if (c.stage==='review' || c.stage==='suggestions') {
    const {findings} = await provider.extractEditorial(revision,signal(),prompt);
    if (c.stage==='review') return {findings:findings.map(withoutId),discardedFindings:listedFindings-findings.length};
    try {
      const plan=planEditorialDraft(revision.body,findings.flatMap(f=>typeof f.suggestion==='string'
        ? [{id:f.id,quote:f.quote,suggestion:f.suggestion}] : []));
      const unapplied=new Set(plan.deferredIds);
      return {findings:findings.filter(f=>!unapplied.has(f.id)).map(withoutId),editedBody:plan.body,
        discardedFindings:listedFindings-findings.length+unapplied.size};
    } catch { throw new InvalidEdit(); }
  }
  const claims = c.input.factMode==='assessment'
    ? parseFactualClaims(revision.body,[{quote:c.input.quote,searchTopic:null}],c.locale)
    : (await provider.extractFactualClaims(revision,signal())).findings;
  const discardedFindings = c.input.factMode==='assessment' ? 0 : listedFindings-claims.length;
  const assessed:ReviewV2Finding[] = [];
  const expectedSources = new Set(c.checks.flatMap(check=>check.kind==='evidence' ? [check.value] : []));
  const retrievedUrls = new Set<string>();
  const retrieval = {queries:0,sources:0,skipped:0,expectedSourcesFound:0,expectedSourcesMissing:expectedSources.size};
  for (const claim of claims) {
    if (c.input.factMode==='extraction') { assessed.push(claim); continue; }
    let sources:Evidence[] = [];
    if (lookup) {
      if (!claim.searchQuery) retrieval.skipped++;
      else {
        retrieval.queries++;
        sources = await lookup(claim.searchQuery);
        retrieval.sources += sources.length;
        for (const source of sources) retrievedUrls.add(source.url);
      }
    } else if (c.input.factMode==='assessment' || claim.searchQuery) {
      sources = (c.input.evidence ?? []).map((entry,i)=>({...entry,consultedAt:'2026-01-01T00:00:00.000Z',
        provenance:'tavily_snippet',supportId:String(i+1)}));
    }
    const result = sources.length ? (await provider.assessFact(revision,claim,sources,signal())).findings : [claim];
    assessed.push(...result);
  }
  for (const url of expectedSources) if (retrievedUrls.has(url)) { retrieval.expectedSourcesFound++; retrieval.expectedSourcesMissing--; }
  return {findings:assessed.map(withoutId),discardedFindings,...(lookup ? {retrieval} : {})};
}
