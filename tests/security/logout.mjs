import assert from 'node:assert/strict';
import { setTimeout } from 'node:timers/promises';
import { createChunks, combineChunks } from '@supabase/ssr';
import { privateMarker, runWithFixtureApp } from './mock-auth.mjs';
import { assertLocation, authCookieWrites, cookieHeader, request, setCookies, signIn } from './http-fixture.mjs';

const sessionKey = 'sb-127-auth-token';
const fixtureExport = '/api/exports/00000000-0000-4000-8000-000000000004';

function cookieJar(session) {
  const value = 'base64-' + Buffer.from(JSON.stringify(session)).toString('base64url');
  return new Map(createChunks(sessionKey, value).map(({ name, value }) => [name, value]));
}

async function refreshToken(jar) {
  const encoded = await combineChunks(sessionKey, (key) => jar.get(key));
  assert.ok(encoded?.startsWith('base64-'), 'Expected a local fixture auth cookie');
  return JSON.parse(Buffer.from(encoded.slice(7), 'base64url').toString()).refresh_token;
}

function visit(path, jar) {
  return request(path, { headers: { Cookie: cookieHeader(jar) } });
}

async function ownerPage(jar) {
  const response = await visit('/studio', jar);
  assert.equal(response.status, 200, 'Expected Studio to authorize the fixture owner');
  const html = await response.text();
  assert.ok(html.includes(privateMarker), 'Expected the fixture owner to see the private marker');
  return html;
}

function logoutAction(html) {
  const logout = [...html.matchAll(/<form\b([^>]*)>(.*?)<\/form>/gis)]
    .find(([, , contents]) => /<button\b[^>]*\btype="submit"[^>]*>\s*Sair\s*<\/button>/i.test(contents));
  assert.ok(logout, 'Expected the server-rendered Sair form in Studio');
  assert.match(logout[1], /\bmethod="POST"/i);
  const action = logout[2].match(/<input\b[^>]*\bname="(\$ACTION_ID_[^"]+)"[^>]*>/i);
  assert.ok(action, 'Expected a real generated server action ID inside the logout form');
  return action[1];
}

function submitLogout(app, action, jar, origin = app.appOrigin) {
  const body = new FormData();
  body.set(action, '');
  return request('/studio', {
    method: 'POST',
    headers: { Origin: origin, Cookie: cookieHeader(jar) },
    body,
  });
}

function expectClear(response, jar) {
  const expected = [...jar.keys()].sort();
  // On an expired session, the proxy may write the refreshed cookie before
  // the action. The final write must still be the SDK's deletion.
  const writes = [...new Map(authCookieWrites(response).map((cookie) => [cookie.key, cookie])).values()];
  assert.deepEqual(writes.map(({ key }) => key).sort(), expected, 'Clear each session chunk');
  assert.ok(writes.every((cookie) => cookie.expired && cookie.maxAge === 0 && cookie.httpOnly
    && cookie.sameSiteLax && !cookie.secure && cookie.pathRoot && cookie.hostOnly),
  'Preserve the SDK deletion semantics and fixture cookie policy');
  setCookies(response, jar);
  assert.equal(jar.size, 0, 'Apply actual response cookies to the fixture jar');
}

