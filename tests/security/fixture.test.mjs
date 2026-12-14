import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:net';
import { test } from 'node:test';

const load = () => import('./mock-auth.mjs');

test('fixture rejects a hosted target and duplicate test identities', async () => {
  const { startMockAuth, readFixtureConfig } = await load();
  assert.throws(() => readFixtureConfig({ NEXT_PUBLIC_SUPABASE_URL: 'https://example.test' }), /loopback/);
  await assert.rejects(startMockAuth({ ownerId: 'same', otherId: 'same' }), /distinct/);
});

test('fixture fails closed if the application port is occupied', async (t) => {
  const { assertPortAvailable } = await load();
  const occupied = createServer();
  await new Promise((resolve) => occupied.listen(0, '127.0.0.1', resolve));
  t.after(() => occupied.close());
  await assert.rejects(assertPortAvailable(occupied.address().port), /occupied/);
});

test('local PKCE issues a session, refresh rotates it, and logout revokes refresh', async (t) => {
  const { startMockAuth, appOrigin, privateMarker } = await load();
  const fixture = await startMockAuth({ port: 0 });
  t.after(fixture.close);
  const verifier = 'readline-local-test-verifier';
  const query = new URLSearchParams({
    provider: 'google',
    redirect_to: appOrigin + '/auth/callback',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 's256',
  });
  const response = await fetch(fixture.origin + '/auth/v1/authorize?' + query, { redirect: 'manual' });
  assert.equal(response.status, 303);
  const callback = new URL(response.headers.get('location'));
  assert.equal(callback.origin, appOrigin);
  const auth_code = callback.searchParams.get('code');
  const exchange = await fixture.request('/auth/v1/token?grant_type=pkce', { body: { auth_code, code_verifier: verifier } });
  assert.equal(exchange.status, 200);
  const session = await exchange.json();
  const data = await fixture.request('/rest/v1/articles', { session });
  assert.match(await data.text(), new RegExp(privateMarker));
  const refreshed = await fixture.request('/auth/v1/token?grant_type=refresh_token', { body: { refresh_token: session.refresh_token } });
  assert.equal(refreshed.status, 200);
  const fresh = await refreshed.json();
  assert.ok(fresh.refresh_token !== session.refresh_token, "Expected fixture refresh rotation");
  assert.equal((await fixture.request('/auth/v1/logout?scope=local', { method: 'POST', session: fresh })).status, 204);
  assert.equal((await fixture.request('/auth/v1/token?grant_type=refresh_token', { body: { refresh_token: fresh.refresh_token } })).status, 400);
  const audit = fixture.events();
  assert.deepEqual(audit.map(({ operation }) => operation), ['authorize', 'pkce', 'read', 'refresh', 'logout', 'refresh']);
  assert.ok(!JSON.stringify(audit).includes(fresh.refresh_token));
});

test('no article writes or provider redirects are allowed by the mock', async (t) => {
  const { startMockAuth } = await load();
  const fixture = await startMockAuth({ port: 0 });
  t.after(fixture.close);
  assert.equal((await fixture.request('/rest/v1/articles', { method: 'POST', body: {} })).status, 405);
  assert.equal((await fixture.request('/auth/v1/authorize?provider=google&redirect_to=https://example.test')).status, 400);
  await assert.rejects(fixture.request('https://example.test'), /loopback/);
});

test('fixture shutdown escalates when a child ignores SIGTERM', { skip: process.platform === 'win32' }, async () => {
  const { spawn } = await import('node:child_process');
  const { once } = await import('node:events');
  const { stopFixtureChild } = await load();
  const child = spawn(process.execPath, ['-e', 'process.on("SIGTERM", () => {}); console.log("ready"); setInterval(() => {}, 1000);']);
  try {
    await once(child.stdout, 'data');
    const exit = once(child, 'exit');
    await stopFixtureChild(child, { graceMs: 40, forceMs: 1500 });
    assert.deepEqual(await exit, [null, 'SIGKILL']);
  } finally {
    child.kill('SIGKILL');
  }
});

test('fixture build rejects a stuck child within its configured budget', async () => {
  const { spawn } = await import('node:child_process');
  const { waitForFixtureBuild } = await load();
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000);']);
  try {
    await assert.rejects(waitForFixtureBuild(child, { timeoutMs: 40 }), /build timed out/);
  } finally {
    child.kill('SIGKILL');
  }
});

test('an interrupted fixture runner exits nonzero without a completed test', { timeout: 30_000, skip: process.platform === 'win32' }, async () => {
  const { spawn } = await import('node:child_process');
  const { once } = await import('node:events');
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    import { runWithFixtureApp } from './tests/security/mock-auth.mjs';
    await runWithFixtureApp(async () => {
      process.stdout.write('fixture-test-started\\n');
      await new Promise(() => {});
    });
  `]);
  try {
    const exit = once(child, 'exit');
    const started = new Promise((resolve) => {
      let stdout = '';
      child.stdout.on('data', (chunk) => {
        stdout += chunk;
        if (stdout.includes('fixture-test-started')) resolve(true);
      });
    });
    assert.equal(await Promise.race([started, exit.then(() => false)]), true, 'fixture never reached its task');
    child.kill('SIGTERM');
    const [status, signal] = await exit;
    assert.equal(signal, null, 'expected the runner to clean up and exit normally');
    assert.equal(status, 1, 'interrupted assertions must not be reported as a pass');
    const { assertPortAvailable } = await load();
    await assertPortAvailable(3039);
    await assertPortAvailable(54389);
  } finally {
    child.kill('SIGKILL');
  }
});
