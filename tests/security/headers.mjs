import assert from 'node:assert/strict';
import { setTimeout } from 'node:timers/promises';
import { createChunks } from '@supabase/ssr';
import { channelVersionId, mockOrigin, privateMarker, runWithFixtureApp } from './mock-auth.mjs';
import { assertLocation, authCookieWrites, cookieHeader, request, setCookies, signIn } from './http-fixture.mjs';

const localTls = process.argv.includes('--local-tls');
const httpsSite = localTls || process.argv.includes('--https-site');

function assertBaseline(response) {
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff', 'baseline nosniff');
  assert.equal(response.headers.get('x-frame-options'), 'DENY');
  assert.match(response.headers.get('referrer-policy') ?? '', /^(strict-origin-when-cross-origin|no-referrer)$/);
  assert.equal(response.headers.get('strict-transport-security'), httpsSite ? 'max-age=31536000' : null,
    'HSTS depends on configured external origin, not the local transport');
}

function assertPrivate(response) {
  assertBaseline(response);
  assert.match(response.headers.get('cache-control') ?? '', /\bno-store\b/);
}

function assertPolicy(response) {
  const csp = response.headers.get('content-security-policy');
  assert.ok(csp, 'expected enforced CSP');
  const nonce = csp.match(/'nonce-([A-Za-z0-9+/]+={0,2})'/)?.[1];
  assert.ok(nonce && Buffer.from(nonce, 'base64').length >= 16, 'expected random-looking nonce');
  const directives = csp.split('; ');
  assert.equal(directives.filter(d => d.startsWith('script-src ')).length, 1);
  assert.ok(directives.includes(`script-src 'self' 'nonce-${nonce}' 'strict-dynamic'`));
  assert.ok(directives.includes("frame-ancestors 'none'"));
  assert.ok(directives.includes("object-src 'none'"));
  assert.ok(directives.includes(`form-action 'self' ${mockOrigin} https://accounts.google.com https://www.linkedin.com`));
  assert.equal(response.headers.get('x-nonce'), null, 'nonce is forwarded internally, not as a separate response header');
  return nonce;
}

async function assertDocument(response, lang) {
  assertBaseline(response);
  const nonce = assertPolicy(response);
  assert.match(response.headers.get('cache-control') ?? '', /\bno-store\b/, 'nonce-bearing HTML must not be cached');
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, new RegExp(`<html lang="${lang}"`));
  const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)];
  assert.ok(scripts.some(([, , body]) => body.includes('readline-editorial-theme')), 'theme bootstrap script');
  assert.ok(scripts.some(([, attrs]) => attrs.includes('/_next/static')), 'framework bundle script');
  assert.ok(scripts.some(([, , body]) => body.includes('self.__next_f')), 'inline Next stream script');
  for (const [, attrs] of scripts) assert.equal(attrs.match(/\bnonce="([^"]+)"/)?.[1], nonce);
  return { nonce, html };
}

