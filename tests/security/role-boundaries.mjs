import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createChunks } from '@supabase/ssr';
import { articleId, privateMarker, publicMarker } from './mock-auth.mjs';
import { assertLocation, cookieHeader, request } from './http-fixture.mjs';

function sessionHeaders(session) {
  const value = 'base64-' + Buffer.from(JSON.stringify(session)).toString('base64url');
  const chunks = createChunks('sb-127-auth-token', value);
  return { Cookie: cookieHeader(new Map(chunks.map(({ name, value }) => [name, value]))) };
}

export async function checkRoleBoundaries(app, ownerJar) {
  const studioPaths = [
    '/studio', '/studio/articles/new', '/studio/articles/' + articleId,
    '/studio/settings', '/studio/metrics', '/studio/resume',
  ];
  const apiPaths = [
    ['GET', '/api/exports/00000000-0000-4000-8000-000000000004', 404],
    ['GET', '/api/linkedin/callback', 404],
    ['POST', '/api/linkedin/connect', 404],
  ];
  const owner = { Cookie: cookieHeader(ownerJar) };
  const manifest = JSON.parse(readFileSync(new URL('../../.next/server/server-reference-manifest.json', import.meta.url), 'utf8'));
  const retiredActions = new Set([
    'readPublishedTranslationAction', 'requestPublishedTranslationAction', 'changePublishedTranslationAction',
    'requestAdaptationAction', 'recordManualPublicationAction', 'editChannelDraftAction',
    'saveRevisionAction', 'disconnectLinkedInAction', 'approveLinkedInAction', 'confirmLinkedInAction', 'decideFindingAction',
  ]);
  assert.ok(Object.values(manifest.node).every(({ exportedName }) => !retiredActions.has(exportedName)),
    'a cached owner client cannot invoke a retired Server Action');
  const protectedActions = [
    ['/studio/settings', 'src/features/settings/draft-actions.ts', 'saveSettingsSection',
      [{ section: 'profile', revision: 0, locale: 'pt', localized: { title: 'Dados sintéticos', bio: '' },
        shared: { github_url: '', linkedin_url: '' } }]],
    ['/studio/settings', 'src/features/interface-language/actions.ts', 'saveInterfaceLocale', ['pt', 'en']],
    ['/studio/articles/' + articleId, 'src/features/articles/actions.ts', 'saveWorkingArticleAction',
      [{ articleId, locale: 'pt', title: 'Dados sintéticos', slug: '', body: 'Rascunho', tags: [], sourceRevisionId: null },
        null, null, false]],
    ['/studio/resume', 'src/features/resume/actions.ts', 'updateResume', [{ action: 'publish', revision: 0 }]],
    ['/studio/resume', 'src/features/resume/actions.ts', 'updateResume',
      [{ action: 'withdraw', revision: 0, publishedAt: '2026-01-01T00:00:00.000001Z' }]],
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
    if (path === '/studio/articles/' + articleId) {
      assert.match(body, /Private exact published Markdown/);
      assert.match(body, /private-edition-url/);
      assert.doesNotMatch(body, /Versão em|Gerar versão|Cancelar tradução|Configure o Gemini e o orçamento para gerar uma tradução/);
      assert.match(body, /Revisar artigo/);
      assert.equal((body.match(/<textarea\b/g) ?? []).length, 1, 'only the original Markdown editor is rendered');
    }
    if (path === '/studio/resume') {
      assert.match(body, /Active private CV draft/);
      assert.doesNotMatch(body, /Retired private CV candidate/);
      assert.match(body, /<legend>Conteúdo<\/legend>/);
      assert.match(body, /<textarea\b[^>]*lang="en-US"/);
      assert.doesNotMatch(body, /Original · (?:<!-- -->)?Inglês/);
      assert.doesNotMatch(body, /Preparar publicação|Tradução e revisão/);
      assert.equal((body.match(/<textarea\b/g) ?? []).length, 1);
    }
    assert.match(body, /<button\b[^>]*>\s*Sair\s*<\/button>/i, path);
    if (path === '/studio/settings') {
      assert.match(body, /Perfil público/);
      assert.equal((body.match(/>Salvar e publicar<\/button>/g) ?? []).length, 2, 'one action in each mounted settings section');
      assert.doesNotMatch(body, /Preparar publicação|Tradução e revisão|Histórico privado/);
    }
  }
  for (const [method, path, status] of apiPaths) {
    const response = await request(path, { method, headers: owner });
    assert.equal(response.status, status, path);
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
    for (const [method, path] of [...studioPaths.map((path) => ['GET', path])]) {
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
    assert.ok(events.every(({ method, path }) => !path.startsWith('/rest/v1/') || path === '/rest/v1/owners'
      || (method === 'GET' && ['/rest/v1/site_interface_language', '/rest/v1/site_settings'].includes(path))),
      label + ' must not reach editorial data or mutation endpoints: ' + JSON.stringify(events));
    if (label !== 'anonymous') {
      const identity = label === 'non-owner' ? 'other' : 'anonymous';
      assert.ok(events.some((event) => event.operation === 'user' && event.identity === identity),
        label + ' expected fixture Auth decision');
    }
  }
  const settings = protectedActions.find(({ name }) => name === 'saveSettingsSection');
  const beforeSettings = app.fixture.events().length;
  const originless = await request(settings.path, {
    method: 'POST', headers: { ...owner, 'Next-Action': settings.action, 'Content-Type': 'text/plain;charset=UTF-8' },
    body: JSON.stringify(settings.args),
  });
  assert.equal(originless.status, 200);
  assert.match(await originless.text(), /Apenas o proprietário pode alterar as configurações/);
  assert.ok(app.fixture.events().slice(beforeSettings).every(({ path }) => path !== '/rest/v1/rpc/save_settings_section_v3'),
    'originless request must never reach the settings publication RPC');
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
  for (const path of ['/pt', '/pt/blog', '/pt/rss.xml', '/sitemap.xml']) {
    const response = await request(path);
    assert.equal(response.status, 200, path);
    assert.ok(!(await response.text()).includes(privateMarker), path);
  }
  console.log(`PASS: 4 identities × 7 Studio routes and 3 protected APIs; ${protectedActions.length * cases.length} denied Studio actions, 2 denied worker requests, 9 public draft-exclusion checks`);
}
