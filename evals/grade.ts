import { z } from 'zod';
import { hash, type EditorialCoverage } from './report';
import type { Scenario } from './schema';
import type { StageResult } from './stages';

const gradeInput = z.enum(['PASS','FAIL']);
const gradeSchema = z.strictObject({fingerprint:z.string().regex(/^[0-9a-f]{64}$/),decisions:z.record(z.string(),gradeInput)});
export const gradesSchema = z.array(gradeSchema).max(20_000).refine(rows=>new Set(rows.map(r=>r.fingerprint)).size===rows.length);
export type HumanGrade = z.infer<typeof gradeSchema>;
export const graderVersion = 'editorial-v2';

export function grade(c:Scenario, result:StageResult, grades:HumanGrade[] = []) {
  let editorialCoverage:EditorialCoverage|undefined;
  const issues:string[] = result.discardedFindings ? ['unanchored_or_discarded_findings'] : [];
  c.checks.forEach((check,i)=>{
    let passes:boolean;
    switch (check.kind) {
      case 'editorial-coverage': {
        const targets = check.targets.map(target=>({...target,start:c.input.body.indexOf(target.text)}));
        const matched = new Set<number>();
        let unexpected = 0;
        for (const f of result.findings) {
          const start = c.input.body.indexOf(f.quote);
          const end = start+f.quote.length;
          const hits = targets.flatMap((target,i)=>start>=0 && start<target.start+target.text.length && end>target.start ? [i] : []);
          const i = hits[0];
          if (hits.length===1 && f.phase==='editorial' && f.editorialCategory && targets[i].categories.includes(f.editorialCategory)
            && !matched.has(i) && c.input.body.lastIndexOf(f.quote)===start) matched.add(i);
          else unexpected++;
        }
        editorialCoverage={expected:targets.length,detected:matched.size,unexpected};
        passes=matched.size===targets.length && unexpected===0;
        break;
      }
      case 'no-findings': passes = result.findings.length===0; break;
      case 'finding': passes = result.findings.some(f=>f.quote===check.text && (!check.value || f.editorialCategory===check.value)); break;
      case 'verdict': passes = result.findings.some(f=>f.quote===check.text && (f.status===check.value || f.outcome===check.value)); break;
      case 'evidence': passes = result.findings.some(f=>f.quote===check.text && f.evidence.some(e=>e.url===check.value)); break;
      case 'remove-from-draft': passes = result.editedBody!==undefined && !result.editedBody.includes(check.text); break;
      case 'draft-equals': passes = result.editedBody === check.text; break;
      case 'preserve': passes = result.editedBody?.includes(check.text) ?? false; break;
      case 'contains': passes = result.copy?.includes(check.text) ?? false; break;
      case 'omits': passes = result.copy!==undefined && !result.copy.includes(check.text); break;
      case 'canonical-link': {
        const url = c.input.canonicalUrl!;
        passes = Boolean(result.copy?.endsWith('\n'+url) && result.copy.split(url).length===2);
        break;
      }
    }
    if (!passes) issues.push(`check-${i+1}:${check.kind}`);
  });
  // Do not fingerprint random database-style IDs or request timestamps.
  const normalized = {...result,findings:result.findings.map(f=>({...f,evidence:f.evidence.map(e=>({url:e.url,title:e.title,excerpt:e.excerpt,supportId:e.supportId,relation:e.relation,provenance:e.provenance}))}))};
  const fingerprint = hash([graderVersion,c.id,c.input,c.rubric,normalized]);
  if (issues.length) return {status:'FAIL' as const,reasons:issues,fingerprint,editorialCoverage};
  const human = grades.find(g=>g.fingerprint===fingerprint);
  const rejected = c.rubric?.filter(r=>human?.decisions[r.id]==='FAIL') ?? [];
  const pending = c.rubric?.filter(r=>human?.decisions[r.id]===undefined) ?? [];
  return {status:rejected.length ? 'FAIL' as const : pending.length ? 'PENDING' as const : 'PASS' as const,
    reasons:[...rejected.map(r=>'human-fail:'+r.id),...pending.map(r=>'human-pending:'+r.id)],fingerprint,editorialCoverage};
}