await runWithFixtureApp(async (app) => {
  let ready;
  for (let attempt = 0; attempt < 80; attempt++) {
    if (await Promise.race([app.done.then(() => true), setTimeout(0, false)])) {
      throw new Error('Fresh production server exited before readiness.');
    }
    ready = await request('/login').catch(() => undefined);
    if (ready) break;
    await setTimeout(250);
  }
  assert.ok(ready?.ok, 'Fixture app should be ready');

  // Use the actual app session for the second, independent owner. For the
  // first, let the existing app refresh path produce chunked response cookies.
  const otherOwner = await signIn(app, 'owner');
  assertLocation(otherOwner.completed, '/studio');
  await ownerPage(otherOwner.jar);
  const jar = cookieJar(app.fixture.issueSession('owner', { expired: true, largeOnRefresh: true }));
  const rotated = await visit('/studio', jar);
  assert.equal(rotated.status, 200);
  setCookies(rotated, jar);
  assert.ok(jar.size > 1, 'Expected Next to write a chunked session on refresh');

  const before = app.fixture.events().length;
  const action = logoutAction(await ownerPage(jar));
  // Ordinary GET navigation and a mismatched Origin must not invoke sign-out.
  const rejected = await submitLogout(app, action, jar, 'https://origin-mismatch.example.test');
  assert.ok(rejected.status >= 400, 'Expected Next to reject a mismatched Origin');
  assert.deepEqual(authCookieWrites(rejected), [], 'Rejected action must not clear session cookies');
  assert.ok(!app.fixture.events().slice(before).some(({ operation }) => operation === 'logout'));

  app.fixture.rejectNextLogout(500);
  const failed = await submitLogout(app, action, jar);
  assert.equal(failed.status, 303);
  assertLocation(failed, '/login?error=logout');
  assert.deepEqual(authCookieWrites(failed), [], 'Unexpected Auth failure must keep the local session for retry');
  const warning = await visit('/login?error=logout', jar);
  const warningHtml = await warning.text();
  assert.match(warningHtml, /role="alert"[^>]*>Não foi possível confirmar o encerramento da sessão\. Volte ao estúdio e tente novamente\./);
  assert.match(warningHtml, /<a\b[^>]*href="\/studio"[^>]*>Ir para o estúdio<\/a>/);
  assert.ok(!warningHtml.includes('Synthetic logout failure detail'), 'No fixture Auth error details in the UI');

  const endedRefresh = await refreshToken(jar);
  const retry = await submitLogout(app, logoutAction(await ownerPage(jar)), jar);
  assert.equal(retry.status, 303);
  assertLocation(retry, '/login');
  expectClear(retry, jar);

  for (const path of ['/studio', '/studio/settings', fixtureExport]) {
    const denied = await visit(path, jar);
    assertLocation(denied, '/login');
    assert.ok(!(await denied.text()).includes(privateMarker));
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    const repeat = await submitLogout(app, action, jar);
    assert.equal(repeat.status, 303);
    assertLocation(repeat, '/login');
    assert.deepEqual(authCookieWrites(repeat), [], 'Anonymous/duplicate action should not create cookies');
  }
  assert.deepEqual(app.fixture.events().slice(before)
    .filter(({ operation }) => operation === 'logout').map(({ identity, method, scope }) => ({ identity, method, scope })),
  Array.from({ length: 2 }, () => ({ identity: 'owner', method: 'POST', scope: 'local' })),
  'Only the failure and successful retry should call Auth, both with current-session scope');

  const tryRefresh = (token) => app.fixture.request('/auth/v1/token?grant_type=refresh_token',
    { body: { refresh_token: token } });
  assert.equal((await tryRefresh(endedRefresh)).status, 400, 'The ended session cannot refresh');
  await ownerPage(otherOwner.jar);
  assert.equal((await tryRefresh(await refreshToken(otherOwner.jar))).status, 200,
    'A separate session for the same owner can still refresh');

  const expiredJar = cookieJar(app.fixture.issueSession('owner', { expired: true }));
  const expiredLogout = await submitLogout(app, action, expiredJar);
  assertLocation(expiredLogout, '/login');
  expectClear(expiredLogout, expiredJar);
  assertLocation(await visit('/studio', expiredJar), '/login');

  // The SDK recognizes an already-invalid session and clears the local cookie.
  for (const status of [401, 403, 404]) {
    const invalidJar = cookieJar(app.fixture.issueSession('owner'));
    app.fixture.rejectNextLogout(status);
    const response = await submitLogout(app, action, invalidJar);
    assert.equal(response.status, 303);
    assertLocation(response, '/login');
    expectClear(response, invalidJar);
  }

  // A signed-in non-owner can end only their own session, not see Studio.
  const nonOwnerJar = cookieJar(app.fixture.issueSession('other'));
  assertLocation(await visit('/studio', nonOwnerJar), '/login?error=unauthorized');
  const nonOwner = await submitLogout(app, action, nonOwnerJar);
  assert.equal(nonOwner.status, 303);
  assertLocation(nonOwner, '/login');
  expectClear(nonOwner, nonOwnerJar);
  assertLocation(await submitLogout(app, action, nonOwnerJar), '/login');
  console.log('PASS: Next Studio logout POST, failure/retry, chunk deletion, protected redirects, local scope and session isolation, idempotency, and mismatched Origin rejection');
});
