import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { startEditorialDb, editorialEndpoint, editorialArticleEndpoint } from './editorial-db.mjs';

const host = '127.0.0.1';
const appPort = 3039;
const mockPort = 54389;
export const appOrigin = 'http://localhost:' + appPort;
export const mockOrigin = 'http://' + host + ':' + mockPort;
export const articleId = '00000000-0000-4000-8000-000000000003';
export const revisionId = '00000000-0000-4000-8000-000000000005';
export const privateMarker = 'Synthetic Studio article marker';
export const publicMarker = 'Synthetic published article marker';
const fixtureDate = '2026-01-01T00:00:00.000Z';
const draft = { id: revisionId, article_id: articleId, locale: 'pt', title: privateMarker,
  slug: 'fixture-private', body: privateMarker, tags: [], hash: 'fixture', created_at: fixtureDate };
const snapshot = { ...draft, title: publicMarker, slug: 'fixture-published', body: publicMarker,
  revision_id: revisionId, published_at: fixtureDate, edition_kind: 'legacy', source_revision_id: null };
const englishOriginal = { ...snapshot, id: '00000000-0000-4000-8000-000000000021',
  article_id: '00000000-0000-4000-8000-000000000022', revision_id: '00000000-0000-4000-8000-000000000023',
  locale: 'en', slug: 'english-original', title: 'Real English original' };
const resumeLocale = { summary: '', experience: [], education: [], skills: [] };
const root = fileURLToPath(new URL('../../', import.meta.url));
const ownerUuid = '00000000-0000-4000-8000-000000000001';
const otherUuid = '00000000-0000-4000-8000-000000000002';

export function readFixtureConfig(env = process.env) {
  for (const [key, origin] of [['NEXT_PUBLIC_SUPABASE_URL', mockOrigin], ['SITE_URL', appOrigin]]) {
    if (env[key] !== undefined && env[key] !== origin) {
      throw new Error(key + ' must be the dedicated loopback origin ' + origin);
    }
  }
  return { appOrigin, mockOrigin };
}

async function listen(server, port) {
  server.listen({ port, host, exclusive: true });
  await once(server, 'listening');
}

function close(server) {
  return new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
    server.closeAllConnections();
  });
}

export async function assertPortAvailable(port) {
  const probe = createServer();
  try {
    await listen(probe, port);
  } catch (error) {
    if (error.code === 'EADDRINUSE') throw new Error('Loopback port ' + port + ' is occupied.');
    throw error;
  }
  await close(probe);
}

function json(response, status, payload) {
  response.writeHead(status, {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
  });
  response.end(JSON.stringify(payload));
}

async function readBody(request) {
  let body = '';
  for await (const chunk of request) {
    body += chunk.toString();
    if (body.length > 16_384) throw new Error('Fixture request body is too large.');
  }
  return JSON.parse(body || '{}');
}

