import { expect, it } from 'vitest';
import { grade } from '../../evals/grade';
import { replayTransport } from '../../evals/replay';
import { scenarioSchema } from '../../evals/schema';
import { runStage } from '../../evals/stages';
import fixture from '../../evals/cases/suggestion-pt-typo-and-incoherent-filler.json';

const scenario = scenarioSchema.parse(fixture);
const proposed = JSON.parse(fixture.replay.editorial);

async function evaluate(reply: unknown) {
  let calls = 0;
  const result = await runStage(scenario, async () => {
    calls++;
    return { text: JSON.stringify(reply), usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1 } };
  });
  expect(calls).toBe(1);
  return { result, grade: grade(scenario, result) };
}

it('passes when the actual draft fixes the typo and removes the incoherent filler without losing the facts', async () => {
  const output = await runStage(scenario, replayTransport(scenario).generate);
  expect(grade(scenario, output)).toMatchObject({
    status: 'PASS', editorialCoverage: { expected: 2, detected: 2, unexpected: 0 },
  });
});

it('fails when the provider only fixes the typo, even though no proposal was discarded', async () => {
  const output = await evaluate([proposed[0]]);
  expect(output.result).toMatchObject({ discardedFindings: 0, findings: [{ quote: 'ultima' }] });
  expect(output.grade).toMatchObject({ status: 'FAIL', reasons: ['check-1:editorial-coverage', 'check-3:remove-from-draft'] });
});

it('distinguishes provider omission from a coherence edit lost at the exact-quote validator', async () => {
  const output = await evaluate([proposed[0], { ...proposed[1], quote: 'Aí eu fiz umas paradas aqui.' }]);
  expect(output.result).toMatchObject({ discardedFindings: 1, findings: [{ quote: 'ultima' }] });
  expect(output.grade).toMatchObject({ status: 'FAIL', reasons: [
    'unanchored_or_discarded_findings', 'check-1:editorial-coverage', 'check-3:remove-from-draft',
  ] });
});

it('fails if a superficial rewrite marks the filler as reviewed but leaves it in the draft', async () => {
  const output = await evaluate([proposed[0], { ...proposed[1], suggestion: 'Fiz umas paradas.\\n\\n' }]);
  expect(output.grade).toMatchObject({ status: 'FAIL', reasons: ['check-3:remove-from-draft'] });
});
