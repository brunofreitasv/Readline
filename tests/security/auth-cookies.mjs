import assert from 'node:assert/strict';
import { setTimeout } from 'node:timers/promises';
import { createChunks, DEFAULT_COOKIE_OPTIONS } from '@supabase/ssr';
import { privateMarker, runWithFixtureApp } from './mock-auth.mjs';
import { assertLocation, authCookieWrites, beginSignIn, cookieHeader, request, setCookies, signIn } from './http-fixture.mjs';

const expectedFlags = { httpOnly: true, sameSiteLax: true, pathRoot: true, secure: false, hostOnly: true };

function assertWrites(response, { set = [], clear = [] }) {
  const writes = authCookieWrites(response);
  assert.deepEqual(writes.filter(({ expired }) => !expired).map(({ key }) => key).sort(), [...set].sort());
  assert.deepEqual(writes.filter(({ expired }) => expired).map(({ key }) => key).sort(), [...clear].sort());
  for (const write of writes) {
    for (const [flag, expected] of Object.entries(expectedFlags)) {
      assert.equal(write[flag], expected, `${write.key}: ${flag} flag`);
    }
    if (!write.expired) assert.equal(write.maxAge, DEFAULT_COOKIE_OPTIONS.maxAge, 'preserve SDK lifetime');
  }
}

async function studio(jar) {
  return request('/studio', { headers: { Cookie: cookieHeader(jar) } });
}

async function assertOwner(response) {
  assert.equal(response.status, 200, 'expected an authenticated Studio response');
  assert.ok((await response.text()).includes(privateMarker), 'owner should see the synthetic article');
}

function expiredJar(app, options) {
  const session = app.fixture.issueSession('owner', { ...options, expired: true });
  // Supply an already-expired local fixture session without waiting for real time.
  // The replacement cookies under test must be emitted by Next.js, not this helper.
  const key = 'sb-127-auth-token';
  const value = 'base64-' + Buffer.from(JSON.stringify(session)).toString('base64url');
  return new Map(createChunks(key, value).map(({ name, value }) => [name, value]));
}

async function assertRefresh(app, jar, expected) {
  const eventsBefore = app.fixture.events().length;
  const rotated = await studio(jar);
  await assertOwner(rotated);
  assertWrites(rotated, expected);
  setCookies(rotated, jar);
  assert.deepEqual([...jar.keys()].sort(), [...expected.set].sort());
  await assertOwner(await studio(jar));
  assert.deepEqual(app.fixture.events().slice(eventsBefore)
    .filter(({ operation }) => operation === 'refresh').map(({ identity }) => identity), ['owner'],
  'refresh exactly once; the next request should reuse the rotated cookie');
}

await runWithFixtureApp(async (app) => {
  let ready;
  for (let i = 0; i < 80; i++) {
    if (await Promise.race([app.done.then(() => true), setTimeout(0, false)])) {
      throw new Error('Production server exited before readiness.');
    }
    ready = await request('/login').catch(() => undefined);
    if (ready) break;
    await setTimeout(250);
  }
  assert.ok(ready?.ok, 'fixture app should be ready');
  const session = 'sb-127-auth-token';
  const verifier = session + '-code-verifier';

  const owner = await signIn(app, 'owner');
  assertLocation(owner.completed, '/studio');
  assertWrites(owner.initiated, { set: [verifier] });
  assertWrites(owner.completed, { set: [session], clear: [verifier] });
  await assertOwner(await studio(owner.jar));

  const other = await signIn(app, 'other');
  assertLocation(other.completed, '/login?error=unauthorized');
  assertWrites(other.completed, { clear: [session, verifier] });
  assert.equal(other.jar.size, 0, 'non-owner callback must leave no session or verifier');
  assertLocation(await studio(other.jar), '/login');

  const invalid = await beginSignIn(app, 'owner');
  invalid.callback.searchParams.set('code', 'invalid-fixture-code');
  const rejected = await request(invalid.callback, { headers: { Cookie: cookieHeader(invalid.jar) } });
  assertLocation(rejected, '/login?error=auth');
  setCookies(rejected, invalid.jar);
  assertLocation(await studio(invalid.jar), '/login');

  await assertRefresh(app, expiredJar(app, {}), { set: [session] });
  const chunks = [session + '.0', session + '.1'];
  await assertRefresh(app, expiredJar(app, { largeOnRefresh: true }), { set: chunks, clear: [session] });
  await assertRefresh(app, expiredJar(app, { large: true }), { set: [session], clear: chunks });
  console.log('PASS: loopback PKCE, callback rejection/cleanup, refresh reuse, chunk expansion and shrink; expected cookie flags and lifetimes');
});
