import { z } from 'zod';
import { hash } from './report';
import type { Scenario } from './schema';
import type { StageResult } from './stages';

const gradeInput = z.enum(['PASS','FAIL']);
const gradeSchema = z.strictObject({fingerprint:z.string().regex(/^[0-9a-f]{64}$/),decisions:z.record(z.string(),gradeInput)});
export const gradesSchema = z.array(gradeSchema).max(20_000).refine(rows=>new Set(rows.map(r=>r.fingerprint)).size===rows.length);
export type HumanGrade = z.infer<typeof gradeSchema>;
export const graderVersion = 'editorial-v1';

export function grade(c:Scenario, result:StageResult, grades:HumanGrade[] = []) {
  const issues:string[] = result.discardedFindings ? ['unanchored_or_discarded_findings'] : [];
  c.checks.forEach((check,i)=>{
    let passes:boolean;
    switch (check.kind) {
      case 'no-findings': passes = result.findings.length===0; break;
      case 'finding': passes = result.findings.some(f=>f.quote===check.text && (!check.value || f.editorialCategory===check.value)); break;
      case 'verdict': passes = result.findings.some(f=>f.quote===check.text && (f.status===check.value || f.outcome===check.value)); break;
      case 'evidence': passes = result.findings.some(f=>f.quote===check.text && f.evidence.some(e=>e.url===check.value)); break;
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
  if (issues.length) return {status:'FAIL' as const,reasons:issues,fingerprint};
  const human = grades.find(g=>g.fingerprint===fingerprint);
  const rejected = c.rubric?.filter(r=>human?.decisions[r.id]==='FAIL') ?? [];
  const pending = c.rubric?.filter(r=>human?.decisions[r.id]===undefined) ?? [];
  return {status:rejected.length ? 'FAIL' as const : pending.length ? 'PENDING' as const : 'PASS' as const,
    reasons:[...rejected.map(r=>'human-fail:'+r.id),...pending.map(r=>'human-pending:'+r.id)],fingerprint};
}
