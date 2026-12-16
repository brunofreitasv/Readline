import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createLocalArtifacts } from './artifacts.mjs';

const sources = ['ingest-article','approve-redistribution','preview-distribute'].map(name => ({
  filename: name + '.json', workflow: JSON.parse(readFileSync(new URL('../workflows/' + name + '.json', import.meta.url))),
}));
const secrets = Object.fromEntries(['ingressSecret','statusSecret','approvalSecret','inboxRuntimePassword','mockGeminiKey']
  .map((name, i) => [name, String(i).repeat(64)]));

test('derives importable simulation workflows without modifying committed exports', () => {
  const original = structuredClone(sources);
  const {workflows, credentials} = createLocalArtifacts(secrets, sources);
  assert.deepEqual(sources, original);
  const serialized = JSON.stringify(workflows);
  for (const origin of ['https://localhost:3443','https://proxy:3444','https://proxy:3444/gemini']) assert(serialized.includes(origin));
  assert(!/api\.x\.com|generativelanguage\.googleapis\.com|twitterOAuth2Api/.test(serialized));
  assert.equal(workflows.length, 3);
  for (const secret of Object.values(secrets)) assert(!serialized.includes(secret));
  const processor = workflows.find(({filename}) => filename === 'preview-distribute.json').workflow;
  const post = processor.nodes.find(({name}) => name === 'Create X post');
  assert.equal(post.type, 'n8n-nodes-base.code');
  assert.equal(processor.connections[post.name], undefined);
  assert.match(post.parameters.jsCode, /^throw Error/);
  assert(workflows.every(({workflow}) => workflow.active === false));
  for (const {workflow} of workflows) {
    for (const node of workflow.nodes) {
      for (const [type, {id, name}] of Object.entries(node.credentials ?? {})) {
        assert(credentials.some(credential => credential.id === id && credential.name === name && credential.type === type));
      }
    }
  }
  assert.equal(credentials.length, 5);
  assert.deepEqual(credentials.find(c => c.type === 'postgres').data, {
    host:'inbox',port:5432,database:'readline_inbox',user:'readline_n8n_workflow',password:secrets.inboxRuntimePassword,ssl:'disable',
  });
});

test('fails closed on incomplete exports, unexpected outbound nodes or unsafe credentials', () => {
  assert.throws(() => createLocalArtifacts(secrets, sources.slice(1)));
  assert.throws(() => createLocalArtifacts({...secrets,statusSecret:secrets.ingressSecret}, sources));
  assert.throws(() => createLocalArtifacts({...secrets,statusSecret:'too-short'}, sources));
  const extra = structuredClone(sources);
  extra[0].workflow.nodes.push({ type:'n8n-nodes-base.httpRequest', name:'Unexpected', parameters:{url:'https://external.example'} });
  assert.throws(() => createLocalArtifacts(secrets, extra));
  const altered = structuredClone(sources);
  altered[2].workflow.nodes.find(n=>n.name==='Site config').parameters.jsCode = 'unexpected';
  assert.throws(() => createLocalArtifacts(secrets, altered));
});
