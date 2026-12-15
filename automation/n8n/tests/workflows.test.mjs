import { test } from 'node:test';
import { readFile, readdir } from 'node:fs/promises';
import assert from 'node:assert/strict';

const directory = new URL('../workflows/', import.meta.url);
test('the three pinned production workflows are present, linked and free of saved execution data', async () => {
  const files = (await readdir(directory)).sort();
  assert.deepEqual(files, ['approve-redistribution.json', 'ingest-article.json', 'preview-distribute.json']);
  const workflows = await Promise.all(files.map(async file => JSON.parse(await readFile(new URL(file,directory)))));
  assert.equal(new Set(workflows.map(w => w.id)).size, 3);
  for (const w of workflows) {
    assert.equal(w.active, false);
    assert.equal(w.pinData, undefined);
    for (const [name, ports] of Object.entries(w.connections)) {
      assert(w.nodes.some(n => n.name === name));
      for (const port of ports.main) for (const link of port) assert(w.nodes.some(n => n.name === link.node));
    }
    for (const n of w.nodes.filter(n => n.type==='n8n-nodes-base.webhook')) assert.equal(n.parameters.authentication, 'headerAuth');
  }
  const process = workflows[2].nodes;
  assert(process.some(n => n.type==='n8n-nodes-base.scheduleTrigger'));
  assert(process.some(n => n.type==='n8n-nodes-base.manualTrigger'));
  const x = process.find(n => n.name === 'Create X post');
  assert.equal(x.typeVersion, 4.5);
  assert.equal(x.parameters.nodeCredentialType, 'twitterOAuth2Api');
  assert.equal(x.parameters.url, 'https://api.x.com/2/tweets');
  assert.equal(x.retryOnFail, false);
  assert.equal(x.disabled, true);
});
