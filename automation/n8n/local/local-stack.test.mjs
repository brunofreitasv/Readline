import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {once} from 'node:events';

test('only the proxy publishes loopback ports and status has a private listener', async () => {
  const yaml = await readFile(new URL('compose.yml', import.meta.url), 'utf8');
  const caddy = await readFile(new URL('Caddyfile', import.meta.url), 'utf8');
  assert.deepEqual([...yaml.matchAll(/"(127\.0\.0\.1:\d+:\d+)"/g)].map(m=>m[1]),
    ['127.0.0.1:8443:8443','127.0.0.1:3443:3443']);
  assert.equal(yaml.match(/^    ports:$/gm)?.length, 1);
  assert.match(yaml, /internal: true/);
  assert.match(yaml, /N8N_SSRF_PROTECTION_ENABLED: "true"/);
  assert.match(caddy, /https:\/\/proxy:3444[\s\S]*handle \/api\/internal\/publication-event\/\*/);
});

test('local Gemini requires its own key and returns deterministic labeled copy', async () => {
  const {createMock} = await import('./mock-gemini.mjs');
  const srv = createMock('only-for-the-local-test');
  srv.listen(0,'127.0.0.1');
  await once(srv,'listening');
  try {
    const base = 'http://127.0.0.1:'+srv.address().port;
    const req = key => fetch(base+'/gemini',{method:'POST', headers:{'x-goog-api-key':key},body:JSON.stringify({
      contents:[{parts:[{text:JSON.stringify({locale:'pt',title:'Teste',markdown:'Conteúdo'})}]}],
    })});
    assert.equal((await req('wrong')).status,401);
    const a=await (await req('only-for-the-local-test')).json();
    const b=await (await req('only-for-the-local-test')).json();
    assert.deepEqual(a,b);
    assert.match(a.candidates[0].content.parts[0].text,/simulad/i);
  } finally {
    await new Promise(resolve=>srv.close(resolve));
  }
});
