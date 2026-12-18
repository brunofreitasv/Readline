import assert from 'node:assert/strict';
import { assertLocation, request } from './http-fixture.mjs';
import { pathToFileURL } from 'node:url';
import { setTimeout } from 'node:timers/promises';
import { revisionId, runWithFixtureApp } from './mock-auth.mjs';

const date = '2026-01-01T00:00:00.000Z';
const canonical = (href) => new RegExp(`<link rel="canonical"(?: [^>]+)? href="http://localhost:3039${href}"`);
const get = (path) => request(path, { headers: { 'User-Agent': 'Twitterbot' } });
const html = async (path) => {
  const response = await get(path);
  assert.equal(response.status, 200, path);
  const body = await response.text();
  assert.doesNotMatch(body, /Private exact published Markdown|Retired private CV candidate|Active private CV draft|hreflang=/i);
  return body;
};
const cv = (summary) => ({ summary, experience: [], education: [], skills: [] });

export async function checkPublicLanguage(app) {
  const before = app.fixture.events().length;
  const update = app.fixture.configurePublicLanguage;
  assertLocation(await get('/'), '/pt');
  for (const [from,to] of [
    ['/en','/pt'], ['/en/blog?q=C%2B%2B&tag=SQL&page=2','/pt/blog?q=C%2B%2B&tag=SQL&page=2'],
    ['/en/projects?tag=fixture&page=2','/pt/projects?tag=fixture&page=2'], ['/en/about','/pt/about'],
    ['/en/resume','/pt/resume'], ['/en/rss.xml','/pt/rss.xml'], ['/en?tag=SQL&page=2','/pt/blog?page=2&tag=SQL'],
  ]) {
    const response = await get(from);
    assert.equal(response.status, 308, from);
    assertLocation(response,to);
    assert.equal((await get(to)).status,200,to);
  }
  update({ profile: { identity_source_locale: 'pt', identity_canonical: { slogan: 'First slogan' },
    bio_en: 'Legacy English bio' } });
  assert.match(await html('/pt'), /<h1 lang="pt-BR">First slogan<\/h1>/);
  assert.match(await html('/pt/about'), /lang="en-US"[^>]*>Legacy English bio/);

  update({
    profile: { profile_source_locale: 'en', profile_canonical: { title: 'Canonical profile', bio: 'Canonical bio' },
      identity_source_locale: 'en', identity_canonical: { slogan: 'Latest slogan' }, bio_pt:'Archived bio', slogan_en:'Archived slogan' },
    resume: { content: { pt: cv('Currículo legado'), en: cv('Legacy résumé') }, source_locale: 'pt', canonical_only: false, published_at: date },
    edition: { source_revision_id: revisionId, translation_source_published_at: date },
  });
  const home = await html('/pt');
  assert.match(home, /<html lang="pt-BR"/);
  assert.match(home, /<h1 lang="en-US">Latest slogan<\/h1>/);
  assert.match(home, canonical('/pt'));
  const feedLinks = [...home.matchAll(/<link[^>]*type="application\/rss\+xml"[^>]*>/g)];
  assert.equal(feedLinks.length,1);
  assert.match(feedLinks[0][0], /href="[^"]+\/pt\/rss\.xml"/);
  assert.doesNotMatch(home, /Archived slogan|class="language-switcher"/);
  const about = await html('/pt/about');
  assert.match(about, /lang="en-US"[^>]*>Canonical bio/);
  assert.match(about, /Canonical profile/);
  assert.match(about, canonical('/pt/about'));
  assert.doesNotMatch(about, /Archived bio/);
  const archive = await html('/pt/blog');
  assert.match(archive, /lang="en-US" href="\/en\/articles\/english-original"/);
  assert.match(archive, /lang="pt-BR" href="\/pt\/artigos\/fixture-published"/);
  assert.doesNotMatch(archive, /fixture-edition|fixture-private/);
  assert.match(await html('/pt/resume'), /Currículo legado/);
  assert.match(await html('/pt/artigos/fixture-published'), canonical('/pt/artigos/fixture-published'));
  const original = await html('/en/articles/english-original');
  assert.match(original, /<article[^>]+lang="en-US"/);
  assert.match(original, /Navegação principal/);
  assert.match(original, canonical('/en/articles/english-original'));
  const historical = await html('/en/articles/fixture-edition');
  assert.match(historical, /Tradução histórica.*Traduzida por IA/);
  assert.match(historical, /href="\/pt\/artigos\/fixture-published">Ler o original/);
  assert.match(historical, canonical('/en/articles/fixture-edition'));
  assert.match(historical, /<meta name="robots" content="noindex"/);
  const rss = await html('/pt/rss.xml');
  assert.match(rss, /<atom:link href="[^"]+\/pt\/rss.xml" rel="self"/);
  assert.match(rss, /<item xml:lang="en-US">.*english-original/);
  assert.match(rss, /<item xml:lang="pt-BR">.*fixture-published/);
  assert.doesNotMatch(rss, /fixture-edition|fixture-private/);

  update({ resume: { content: { en: cv('Current English résumé') }, source_locale: 'en', canonical_only: true, published_at: date } });
  const resume = await html('/pt/resume');
  assert.match(resume, canonical('/pt/resume'));
  assert.match(resume, /<div lang="en-US">.*Current English résumé/);
  assert.match(resume, /<html lang="pt-BR"/);
  assert.match(resume, /href="\/pt\/resume" aria-current="page">Currículo/);
  const sitemap = await html('/sitemap.xml');
  assert.match(sitemap, /<loc>[^<]+\/pt\/resume<\/loc>/);
  assert.match(sitemap, /<loc>[^<]+\/en\/articles\/english-original<\/loc>/);
  assert.doesNotMatch(sitemap, /fixture-edition|fixture-private|\/(?:en|en\/resume|en\/about|en\/blog|en\/projects)<\/loc>/);

  update({ edition: { edition_kind:'legacy', source_revision_id:null } });
  for (const path of ['/pt/blog','/pt/rss.xml','/sitemap.xml']) {
    assert.doesNotMatch(await html(path), /fixture-edition|fixture-published/);
  }
  const ambiguous = await html('/en/articles/fixture-edition');
  assert.match(ambiguous, /Identificação da edição original indisponível/);
  assert.match(ambiguous, /<meta name="robots" content="noindex"/);
  update({ edition: { withdrawn_at: date }, resume: null, profile: null });
  assert.equal((await get('/en/articles/fixture-edition')).status, 404);
  assert.equal((await get('/pt/artigos/fixture-private')).status, 404);
  assert.doesNotMatch(await html('/sitemap.xml'), /\/resume/);
  assert.match(await html('/pt/resume'), /O currículo ainda não está disponível/);
  const events = app.fixture.events().slice(before);
  assert.ok(events.every(({ method, operation, path }) =>
    operation !== 'write-refused' && (method !== 'POST' || path === '/rest/v1/rpc/read_unified_public_archive')));
  console.log('PASS: unified public routes, query redirects, exact originals and historical URLs, one résumé/RSS, sitemap, no writes');
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  await runWithFixtureApp(async (app) => {
    for (let i = 0; i < 100; i++) {
      if ((await get('/login').catch(() => null))?.ok) return checkPublicLanguage(app);
      await setTimeout(150);
    }
    throw new Error('Public fixture failed to start');
  });
}