await runWithFixtureApp(async (app) => {
  let ready;
  for (let i = 0; i < 80; i++) {
    ready = await request('/login').catch(() => undefined);
    if (ready) break;
    if (await Promise.race([app.done.then(() => true), setTimeout(0, false)])) {
      throw new Error('Production server exited before readiness.');
    }
    await setTimeout(250);
  }
  assert.ok(ready?.ok, 'fixture app should be ready');
  if (httpsSite) {
    // No OAuth redirects in this mode: verify headers over the HTTP transport
    // Next would use behind external TLS termination.
    assertPrivate(ready);
    await assertDocument(ready, 'pt-BR');
    assertBaseline(await request('/en', { headers: { 'x-forwarded-proto': 'http' } }));
    console.log('PASS: configured HTTPS production emits exactly max-age=31536000 over local HTTP transport');
    if (localTls) {
      const { loopbackTlsRequest } = await import('./loopback-tls.mjs');
      const sessionKey = 'sb-127-auth-token';
      const session = app.fixture.issueSession('owner', { expired: true, largeOnRefresh: true });
      const encoded = 'base64-' + Buffer.from(JSON.stringify(session)).toString('base64url');
      const jar = new Map(createChunks(sessionKey, encoded).map(({ name, value }) => [name, value]));
      const rotated = await loopbackTlsRequest(app, '/studio', { Cookie: cookieHeader(jar) });
      assertPrivate(rotated);
      assert.ok((await assertDocument(rotated, 'pt-BR')).html.includes(privateMarker));
      const writes = authCookieWrites(rotated);
      assert.ok(writes.some(({ key, expired }) => key === sessionKey && expired), 'expected a stale-cookie deletion');
      assert.ok(writes.filter(({ expired }) => !expired).length > 1, 'expected refreshed session chunks');
      assert.ok(writes.every(({ httpOnly, secure, sameSiteLax, pathRoot, hostOnly }) =>
        httpOnly && secure && sameSiteLax && pathRoot && hostOnly), 'expected secure auth-cookie attributes over TLS');
      assert.ok(app.fixture.events().some(({ operation, identity }) => operation === 'refresh' && identity === 'owner'));
      console.log('PASS: trusted loopback TLS, Secure attributes on rotated auth chunks and deletion, anti-framing headers');
    }
    return;
  }
  assertPrivate(ready);
  const first = await assertDocument(ready, 'pt-BR');
  const forged = await request('/login', { headers: {
    'x-nonce': 'forged-inbound-nonce',
    'x-forwarded-proto': 'https',
    'Content-Security-Policy': "script-src 'nonce-forged-inbound-nonce'; frame-ancestors *",
  } });
  const second = await assertDocument(forged, 'pt-BR');
  assert.notEqual(first.nonce, second.nonce);
  assert.ok(!second.html.includes('forged-inbound-nonce'));
  const root = await request('/');
  assertLocation(root, '/pt');
  assertBaseline(root);
  assertPolicy(root);
  await assertDocument(await request('/pt'), 'pt-BR');
  const legacy = await request('/en');
  assertLocation(legacy, '/pt');
  assertBaseline(legacy);
  await assertDocument(await request('/en/articles/english-original'), 'pt-BR');
  const rsc = await request('/pt?_rsc=', { headers: { rsc: '1' } });
  assertBaseline(rsc);
  assert.match(rsc.headers.get('content-type') ?? '', /^text\/x-component/);
  const font = await request('/fonts/geist.woff2');
  assert.equal(font.status, 200);
  assertBaseline(font);
  assert.equal(font.headers.get('content-security-policy'), null);
  const oldRss = await request('/en/rss.xml');
  assertLocation(oldRss, '/pt/rss.xml');
  assertBaseline(oldRss);
  const rss = await request('/pt/rss.xml');
  assertBaseline(rss);
  assert.equal(rss.headers.get('content-security-policy'), null);
  // A missing asset or handler can resolve to an App Router HTML 404.
  for (const path of ['/api', '/fonts/missing.woff2', '/auth/callback/missing', '/_next/missing']) {
    const response = await request(path, { headers: {
      'x-nonce': 'forged-inbound-nonce',
      'Content-Security-Policy': "script-src 'nonce-forged-inbound-nonce'",
    } });
    assert.equal(response.status, 404, path);
    assertBaseline(response);
    assert.match(response.headers.get('content-type') ?? '', /^text\/html/, path);
    const nonce = assertPolicy(response);
    const html = await response.text();
    assert.ok(!html.includes('forged-inbound-nonce'), path);
    const scripts = [...html.matchAll(/<script\b([^>]*)>/g)];
    assert.ok(scripts.length > 0, path);
    for (const [, attrs] of scripts) assert.equal(attrs.match(/\bnonce="([^"]+)"/)?.[1], nonce, path);
  }
  const denied = await request('/studio');
  assertLocation(denied, '/login');
  assertPrivate(denied);
  assertPolicy(denied);
  const badCallback = await request('/auth/callback');
  assertLocation(badCallback, '/login?error=auth');
  assertPrivate(badCallback);
  assert.equal(badCallback.headers.get('referrer-policy'), 'no-referrer');

  const { initiated, completed, jar } = await signIn(app, 'owner');
  assertPrivate(initiated);
  assertPrivate(completed);
  assert.equal(completed.headers.get('referrer-policy'), 'no-referrer');
  assertLocation(completed, '/studio');
  const owner = await request('/studio', { headers: { cookie: cookieHeader(jar) } });
  assertPrivate(owner);
  assert.ok((await assertDocument(owner, 'pt-BR')).html.includes(privateMarker));
  assertPrivate(await request('/api/linkedin/connect', { method: 'POST', headers: { cookie: cookieHeader(jar) } }));
  assertPrivate(await request('/api/linkedin/callback', { headers: { cookie: cookieHeader(jar) } }));
  assertPrivate(await request('/api/internal/worker', { method: 'POST' }));
  for (const [format, type] of [['html', 'text/html'], ['md', 'text/markdown']]) {
    const exported = await request(`/api/exports/${channelVersionId}?format=${format}`, { headers: { cookie: cookieHeader(jar) } });
    assert.equal(exported.status, 200);
    assertPrivate(exported);
    assert.equal(exported.headers.get('content-type'), type + '; charset=utf-8');
    assert.equal(exported.headers.get('content-disposition'), `attachment; filename="channel-${channelVersionId}.${format}"`);
    assert.ok((await exported.text()).includes('Synthetic export draft.'));
  }

  const sessionKey = 'sb-127-auth-token';
  const session = app.fixture.issueSession('owner', { expired: true, largeOnRefresh: true });
  const encoded = 'base64-' + Buffer.from(JSON.stringify(session)).toString('base64url');
  const expired = new Map(createChunks(sessionKey, encoded).map(({ name, value }) => [name, value]));
  const rotated = await request('/studio', { headers: { cookie: cookieHeader(expired) } });
  assertPrivate(rotated);
  assert.ok((await assertDocument(rotated, 'pt-BR')).html.includes(privateMarker));
  const writes = authCookieWrites(rotated);
  assert.ok(writes.some(({ key, expired }) => key === sessionKey && expired), 'stale cookie deletion survives');
  assert.ok(writes.filter(({ expired }) => !expired).length > 1, 'replacement chunks survive');
  assert.ok(writes.every(({ httpOnly, sameSiteLax, pathRoot, hostOnly }) => httpOnly && sameSiteLax && pathRoot && hostOnly));
  setCookies(rotated, expired);
  const studioRsc = await request('/studio?_rsc=', { headers: { rsc: '1', cookie: cookieHeader(expired) } });
  assertPrivate(studioRsc);
  assert.match(studioRsc.headers.get('content-type') ?? '', /^text\/x-component/);
  assert.ok((await studioRsc.text()).includes(privateMarker));
  console.log('PASS: production CSP/nonce, spoof rejection, baseline/no-store, PT/EN, RSC, callback and rotated cookies');
}, { httpsSite });
