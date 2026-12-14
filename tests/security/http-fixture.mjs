import assert from 'node:assert/strict';
import { appOrigin, mockOrigin } from './mock-auth.mjs';

export function request(url, options = {}) {
  const target = new URL(url, appOrigin);
  if (![appOrigin, mockOrigin].includes(target.origin)) throw new Error('Refusing a non-fixture destination.');
  return fetch(target, { ...options, redirect: 'manual' });
}

export function assertLocation(response, expected) {
  assert.ok(response.status >= 300 && response.status < 400, 'Expected a redirect');
  const actual = new URL(response.headers.get('location'), appOrigin);
  assert.ok(actual.href === appOrigin + expected, 'Unexpected local redirect destination: ' + actual.origin + actual.pathname);
}

function* responseCookies(response) {
  for (const cookie of response.headers.getSetCookie()) {
    const [pair, ...raw] = cookie.split(';').map((part) => part.trim());
    const separator = pair.indexOf('=');
    const key = pair.slice(0, separator);
    const value = pair.slice(separator + 1);
    const flags = raw.map((part) => part.toLowerCase());
    const age = raw.find((part) => /^max-age=/i.test(part));
    const expiry = raw.find((part) => /^expires=/i.test(part));
    const maxAge = age === undefined ? null : Number(age.slice('max-age='.length));
    const expired = maxAge === 0 || (maxAge === null && expiry !== undefined
      && Date.parse(expiry.slice('expires='.length)) <= Date.now());
    yield { key, value, maxAge, expired, attributes: {
      httpOnly: flags.includes('httponly'),
      sameSiteLax: flags.includes('samesite=lax'),
      secure: flags.includes('secure'),
      pathRoot: flags.includes('path=/'),
      hostOnly: !flags.some((flag) => flag.startsWith('domain=')),
    } };
  }
}

export function authCookieWrites(response) {
  return Array.from(responseCookies(response), ({ key, maxAge, expired, attributes }) =>
    ({ key, maxAge, expired, ...attributes })).filter(({ key }) => key.startsWith('sb-'));
}

export function setCookies(response, jar) {
  const attributes = [];
  for (const cookie of responseCookies(response)) {
    const { key, value, expired } = cookie;
    if (expired || value === '') jar.delete(key);
    else jar.set(key, value);
    if (key.startsWith('sb-') && !expired && value !== '') attributes.push(cookie.attributes);
  }
  return attributes;
}

export function cookieHeader(jar) {
  return [...jar].map(([key, value]) => key + '=' + value).join('; ');
}

export async function beginSignIn(app, identity) {
  app.fixture.nextSignIn(identity);
  const login = await request('/login');
  const html = await login.text();
  const action = html.match(/<input\b[^>]*\bname="(\$ACTION_ID_[^"]+)"[^>]*>/);
  assert.ok(action, 'Expected a server-rendered Google sign-in form');
  const jar = new Map();
  const form = new FormData();
  form.set(action[1], '');
  const initiated = await request('/login', { method: 'POST', headers: { Origin: appOrigin }, body: form });
  assert.equal(initiated.status, 303);
  const pkceAttributes = setCookies(initiated, jar);
  assert.ok(pkceAttributes.length > 0, 'The login form must set a verifier cookie');
  const provider = new URL(initiated.headers.get('location'), appOrigin);
  assert.ok(provider.origin === mockOrigin, 'Login must start at the synthetic provider');
  const authorized = await request(provider);
  assert.equal(authorized.status, 303);
  const callback = new URL(authorized.headers.get('location'), appOrigin);
  assert.ok(callback.origin === appOrigin && callback.pathname === '/auth/callback', 'Expected the app callback');
  return { jar, initiated, callback, pkceAttributes };
}

export async function signIn(app, identity) {
  const authEventsBefore = app.fixture.events().length;
  const { jar, initiated, callback, pkceAttributes } = await beginSignIn(app, identity);
  const completed = await request(callback, { headers: { Cookie: cookieHeader(jar) } });
  const sessionAttributes = setCookies(completed, jar);
  const events = app.fixture.events().slice(authEventsBefore);
  for (const operation of ['authorize', 'pkce']) {
    assert.ok(events.some((event) => event.operation === operation && event.identity === identity),
      'Expected fixture ' + operation + ' call for ' + identity);
  }
  return { jar, initiated, completed, pkceAttributes, sessionAttributes };
}
