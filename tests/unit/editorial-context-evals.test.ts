import { expect, it } from 'vitest';
import { grade } from '../../evals/grade';
import { scenarioSchema } from '../../evals/schema';
import { runStage } from '../../evals/stages';
import { replayTransport } from '../../evals/replay';
import isolated from '../../evals/cases/suggestion-pt-phonetic-verb.json';
import mixed from '../../evals/cases/suggestion-pt-context-mixed.json';
import literal from '../../evals/cases/suggestion-pt-context-literal.json';

it.each([isolated, mixed, literal])('grades the actual applied draft for $id', async raw => {
  const scenario = scenarioSchema.parse(raw);
  expect(grade(scenario, await runStage(scenario, replayTransport(scenario).generate)).status).toBe('PASS');
});

it('fails when the reported mistake is missed, erased, or corrected with a needless tone change', async () => {
  const scenario = scenarioSchema.parse(isolated);
  for (const suggestion of [null, '', 'O mais impressionante é que ele o fez corretamente!']) {
    const findings = suggestion === null ? [] : [{ quote: isolated.input.body, suggestion, editorialCategory: 'grammar', explanation: 'Fixture.' }];
    const output = await runStage(scenario, async () => ({ text: JSON.stringify(findings),
      usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1 } }));
    expect(grade(scenario, output)).toMatchObject({ status: 'FAIL', reasons: ['check-1:draft-equals'] });
  }
});

it('fails when a mixed draft fixes one mistake but leaves the other behind', async () => {
  const scenario = scenarioSchema.parse(mixed);
  const output = await runStage(scenario, async () => ({ text: JSON.stringify(JSON.parse(mixed.replay.editorial).slice(0, 1)),
    usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1 } }));
  expect(grade(scenario, output)).toMatchObject({ status: 'FAIL', reasons: ['check-1:draft-equals'] });
});

it('fails when the model changes the words of a quotation even without changing code', async () => {
  const scenario = scenarioSchema.parse(literal);
  const output = await runStage(scenario, async () => ({
    text: '[{"quote":"eh, deixa","suggestion":"é, deixa","editorialCategory":"grammar","explanation":"Fixture"}]',
    usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1 },
  }));
  expect(grade(scenario, output)).toMatchObject({status: 'FAIL', reasons: ['check-1:draft-equals', 'check-2:no-findings']});
});
