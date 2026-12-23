import { expect, it } from 'vitest';
import { grade } from '../../evals/grade';
import { scenarioSchema } from '../../evals/schema';
import { runStage } from '../../evals/stages';
import { replayTransport } from '../../evals/replay';
import pt from '../../evals/cases/suggestion-two-looks-pt.json';
import colloquial from '../../evals/cases/suggestion-pt-colloquial-typos.json';
import en from '../../evals/cases/suggestion-two-looks-en.json';

it.each([pt,en])('requires all four independent defects for $id', async raw => {
  const c=scenarioSchema.parse(raw);
  const output=await runStage(c,replayTransport(c).generate);
  expect(grade(c, output)).toMatchObject({status:'PASS',editorialCoverage:{expected:4,detected:4,unexpected:0}});
  expect(grade(c,{...output,findings:output.findings.slice(0,1)})).toMatchObject({
    status:'FAIL',editorialCoverage:{expected:4,detected:1,unexpected:0},
  });
  expect(grade(c,{...output,findings:[...output.findings,output.findings[0]]})).toMatchObject({
    status:'FAIL',editorialCoverage:{expected:4,detected:4,unexpected:1},
  });
  expect(grade(c,{...output,findings:[{...output.findings[0],quote:c.input.body}]})).toMatchObject({
    status:'FAIL',editorialCoverage:{expected:4,detected:0,unexpected:1},
  });
  expect(grade(c,{...output,editedBody:'Protected text replaced.'}).status).toBe('FAIL');
});

it('fails an empty Gemini reply when the PT-BR draft has objective typos', async () => {
  const c = scenarioSchema.parse(colloquial);
  const empty = await runStage(c, async () => ({ text: '[]', usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1 } }));
  expect(grade(c, empty).status).toBe('FAIL');
  expect(grade(c, await runStage(c, replayTransport(c).generate)).status).toBe('PASS');
});
