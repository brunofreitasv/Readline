import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setTimeout } from 'node:timers/promises';
import { runWithFixtureApp } from './mock-auth.mjs';
import { assertLocation, cookieHeader, request, signIn } from './http-fixture.mjs';

await runWithFixtureApp(async (app) => {
  let ready = false;
  for (let attempt = 0; attempt < 80; attempt++) {
    if ((await request('/login').catch(() => null))?.ok) { ready = true; break; }
    await setTimeout(250);
  }
  assert.equal(ready, true, 'Production-built fixture must start');
  const owner = await signIn(app, 'owner');
  assertLocation(owner.completed, '/studio');

  const manifest = JSON.parse(readFileSync(new URL('../../.next/server/server-reference-manifest.json', import.meta.url), 'utf8'));
  const action = Object.entries(manifest.node).find(([, reference]) =>
    reference.filename === 'src/features/interface-language/actions.ts' && reference.exportedName === 'saveInterfaceLocale')?.[0];
  assert.ok(action);
  const send = (args, jar, origin = app.appOrigin) => request('/studio/settings', {
    method: 'POST', headers: {
      ...(jar ? { Cookie: cookieHeader(jar) } : {}),
      ...(origin ? { Origin: origin } : {}),
      'Next-Action': action, 'Content-Type': 'text/plain;charset=UTF-8',
    },
    body: JSON.stringify(args),
  });
  // The server streams metadata and React data in script tags. Match rendered markup directly.
  const markup = async (path, jar) => {
    const response = await request(path, { headers: jar ? { Cookie: cookieHeader(jar) } : {} });
    assert.equal(response.status, 200, path);
    return (await response.text()).replace(/<script\b[^>]*>[\s\S]*?<\/script>/g, '');
  };
  assert.match(await markup('/pt'), /<html lang="pt-BR"/);
  assert.match(await markup('/studio/settings', owner.jar), /Salvar idioma/);
  const initialWrites = app.fixture.events().filter(event => event.operation === 'write').length;
  assert.match(await (await send(['pt', 'en'], owner.jar, null)).text(), /UNAUTHORIZED/);
  const anonymous = await send(['pt', 'en']);
  assert.match(anonymous.headers.get('x-action-redirect') || anonymous.headers.get('location') || '', /\/login/);
  assert.equal(app.fixture.events().filter(event => event.operation === 'write').length, initialWrites);
  assert.match(await (await send(['pt', 'en'], owner.jar)).text(), /"ok":true/);
  assert.match(await markup('/pt'), /<html lang="en-US"/);
  const publicHome = await markup('/pt');
  assert.match(publicHome, />Articles<\/a>/);
  assert.match(publicHome, /lang="pt-BR">Slogan público PT/);
  assert.match(await markup('/studio/settings', owner.jar), /Interface language/);
  const studioResume = await markup('/studio/resume', owner.jar);
  assert.match(studioResume, /Sign out/);
  assert.match(studioResume, /<textarea\b[^>]*lang="en-US"[^>]*>Original English CV/);
  assert.match(await markup('/login'), /Sign in with Google/);
  assertLocation(await request('/en/about'), '/pt/about');
  assert.match(await (await send(['pt', 'en'], owner.jar)).text(), /STALE/);
  assert.match(await (await send(['en', 'pt'], owner.jar)).text(), /"ok":true/);
  assert.match(await markup('/pt'), /<html lang="pt-BR"/);
  assert.match(await markup('/studio/settings', owner.jar), /Salvar idioma/);
  assert.match(await markup('/studio/resume', owner.jar), /Original English CV/);
  console.log('PASS: owner changes the shared UI locale PT → EN → PT through the real action and migrated SQL; mixed content and URLs survive.');
}, { editorial: true });
