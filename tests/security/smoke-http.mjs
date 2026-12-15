import assert from 'node:assert/strict';
import { setTimeout } from 'node:timers/promises';
import { privateMarker, runWithFixtureApp } from './mock-auth.mjs';
import { assertLocation, cookieHeader, request, signIn } from './http-fixture.mjs';
import { checkPublicLanguage } from './public-language.mjs';
import { checkRoleBoundaries } from './role-boundaries.mjs';

function headers(response) {
  const wanted = [
    'cache-control', 'content-security-policy', 'permissions-policy', 'referrer-policy',
    'strict-transport-security', 'x-content-type-options', 'x-frame-options',
  ];
  return Object.fromEntries(wanted.map((key) => [key, response.headers.get(key)]));
}

await runWithFixtureApp(async (app) => {
  let login;
  for (let attempt = 0; attempt < 80; attempt++) {
    if (await Promise.race([app.done.then(() => true), setTimeout(0, false)])) {
      throw new Error('Fresh production server exited before readiness.');
    }
    login = await request('/login').catch(() => undefined);
    if (login) break;
    await setTimeout(250);
  }
  assert.ok(login?.ok, 'Fresh production login did not become ready');

  const anonymous = await request('/studio');
  assertLocation(anonymous, '/login');

  const owner = await signIn(app, 'owner');
  assertLocation(owner.completed, '/studio');
  assert.ok(owner.sessionAttributes.length > 0, 'Expected an owner session cookie');
  const beforeStudio = app.fixture.events().length;
  const studio = await request('/studio', { headers: { Cookie: cookieHeader(owner.jar) } });
  assert.equal(studio.status, 200);
  const studioBody = await studio.text();
  assert.ok(studioBody.includes(privateMarker), 'Expected the owner to see the synthetic article');
  const studioEvents = app.fixture.events().slice(beforeStudio);
  assert.ok(studioEvents.some(({ operation, identity }) => operation === 'user' && identity === 'owner'));
  assert.ok(studioEvents.some(({ operation, path }) => operation === 'read' && path === '/rest/v1/articles'));

  const other = await signIn(app, 'other');
  assertLocation(other.completed, '/login?error=unauthorized');
  assertLocation(await request('/studio', { headers: { Cookie: cookieHeader(other.jar) } }), '/login');
  assert.ok(app.fixture.events().some(({ operation, path, identity }) =>
    operation === 'read' && path === '/rest/v1/owners' && identity === 'other'));
  assert.ok(!app.fixture.events().some(({ path, identity }) => path === '/rest/v1/articles' && identity !== 'owner'));
  assert.ok(!app.fixture.events().some(({ operation }) => operation === 'write-refused'));

  await checkRoleBoundaries(app, owner.jar);
  await checkPublicLanguage(app);

  console.log(JSON.stringify({
    assertions: 'PASS: owner sign-in and article read; anonymous and non-owner denied; expected Auth and Data API call events',
    pkceCookieAttributes: owner.pkceAttributes,
    sessionCookieAttributes: owner.sessionAttributes,
    loginHeaders: headers(login),
    studioHeaders: headers(studio),
    callbackHeaders: headers(owner.completed),
    ownerLogoutButtonPresent: /<button\b[^>]*>\s*Sair\s*<\/button>/i.test(studioBody),
  }, null, 2));
});
