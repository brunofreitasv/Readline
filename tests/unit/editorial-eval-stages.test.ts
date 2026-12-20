import { expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { scenarioSchema } from '../../evals/schema';
import { runStage } from '../../evals/stages';
import { replayTransport } from '../../evals/replay';
import { grade } from '../../evals/grade';

const scenarios = readdirSync('evals/cases').filter(name=>name.endsWith('.json'))
  .map(name=>scenarioSchema.parse(JSON.parse(readFileSync('evals/cases/'+name,'utf8'))));
it('replays the production paths, including the known formatter rejection', async () => {
  expect(scenarios.length).toBeGreaterThanOrEqual(12);
  for (const c of scenarios) {
    if (c.id==='nodejs-in-hook') {
      await expect(runStage(c,replayTransport(c).generate)).rejects.toMatchObject({message:'INVALID_PREVIEW'});
    } else {
      const result = grade(c,await runStage(c,replayTransport(c).generate));
      expect(result.status,c.id).toBe(c.rubric ? 'PENDING' : 'PASS');
    }
  }
});
it('sends only production prompt inputs, not criteria, raw fixtures or labels', async () => {
  const c = scenarios.find(s=>s.id==='fact-git-creation-year')!;
  const requests:string[] = [];
  const replay = replayTransport(c);
  const result = await runStage(c,request=>{
    requests.push(request.contents as string);
    return replay.generate(request);
  });
  expect(requests).toHaveLength(2);
  expect(Object.keys(JSON.parse(requests[0])).sort()).toEqual(['body','language','title']);
  expect(Object.keys(JSON.parse(requests[1])).sort()).toEqual(['claim','language','sources']);
  expect(result.findings[0]).toMatchObject({outcome:'challenged'});
});
it('uses production citation checks, not merely presence of an evidence URL', async () => {
  const c = scenarios.find(s=>s.id==='fact-git-creation-year')!;
  const corrupted = {...c,replay:{...c.replay,assessments:c.replay.assessments!.map(raw =>
    raw.replace('Since its birth in 2005, Git has evolved and matured','A fabricated extract that never appeared in the source'))}};
  const result = await runStage(corrupted,replayTransport(corrupted).generate);
  expect(result.findings[0]).toMatchObject({outcome:'insufficient',evidence:[]});
  expect(grade(corrupted,result).status).toBe('FAIL');
});
it('fails a clean article case if the model fabricates a quote which production filters out', async () => {
  const clean = scenarios.find(s=>s.id==='review-clean-article')!;
  const c = {...clean,replay:{editorial:JSON.stringify([{
    quote:'not in the article',editorialCategory:'clarity',explanation:'make clearer',suggestion:'invented',
  }])}};
  const result = grade(c,await runStage(c,replayTransport(c).generate));
  expect(result).toMatchObject({status:'FAIL',reasons:['unanchored_or_discarded_findings']});
});
it('separates retrieval stats and uses only the production fixed query', async () => {
  const c = scenarios.find(s=>s.id==='fact-git-creation-year')!;
  const queries:string[] = [];
  const result = await runStage(c,replayTransport(c).generate,'replay',async query=>{
    queries.push(query);
    return [];
  });
  expect(queries).toEqual(['site:git-scm.com book a short history of Git creation first release 2005']);
  expect(result.retrieval).toEqual({queries:1,sources:0,skipped:0,expectedSourcesFound:0,expectedSourcesMissing:1});
  expect(result.findings[0]).toMatchObject({outcome:'insufficient',evidence:[]});
});
