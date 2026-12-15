import assert from 'node:assert/strict';
import { assertLocation, request } from './http-fixture.mjs';
import { revisionId } from './mock-auth.mjs';

const date = '2026-01-01T00:00:00.000Z';
const link = (rel, href) => new RegExp(`<link rel="${rel}"(?: [^>]+)? href="http://localhost:3039${href}"`);
const html = async (path) => {
  const response = await request(path, { headers: { 'User-Agent': 'Twitterbot' } });
  assert.equal(response.status, 200, path);
  const body = await response.text();
  assert.doesNotMatch(body, /Private exact published Markdown|Retired private CV candidate/);
  return body;
};
const cv = (summary) => ({ summary, experience: [], education: [], skills: [] });

export async function checkPublicLanguage(app) {
  const before = app.fixture.events().length;
  const update = app.fixture.configurePublicLanguage;
  assertLocation(await request('/'), '/pt');
  assert.match(await html('/en'), link('canonical', '/en'));
  assert.match(await html('/en/about'), /hreflang="pt-BR"/i);

  update({ profile: { identity_source_locale: 'pt', identity_canonical: { slogan: 'Only identity changed' },
      bio_en: 'Independent legacy English profile' } });
  assert.match(await html('/en'), link('canonical', '/pt'));
  const legacyAbout = await html('/en/about');
  assert.match(legacyAbout, link('canonical', '/en/about'));
  assert.match(legacyAbout, /Independent legacy English profile/);
  assert.match(legacyAbout, /hreflang="pt-BR"/i);

  update({
    profile: { profile_source_locale: 'en', profile_canonical: { title: 'Canonical profile', bio: 'Canonical bio' },
      identity_source_locale: 'pt', identity_canonical: { slogan: 'Slogan original' },
      bio_pt: 'Archived bio', slogan_en: 'Archived slogan' },
    resume: { content: { pt: cv('Currículo legado'), en: cv('Legacy résumé') }, source_locale: 'pt', canonical_only: false, published_at: date },
    edition: { source_revision_id: revisionId, translation_source_published_at: date },
  });
  const home = await html('/en');
  assert.match(home, /<html lang="en-US"/);
  assert.match(home, /<h1 lang="pt-BR">Slogan original<\/h1>/);
  assert.match(home, link('canonical', '/pt'));
  assert.doesNotMatch(home, /rel="alternate"|Archived slogan/);
  const about = await html('/pt/about');
  assert.match(about, /lang="en-US"[^>]*>Canonical bio/);
  assert.match(about, /Canonical profile/);
  assert.match(about, link('canonical', '/en/about'));
  assert.doesNotMatch(about, /rel="alternate"|Archived bio/);
  const archive = await html('/en/blog');
  assert.match(archive, /hreflang="pt-BR"/i);
  assert.match(archive, /href="\/en\/articles\/fixture-edition"/);
  assert.match(await html('/pt/resume'), /Currículo legado/);
  assert.match(await html('/en/resume'), /Legacy résumé/);
  assert.match(await html('/en/resume'), /hreflang="pt-BR"/i);
  const current = await html('/pt/artigos/fixture-published');
  assert.match(current, link('alternate', '/en/articles/fixture-edition'));
  assert.match(await html('/en/articles/fixture-edition'), /AI-translated/);
  assert.match(await html('/en/rss.xml'), /<language>en-US<\/language>.*fixture-edition/s);

  update({ resume: { content: { en: cv('Current English résumé') }, source_locale: 'en', canonical_only: true, published_at: date },
    edition: { source_revision_id: revisionId, translation_source_published_at: '2025-12-31T00:00:00.000Z' } });
  const redirect = await request('/pt/resume', { headers: { 'User-Agent': 'Twitterbot' } });
  assert.equal(redirect.status, 307);
  assertLocation(redirect, '/en/resume');
  const english = await html('/en/resume');
  assert.match(english, /Current English résumé/);
  assert.doesNotMatch(english, /rel="alternate"|href="\/pt\/resume"/);
  assert.doesNotMatch(await html('/pt/artigos/fixture-published'), /rel="alternate"/);
  const stale = await html('/en/articles/fixture-edition');
  assert.match(stale, link('canonical', '/en/articles/fixture-edition'));
  assert.match(stale, /This edition is out of date/);
  assert.match(stale, /href="\/pt\/artigos\/fixture-published">Read the original/);
  assert.doesNotMatch(stale, /rel="alternate"/);
  const sitemap = await html('/sitemap.xml');
  assert.match(sitemap, /<loc>[^<]+\/en\/resume<\/loc>/);
  assert.doesNotMatch(sitemap, /<loc>[^<]+\/(?:pt\/resume|en|pt\/about)<\/loc>/);
  assert.match(sitemap, /<loc>[^<]+\/en\/articles\/fixture-edition<\/loc>/);

  update({ resume: { content: { pt: cv('Versão em português') }, source_locale: 'pt', canonical_only: true, published_at: date },
    edition: { withdrawn_at: date } });
  assertLocation(await request('/en/resume', { headers: { 'User-Agent': 'Twitterbot' } }), '/pt/resume');
  assert.match(await html('/pt/resume'), /Versão em português/);
  assert.equal((await request('/en/articles/fixture-edition', { headers: { 'User-Agent': 'Twitterbot' } })).status, 404);
  assert.doesNotMatch(await html('/en/rss.xml'), /fixture-edition/);
  assert.doesNotMatch(await html('/sitemap.xml'), /fixture-edition|\/en\/resume/);
  assert.match(await html('/pt/artigos/fixture-published'), /Tradução indisponível/);

  update({ resume: null, edition: null, profile: null });
  assert.doesNotMatch(await html('/sitemap.xml'), /\/resume/);
  assert.match(await html('/en/resume'), /résumé is currently unavailable/);
  const events = app.fixture.events().slice(before);
  assert.ok(events.every(({ method, operation, path }) =>
    operation !== 'write-refused' && (method !== 'POST' || path === '/rest/v1/rpc/read_blog_archive')));
  console.log('PASS: public language, canonical/hreflang, legacy and canonical résumé URLs, real feeds and sitemap, exact old article URLs, no provider dispatch');
}