export async function startMockAuth({
  port = mockPort, ownerId = ownerUuid, otherId = otherUuid, editorial = false,
  articleFixture = process.env.READLINE_EDITORIAL_ARTICLE === '1',
} = {}) {
  if (ownerId === otherId) throw new Error('Fixture identities must be distinct.');
  const users = Object.fromEntries([['owner', ownerId], ['other', otherId]].map(([role, id]) => [role, {
    id, aud: 'authenticated', role: 'authenticated', email: role + '@example.test',
    app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00.000Z',
  }]));
  const codes = new Map();
  const access = new Map();
  const refresh = new Map();
  const events = [];
  let nextLogin = 'owner';
  let nextLogoutRejection;
  let publicProfile = null;
  let publicResume = null;
  let alternateEdition = null;
  let reviewDetailsFault = null;
  let diagnosticsFault = false;
  let delayNextDraftSave = false;
  let failNextDraftSave = false;
  let delayNextPublicationRead = false;
  const editorialDb = editorial || articleFixture ? await startEditorialDb(ownerId, otherId, articleFixture ? draft : null) : null;

  function issueSession(role, options = {}) {
    if (!Object.hasOwn(users, role)) throw new Error('Unknown fixture identity.');
    const expires_in = options.expired ? -120 : 3600;
    const expires_at = Math.floor(Date.now() / 1000) + expires_in;
    const access_token = randomUUID();
    const refresh_token = randomUUID();
    access.set(access_token, { role, refresh_token, expires_at });
    refresh.set(refresh_token, { role, large: options.largeOnRefresh });
    const user = options.large
      ? { ...users[role], user_metadata: { fixturePadding: 'x'.repeat(3500) } }
      : users[role];
    return { access_token, refresh_token, user, expires_in, expires_at, token_type: 'bearer' };
  }

  const server = createServer((request, response) => {
    handle(request, response).catch(() => {
      if (!response.headersSent) json(response, 400, { message: 'Invalid fixture request.' });
      else response.end();
    });
  });

  async function handle(request, response) {
    const url = new URL(request.url, mockOrigin);
    const path = url.pathname;
    const method = request.method;
    const token = request.headers.authorization?.replace(/^Bearer /i, '');
    const current = access.get(token);
    const role = current && current.expires_at > Date.now() / 1000 ? current.role : 'anonymous';
    const record = (operation, identity = role) => events.push({ operation, method, path, identity });

    // Only the isolated Playwright runner needs to select a non-owner in
    // another process. This endpoint is on the disposable loopback fixture.
    // A real HTTP response at the other loopback origin, not a synthetic
    // Playwright fulfill response (which Chromium may classify as public
    // address space and block the frame before testing CSP).
    if (method === 'GET' && path === '/__fixture/frame-probe') {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      return response.end('<!doctype html><title>Frame probe</title><iframe src="' + appOrigin + '/login"></iframe>');
    }
    if (method === 'POST' && path === '/__fixture/next-sign-in-other') {
      nextLogin = 'other';
      response.writeHead(204);
      return response.end();
    }
    if (method === 'GET' && path === '/auth/v1/authorize') {
      record('authorize', nextLogin);
      if (url.searchParams.get('provider') !== 'google'
        || url.searchParams.get('redirect_to') !== appOrigin + '/auth/callback'
        || url.searchParams.get('code_challenge_method')?.toLowerCase() !== 's256'
        || !url.searchParams.get('code_challenge')) {
        return json(response, 400, { message: 'Use the local PKCE callback.' });
      }
      const code = randomUUID();
      codes.set(code, { challenge: url.searchParams.get('code_challenge'), role: nextLogin });
      nextLogin = 'owner';
      const callback = new URL('/auth/callback', appOrigin);
      callback.searchParams.set('code', code);
      response.writeHead(303, { Location: callback.href, 'Cache-Control': 'no-store' });
      return response.end();
    }
    if (method === 'POST' && path === '/auth/v1/token') {
      const body = await readBody(request);
      if (url.searchParams.get('grant_type') === 'pkce') {
        const recordForCode = codes.get(body.auth_code);
        record('pkce', recordForCode?.role);
        if (recordForCode && typeof body.code_verifier === 'string' &&
          createHash('sha256').update(body.code_verifier).digest('base64url') === recordForCode.challenge) {
          codes.delete(body.auth_code);
          return json(response, 200, issueSession(recordForCode.role));
        }
        return json(response, 400, { code: 'validation_failed', message: 'Invalid fixture PKCE exchange.' });
      }
      if (url.searchParams.get('grant_type') === 'refresh_token') {
        const nextSession = refresh.get(body.refresh_token);
        record('refresh', nextSession?.role);
        if (nextSession) {
          refresh.delete(body.refresh_token);
          return json(response, 200, issueSession(nextSession.role, { large: nextSession.large }));
        }
        return json(response, 400, { code: 'refresh_token_not_found', message: 'Fixture refresh token not found.' });
      }
    }
    if (method === 'GET' && path === '/auth/v1/user') {
      record('user');
      if (role !== 'anonymous') return json(response, 200, users[role]);
      return json(response, 403, { code: 'bad_jwt', message: 'No valid fixture user.' });
    }
    if (method === 'POST' && path === '/auth/v1/logout') {
      const requestedScope = url.searchParams.get('scope');
      const scope = ['local', 'global', 'others'].includes(requestedScope) ? requestedScope : 'unknown';
      events.push({ operation: 'logout', method, path, identity: role, scope });
      if (role === 'anonymous') return json(response, 403, { code: 'session_not_found', message: 'No fixture session.' });
      if (nextLogoutRejection) {
        const status = nextLogoutRejection;
        nextLogoutRejection = undefined;
        if (status !== 500) refresh.delete(current.refresh_token);
        return json(response, status, { message: 'Synthetic logout failure detail' });
      }
      refresh.delete(current.refresh_token);
      response.writeHead(204);
      return response.end();
    }
    if (path.startsWith('/rest/v1/')) {
      if (articleFixture && method === 'POST' && path === '/rest/v1/diagnostics_fixture_fault') {
        const { mode } = await readBody(request);
        if (typeof mode !== 'boolean') return json(response, 400, { message: 'Invalid fixture mode.' });
        diagnosticsFault = mode;
        return json(response, 200, { mode });
      }
      if (diagnosticsFault && path === '/rest/v1/rpc/owner_operational_diagnostics') {
        return json(response, 500, { message: 'Synthetic diagnostics read error.' });
      }
      if (articleFixture && method === 'POST' && path === '/rest/v1/editorial_fixture_fault') {
        const { mode, articleId } = await readBody(request);
        if (mode === 'ambiguous-removal-fixture') {
          return json(response, 200, { id: await editorialDb.seedAmbiguousRemoval() });
        }
        if (mode === 'complete-factual') {
          await editorialDb.completeFactual(articleId);
          return json(response, 200, { mode });
        }
        if (mode === 'factual-job') return json(response, 200, await editorialDb.getFactualJob(articleId));
        if (mode === 'complete-editorial' || mode === 'complete-editorial-with-slow-publication'
          || mode === 'complete-editorial-empty' || mode === 'complete-editorial-rejected') {
          delayNextPublicationRead = mode === 'complete-editorial-with-slow-publication';
          await editorialDb.completeEditorialDraft(articleId, mode === 'complete-editorial-empty' ? { proposed: 0, accepted: 0 }
            : mode === 'complete-editorial-rejected' ? { proposed: 2, accepted: 0 } : undefined);
          return json(response, 200, { mode });
        }
        if (mode === 'delay-next-draft-save') {
          delayNextDraftSave = true;
          return json(response, 200, { mode });
        }
        if (mode === 'fail-next-draft-save') {
          failNextDraftSave = true;
          return json(response, 200, { mode });
        }
        if (mode === 'distribution-snapshot') {
          return json(response, 200, { mode, snapshot: await editorialDb.distributionSnapshot() });
        }
        if (mode === 'distribution-draft' || mode === 'distribution-live' || mode === 'distribution-rejected'
          || mode === 'distribution-preview-failed' || mode === 'distribution-preview-generated') {
          if (mode === 'distribution-rejected') await editorialDb.rejectDistribution();
          else if (mode === 'distribution-preview-failed') await editorialDb.failDistributionPreview();
          else if (mode === 'distribution-preview-generated') await editorialDb.generateDistributionPreview(appOrigin);
          else await editorialDb.setBufferMode(mode === 'distribution-live' ? 'live' : 'draft');
          return json(response, 200, { mode, ...(mode === 'distribution-preview-failed'
            ? { snapshot: await editorialDb.distributionSnapshot() } : {}) });
        }
        if (![null, 'error', 'missing', 'revision-failed', 'effects-read-failed'].includes(mode)) return json(response, 400, { message: 'Invalid fixture mode.' });
        if (mode === 'revision-failed' || reviewDetailsFault === 'revision-failed') {
          await editorialDb.setReviewReadFailure(mode === 'revision-failed');
        }
        if (mode === null) delayNextPublicationRead = false;
        reviewDetailsFault = mode;
        return json(response, 200, { mode });
      }
      if (articleFixture && method === 'GET' && path === '/rest/v1/review_findings'
        && url.searchParams.get('select')?.includes('editorialCategory:')) {
        if (reviewDetailsFault === 'error') return json(response, 500, { message: 'Synthetic review detail error.' });
        if (reviewDetailsFault === 'missing') return json(response, 200, []);
      }
      if (articleFixture && reviewDetailsFault === 'effects-read-failed' && path.endsWith('/owner_publication_effects')) {
        return json(response, 500, { message: 'Synthetic publication effects read error.' });
      }
      if (delayNextPublicationRead && path === '/rest/v1/rpc/owner_publication_lifecycle') {
        delayNextPublicationRead = false;
        await new Promise(resolve => setTimeout(resolve, 9000));
      }
      if (articleFixture && editorialDb && (method === 'GET' || path.startsWith('/rest/v1/rpc/'))) {
        if (method === 'POST' && path.endsWith('/save_working_article') && failNextDraftSave) {
          failNextDraftSave = false;
          await readBody(request);
          return json(response, 503, { message: 'Synthetic connection loss.' });
        }
        try {
          // Parse only the article fixture RPCs; other fixture handlers may read the body below.
          const articleRpc = /\/rpc\/(enqueue_job|enqueue_scoped_review|finish_editorial_with_facts|owner_previous_review_results|save_checkpoint_editorial_undo|save_editorial_working_draft|cancel_job|apply_editorial_suggestions|apply_review_suggestions|recheck_review_claim|owner_applied_review_edits|owner_review_coverage_input|owner_review_coverage|cache_review_visible_text|approve_and_publish_review_v5|attest_publication_effects|owner_publication_effects|owner_publication_requirements|owner_publication_lifecycle|owner_review_continuity|owner_review_attempts|retry_review_phase|unpublish_article|owner_article_distribution|owner_studio_article_index|owner_buffer_settings|buffer_preview_edit_context|save_buffer_preview|owner_approve_buffer_preview|save_article_revision_v2|save_working_article|soft_delete_article|request_article_removal|owner_article_removal|restore_archived_article|retry_article_removal|confirm_buffer_removal_absence|claim_job|recover_buffer_work|buffer_work_due|claim_article_removal|finish_article_removal|owner_studio_archived_index)$/.test(path);
          const serviceRpc = /\/(cache_review_visible_text|owner_publication_effects|attest_publication_effects|approve_and_publish_review_v5|buffer_preview_edit_context|save_buffer_preview|claim_job|recover_buffer_work|buffer_work_due|claim_article_removal|finish_article_removal)$/.test(path);
          const result = method === 'GET' || articleRpc ? await editorialArticleEndpoint(editorialDb,
            token === 'local-test-fixture-admin-key' && serviceRpc ? 'service' : role, method, url,
            articleRpc ? await readBody(request) : undefined) : undefined;
          if (result !== undefined) {
            if (path.endsWith('/save_working_article') && delayNextDraftSave) {
              delayNextDraftSave = false;
              await new Promise(resolve => setTimeout(resolve, 900));
            }
            record(method === 'POST' && !/\/owner_(?:article_distribution|publication_lifecycle|publication_effects|publication_requirements|review_continuity|review_attempts|applied_review_edits|review_coverage|review_coverage_input)$/.test(path) ? 'write' : 'read');
            return json(response, 200, Array.isArray(result) && request.headers.accept?.includes('vnd.pgrst.object') ? result[0] ?? null : result);
          }
        } catch (error) {
          return json(response, error.code === '42501' ? 403 : 400, { code: error.code, message: error.message });
        }
      }
      const realEditorialEndpoint = editorialDb && (
        (method === 'GET' && ['/rest/v1/site_settings', '/rest/v1/resume_release', '/rest/v1/site_interface_language'].includes(path)) ||
        (method === 'POST' && ['/rest/v1/rpc/owner_operational_metrics', '/rest/v1/rpc/owner_operational_diagnostics', '/rest/v1/rpc/set_site_interface_locale', '/rest/v1/rpc/read_settings_section_v4', '/rest/v1/rpc/read_settings_recovery_v4',
          '/rest/v1/rpc/save_settings_section_v4', '/rest/v1/rpc/read_settings_section_v5', '/rest/v1/rpc/save_settings_section_v5',
          '/rest/v1/rpc/read_settings_section_v6', '/rest/v1/rpc/save_settings_section_v6', '/rest/v1/rpc/change_resume_v4'].includes(path))
      );
      if (realEditorialEndpoint) {
        try {
          const args = method === 'POST' ? await readBody(request) : undefined;
          const result = await editorialEndpoint(editorialDb, role, method, path, args);
          record(path.includes('/save_settings_') || path.endsWith('/set_site_interface_locale') || (path.endsWith('/change_resume_v4') && args.p_action !== 'status') ? 'write' : 'read');
          return json(response, 200, result);
        } catch (error) {
          return json(response, error.code === '42501' ? 403 : 400, { code: error.code, message: error.message });
        }
      }
      if (method === 'POST' && path === '/rest/v1/rpc/read_unified_public_archive') {
        const args = await readBody(request);
        record('read');
        const candidates = [englishOriginal, snapshot, alternateEdition]
          .filter(item => item && !item.withdrawn_at && item.source_revision_id === null && item.edition_kind === 'legacy');
        const eligible = candidates.filter(item => candidates.filter(other => other.article_id === item.article_id).length === 1);
        const items = args.p_kind === 'projects' ? [] : eligible
          .filter(item => (!args.p_query || item.title.toLowerCase().includes(args.p_query.toLowerCase()))
            && (!args.p_tag || item.tags.includes(args.p_tag)))
          .map(({id, locale, slug, title, tags, published_at, body}) => ({id, locale, slug, title, tags, published_at, summary:body}));
        return json(response, 200, {
          items: items.slice(args.p_offset, args.p_offset + args.p_limit), hasMore: items.length > args.p_offset + args.p_limit, topics: [],
        });
      }
      if (method === 'POST' && path === '/rest/v1/rpc/read_blog_archive') {
        const args = await readBody(request);
        record('read');
        const items = args.p_kind === 'blog' ? [snapshot, alternateEdition].filter((item) => item?.locale === args.p_locale
          && !item.withdrawn_at).map((item) => ({ ...item, summary: item.body })) : [];
        return json(response, 200, { items, hasMore: false, topics: [] });
      }
      if (method === 'POST' && role === 'owner' && path === '/rest/v1/rpc/get_studio_metrics') {
        record('read');
        return json(response, 200, {
          month: '2026-01', costs: { settled: 0, reserved: 0, uncertain: 0,
            inputTokens: 0, outputTokens: 0, searchRequests: 0, meteredResponses: 0 },
          costByKind: [], editorial: { articles: 0, drafts: 0, publishedPt: 0, publishedEn: 0 },
          jobs: { queued: 0, running: 0, succeeded: 0, failed: 0, cancelled: 0, uncertain: 0 }, recent: [],
        });
      }
      if (method === 'POST' && path === '/rest/v1/rpc/owner_studio_archived_index') {
        if (role !== 'owner') return json(response, 403, { code: '42501', message: 'UNAUTHORIZED' });
        return json(response, 200, []);
      }
      if (method === 'POST' && path === '/rest/v1/rpc/owner_studio_article_index') {
        await readBody(request);
        if (role !== 'owner') return json(response, 403, { code: '42501', message: 'UNAUTHORIZED' });
        record('read');
        return json(response, 200, [{ id: articleId, updated_at: fixtureDate, source_locale: 'pt', title: privateMarker,
          working: false, head_id: revisionId, live_id: revisionId, active_review_id: null }]);
      }
      if (method === 'POST' && role === 'owner' && path === '/rest/v1/rpc/change_resume_v4'
        && (await readBody(request)).p_action === 'status') {
        record('read');
        return json(response, 200, { content: { ...resumeLocale, summary: 'Active private CV draft' }, legacyDrafts: null,
          revision: 0, release: null, sourceLocale: 'en', history: [] });
      }
      if (method === 'POST' && role === 'owner' && ['/rest/v1/rpc/read_settings_section_v4','/rest/v1/rpc/read_settings_section_v5','/rest/v1/rpc/read_settings_section_v6'].includes(path)) {
        const args = await readBody(request);
        if (['profile', 'identity'].includes(args.p_section)) {
          const profile = args.p_section === 'profile';
          record('read');
          return json(response, 200, { section: args.p_section, revision: 0, sourceLocale: 'pt', isPublished: false,
            content: profile ? { title: 'Caderno técnico', bio: '' } : { slogan: 'Engenharia na fronteira.' },
            shared: profile ? { github_url: '', linkedin_url: '' } : { site_title: 'readline', browser_title: 'Readline', ...(!path.endsWith('_v4') ? { footer_text: 'Escrito por readline.' } : {}), ...(path.endsWith('_v6') ? { theme_line: '' } : {}) },
          });
        }
      }
      if (method === 'POST' && role === 'owner' && path === '/rest/v1/rpc/read_settings_recovery_v4') {
        await readBody(request);
        record('read');
        return json(response, 200, { legacyPublished: null, legacyDraft: null, history: [] });
      }
      if (method === 'POST' && role === 'owner' && path === '/rest/v1/rpc/read_published_translation') {
        const args = await readBody(request);
        if (args.p_article_id === articleId) {
          record('read');
          return json(response, 200, { locale: 'en', source: { id: snapshot.id, revisionId, hash: 'a'.repeat(64), publishedAt: fixtureDate },
            edition: null, job: null, sourceConflict: false });
        }
      }
      if (method !== 'GET' && method !== 'HEAD') {
        record('write-refused');
        return json(response, 405, { message: 'The fixture Data API is read-only.' });
      }
      record('read');
      if (path === '/rest/v1/owners') {
        const matches = role === 'owner' && url.searchParams.get('user_id') === 'eq.' + ownerId;
        return json(response, 200, matches ? [{ user_id: ownerId }] : []);
      }
      if (path === '/rest/v1/article_working_drafts' && role === 'owner') return json(response, 200, []);
      if (path === '/rest/v1/articles' && role === 'owner') {
        return json(response, 200, [{
          id: articleId, updated_at: fixtureDate, source_locale: 'pt',
          article_heads: [{ locale: 'pt', article_revisions: { title: privateMarker } }],
        }]);
      }
      if (path === '/rest/v1/article_edition_archive' && role === 'owner') {
        return json(response, 200, [{ id: 'archive-fixture', archived_at: fixtureDate, snapshot: {
          locale: 'en', title: 'Private exact edition title', slug: 'private-edition-url', body: 'Private exact published Markdown.',
          tags: ['archived'], edition_kind: 'legacy', published_at: fixtureDate,
        } }]);
      }
      if (path === '/rest/v1/content_translation_requests' && role === 'owner') {
        return json(response, 200, [{ id: 'candidate-fixture', source_locale: 'pt', created_at: fixtureDate,
          result: { ...resumeLocale, summary: 'Retired private CV candidate' } }]);
      }
      if (path === '/rest/v1/article_heads' && role === 'owner'
        && url.searchParams.get('article_id') === 'eq.' + articleId) {
        return json(response, 200, [{ revision: draft }]);
      }
      if (path === '/rest/v1/article_revisions' && role === 'owner'
        && url.searchParams.get('article_id') === 'eq.' + articleId) {
        return json(response, 200, [draft]);
      }
      if (path === '/rest/v1/publications' && url.searchParams.get('withdrawn_at') === 'is.null') {
        return json(response, 200, [snapshot, alternateEdition, englishOriginal].filter((row) => row && !row.withdrawn_at
          && [...url.searchParams.entries()].filter(([key]) => ['slug', 'locale', 'revision_id', 'article_id', 'edition_kind', 'source_revision_id'].includes(key))
            .every(([key, value]) => value === (row[key] === null ? 'is.null' : 'eq.' + row[key]))));
      }
      if (path === '/rest/v1/site_settings' && publicProfile) return json(response, 200, [publicProfile]);
      if (path === '/rest/v1/resume_release' && publicResume && url.searchParams.get('withdrawn_at') === 'is.null') {
        return json(response, 200, [publicResume]);
      }
      if (['articles', 'ai_usage_reservations', 'publications', 'site_settings', 'resume_release', 'review_findings', 'publication_approvals', 'jobs'].includes(path.split('/').at(-1))) {
        return json(response, 200, []);
      }
    }
    return json(response, 404, { message: 'Unsupported fixture endpoint.' });
  }

  try { await listen(server, port); } catch (error) { await editorialDb?.close(); throw error; }
  const origin = 'http://' + host + ':' + server.address().port;
  return {
    origin,
    issueSession,
    configurePublicLanguage(input) {
      if ('profile' in input) publicProfile = input.profile;
      if ('resume' in input) publicResume = input.resume;
      if ('edition' in input) alternateEdition = input.edition && {
        ...snapshot, locale: 'en', slug: 'fixture-edition', title: 'Fixture English edition', edition_kind: 'ai_translation',
        id: '00000000-0000-4000-8000-000000000011', revision_id: '00000000-0000-4000-8000-000000000012',
        ...input.edition,
      };
    },
    nextSignIn(role) {
      if (!Object.hasOwn(users, role)) throw new Error('Unknown fixture identity.');
      nextLogin = role;
    },
    rejectNextLogout(status) {
      if (![401, 403, 404, 500].includes(status)) throw new Error('Unsupported fixture logout status.');
      nextLogoutRejection = status;
    },
    events: () => events.map((event) => ({ ...event })),
    async close() { try { await close(server); } finally { await editorialDb?.close(); } },
    async request(path, { method, body, session } = {}) {
      if (!path.startsWith('/') || new URL(path, origin).origin !== origin) {
        throw new Error('Fixture requests must be loopback.');
      }
      return fetch(origin + path, {
        method: method ?? (body === undefined ? 'GET' : 'POST'),
        headers: {
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
          ...(session ? { Authorization: 'Bearer ' + session.access_token } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: 'manual',
      });
    },
  };
}

const timedOut = Symbol('timed out');

async function waitWithin(promise, timeoutMs) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((resolve) => { timer = setTimeout(resolve, timeoutMs, timedOut); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export async function waitForFixtureBuild(child, { timeoutMs = 120_000, signal } = {}) {
  const result = await waitWithin(once(child, 'exit', { signal }), timeoutMs);
  if (result === timedOut) throw new Error('Fixture production build timed out.');
  if (result[0] !== 0) throw new Error('Fixture production build failed.');
}

export async function stopFixtureChild(child, { graceMs = 1500, forceMs = 1500 } = {}) {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, 'exit');
  child.kill('SIGTERM');
  if (await waitWithin(exited, graceMs) !== timedOut) return;
  child.kill('SIGKILL');
  if (await waitWithin(exited, forceMs) === timedOut) {
    child.unref();
    throw new Error('Fixture child did not exit after forced shutdown.');
  }
}

export async function startFixtureApp({ signal, httpsSite = false, editorial = false } = {}) {
  readFixtureConfig();
  for (const name of ['.env', '.env.local', '.env.production', '.env.production.local']) {
    if (existsSync(new URL('../../' + name, import.meta.url))) {
      throw new Error('Use a dedicated worktree without Next.js production env files.');
    }
  }
  signal?.throwIfAborted();
  await assertPortAvailable(appPort);
  const fixture = await startMockAuth({ editorial });
  const env = {
    // Inherit only environment needed to start Node/Next; no secrets, proxies, or injected flags.
    ...Object.fromEntries(['PATH', 'HOME', 'USERPROFILE', 'SystemRoot', 'WINDIR', 'TMPDIR', 'TMP', 'TEMP']
      .filter((key) => process.env[key] !== undefined).map((key) => [key, process.env[key]])),
    NEXT_PUBLIC_SUPABASE_URL: fixture.origin,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: 'local-test-fixture-public-key',
    SUPABASE_SERVICE_ROLE_KEY: 'local-test-fixture-admin-key',
    SITE_URL: httpsSite ? appOrigin.replace(/^http:/, 'https:') : appOrigin,
    WORKER_SECRET: 'local-test-fixture-worker',
    NEXT_TELEMETRY_DISABLED: '1',
    ...(process.env.READLINE_EDITORIAL_ARTICLE === '1' ? {
      BUFFER_API_KEY: 'synthetic-no-network',
      GEMINI_API_KEY: 'synthetic-no-network', GEMINI_MODEL: 'gemini-2.5-flash', AI_MONTHLY_BUDGET_MICROUSD: '1000',
      AI_INPUT_MICROUSD_PER_MILLION: '1', AI_OUTPUT_MICROUSD_PER_MILLION: '1',
      ...(process.env.READLINE_TEST_SOURCE_FORM === '1' ? {
        TAVILY_API_KEY: 'synthetic-no-network', AI_SEARCH_MICROUSD_PER_REQUEST: '1',
      } : {}),
    } : {}),
  };
  const next = fileURLToPath(new URL('../../node_modules/next/dist/bin/next', import.meta.url));
  const run = (args) => spawn(process.execPath, [next, ...args], { cwd: root, env, stdio: 'inherit' });
  let child;
  const stop = async () => {
    try {
      await stopFixtureChild(child);
    } finally {
      await fixture.close();
    }
  };
  let stopping;
  const closeApp = () => stopping ??= stop();
  try {
    signal?.throwIfAborted();
    child = run(['build']);
    await waitForFixtureBuild(child, { signal });
    await assertPortAvailable(appPort);
    signal?.throwIfAborted();
    child = run(['start', '-H', host, '-p', String(appPort)]);
    const done = once(child, 'exit');
    return { fixture, appOrigin, done, close: closeApp };
  } catch (error) {
    await closeApp();
    throw error;
  }
}

export async function runWithFixtureApp(task, { gracefulSignalShutdown = false, httpsSite = false, editorial = false } = {}) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  const signals = ['SIGINT', 'SIGTERM'];
  for (const signal of signals) process.on(signal, abort);
  const interrupted = once(controller.signal, 'abort');
  let app;
  try {
    app = await startFixtureApp({ signal: controller.signal, httpsSite, editorial });
    controller.signal.throwIfAborted();
    await Promise.race([interrupted, task(app)]);
    controller.signal.throwIfAborted();
  } catch (error) {
    if (!gracefulSignalShutdown || !controller.signal.aborted || error.name !== 'AbortError') throw error;
  } finally {
    try {
      await app?.close();
    } finally {
      for (const signal of signals) process.removeListener(signal, abort);
    }
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await runWithFixtureApp(async (app) => {
    const [status, signal] = await app.done;
    process.exitCode = status ?? (signal ? 0 : 1);
  }, { gracefulSignalShutdown: true });
}
