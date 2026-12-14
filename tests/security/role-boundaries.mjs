import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createChunks } from '@supabase/ssr';
import { articleId, channelVersionId, privateMarker, publicMarker, revisionId } from './mock-auth.mjs';
import { assertLocation, cookieHeader, request } from './http-fixture.mjs';

function sessionHeaders(session) {
  const value = 'base64-' + Buffer.from(JSON.stringify(session)).toString('base64url');
  const chunks = createChunks('sb-127-auth-token', value);
  return { Cookie: cookieHeader(new Map(chunks.map(({ name, value }) => [name, value]))) };
}

export async function checkRoleBoundaries(app, ownerJar) {
  const studioPaths = [
    '/studio', '/studio/articles/new', '/studio/articles/' + articleId,
    '/studio/distribution/' + revisionId, '/studio/settings', '/studio/metrics', '/studio/resume',
  ];
  const withoutLinkedIn = '/studio?linkedin=not_configured';
  const apiPaths = [
    ['GET', '/api/exports/' + channelVersionId, 200],
    ['GET', '/api/linkedin/callback', 303],
    ['POST', '/api/linkedin/connect', 303],
  ];
  const owner = { Cookie: cookieHeader(ownerJar) };
  const manifest = JSON.parse(readFileSync(new URL('../../.next/server/server-reference-manifest.json', import.meta.url), 'utf8'));
  const protectedActions = [
    ['/studio/settings', 'src/features/settings/draft-actions.ts', 'updateSettingsDraft',
      ['identity', 'prepare', 0]],
    ['/studio/settings', 'src/features/settings/draft-actions.ts', 'updateSettingsDraft',
      ['profile', 'save_shared', 0, { content: { github_url: '', linkedin_url: '' } }]],
    ['/studio/resume', 'src/features/resume/actions.ts', 'updateResume', ['prepare', 0]],
    ['/studio/articles/' + articleId, 'src/features/translations/actions.ts', 'requestTranslationAction',
      [revisionId, null, false]],
  ].map(([path, file, name, args]) => {
    const action = Object.entries(manifest.node).find(([, reference]) =>
      reference.filename === file && reference.exportedName === name)?.[0];
    assert.ok(action, 'Expected compiled owner action: ' + name);
    return { path, name, action, args };
  });
  for (const path of studioPaths) {
    const response = await request(path, { headers: owner });
    assert.equal(response.status, 200, path);
    assert.match(response.headers.get('cache-control') ?? '', /no-store/, path);
    const body = await response.text();
    assert.match(body, /<button\b[^>]*>\s*Sair\s*<\/button>/i, path);
    if (path === '/studio/settings') assert.ok(body.includes('Perfil público'), 'Expected the owner settings screen');
  }
  for (const [method, path, status] of apiPaths) {
    const response = await request(path, { method, headers: owner });
    assert.equal(response.status, status, path);
    if (status === 303) assertLocation(response, withoutLinkedIn);
    else assert.ok((await response.text()).includes('Synthetic export draft.'), path);
  }

  const other = sessionHeaders(app.fixture.issueSession('other'));
  const invalid = sessionHeaders({ ...app.fixture.issueSession('owner'), access_token: 'invalid-fixture-token' });
  const cases = [
    ['anonymous', {}, '/login'],
    ['non-owner', other, '/login?error=unauthorized'],
    ['invalid session', invalid, '/login'],
  ];
  for (const [label, headers, destination] of cases) {
    const before = app.fixture.events().length;
    for (const [method, path] of [...studioPaths.map((path) => ['GET', path]), ...apiPaths]) {
      const response = await request(path, { method, headers });
      assertLocation(response, destination);
      assert.match(response.headers.get('cache-control') ?? '', /no-store/, label + ' ' + path);
      assert.ok(!(await response.text()).includes(privateMarker), label + ' ' + path);
    }

    for (const { path, name, action, args } of protectedActions) {
      const save = await request(path, {
        method: 'POST', headers: { ...headers, Origin: app.appOrigin, 'Next-Action': action, 'Content-Type': 'text/plain;charset=UTF-8' },
        body: JSON.stringify(args),
      });
      const actionRedirect = save.headers.get('x-action-redirect');
      // Hydrated Server Actions may return the redirect in Flight metadata.
      const context = label + ' ' + name;
      if (actionRedirect) {
        assert.ok([200, 303].includes(save.status), context);
        assert.equal(actionRedirect.split(';')[0], destination, context);
      } else {
        assert.equal(save.status, 303, context);
        assertLocation(save, destination);
      }
    }

    const events = app.fixture.events().slice(before);
    assert.ok(events.every(({ path }) => !path.startsWith('/rest/v1/') || path === '/rest/v1/owners'),
      label + ' must not reach editorial data or mutation endpoints');
    if (label !== 'anonymous') {
      const identity = label === 'non-owner' ? 'other' : 'anonymous';
      assert.ok(events.some((event) => event.operation === 'user' && event.identity === identity),
        label + ' expected fixture Auth decision');
    }
  }
  for (const authorization of [undefined, 'Bearer invalid-fixture-worker']) {
    const before = app.fixture.events().length;
    const response = await request('/api/internal/worker', {
      method: 'POST', headers: authorization ? { Authorization: authorization } : {},
    });
    assert.equal(response.status, 401);
    assert.equal(app.fixture.events().length, before, 'unauthorized worker must not reach the fixture');
  }
  const published = await request('/pt/artigos/fixture-published');
  assert.equal(published.status, 200);
  const body = await published.text();
  assert.ok(body.includes(publicMarker) && !body.includes(privateMarker));
  const unpublished = await request('/pt/artigos/fixture-private');
  assert.equal(unpublished.status, 404);
  assert.ok(!(await unpublished.text()).includes(privateMarker));
  for (const path of ['/pt', '/en', '/pt/blog', '/en/blog', '/pt/rss.xml', '/en/rss.xml', '/sitemap.xml']) {
    const response = await request(path);
    assert.equal(response.status, 200, path);
    assert.ok(!(await response.text()).includes(privateMarker), path);
  }
  console.log('PASS: 4 identities × 7 Studio routes and 3 protected APIs; 12 denied prepare/save actions, 2 denied worker requests, 9 public draft-exclusion checks');
}
