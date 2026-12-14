import { randomUUID } from 'node:crypto';
import { integrationClient, removeArticleFixture } from '../integration/fixtures';
import { expect, test } from '@playwright/test';

test('public bilingual blog exposes only published routes and language availability', async ({ page }) => {
  const response = await page.goto('/pt/artigos/private-draft-probe');
  expect(response?.status()).toBe(404);
  await page.goto('/pt');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(page.getByRole('link', { name: 'EN', exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Sobre' })).toBeVisible();
  const rss = await page.request.get('/pt/rss.xml');
  expect(rss.status()).toBe(200);
  expect(await rss.text()).not.toContain('private-draft-probe');
  const sitemap = await page.request.get('/sitemap.xml');
  expect(sitemap.status()).toBe(200);
  expect(await sitemap.text()).not.toContain('private-draft-probe');
});

test('articles identify an unavailable translation in both languages and link published equivalents', async ({ page }) => {
  test.skip(!process.env.SUPABASE_SERVICE_ROLE_KEY, 'Requires the isolated local Supabase fixture');
  const admin = integrationClient('SUPABASE_SERVICE_ROLE_KEY');
  const { data: owner, error: ownerError } = await admin.from('owners').select('user_id').single();
  if (ownerError) throw ownerError;
  const articleIds: string[] = [];
  const fixtures = [
    { from: 'pt', to: 'en', fromRoute: '/pt/artigos/', toRoute: '/en/articles/', nav: 'Idioma', label: 'Tradução indisponível' },
    { from: 'en', to: 'pt', fromRoute: '/en/articles/', toRoute: '/pt/artigos/', nav: 'Language', label: 'Translation unavailable' },
  ];
  try {
    for (const fixture of fixtures) {
      const articleId = randomUUID();
      const ptId = randomUUID();
      const enId = randomUUID();
      articleIds.push(articleId);
      const hash = 'a'.repeat(64);
      const common = { article_id: articleId, body: 'Fixture body', title: 'Translation fixture', tags: [], hash };
      const pt = { ...common, id: ptId, locale: 'pt', slug: 'pt-' + articleId, source_pt_revision_id: null, source_revision_id: null };
      const en = { ...common, id: enId, locale: 'en', slug: 'en-' + articleId, source_pt_revision_id: ptId, source_revision_id: ptId };
      const inserted = await admin.from('articles').insert({ id: articleId, owner_id: owner.user_id });
      if (inserted.error) throw inserted.error;
      for (const revision of [pt, en]) {
        const result = await admin.from('article_revisions').insert(revision);
        if (result.error) throw result.error;
      }
      const publish = async ({ id, ...fields }: typeof pt | typeof en) => {
        const result = await admin.from('publications').insert({ ...fields, revision_id: id });
        if (result.error) throw result.error;
      };
      const from = fixture.from === 'pt' ? pt : en;
      const to = fixture.from === 'pt' ? en : pt;
      await publish(from);
      await page.goto(fixture.fromRoute + from.slug);
      const switcher = page.getByRole('navigation', { name: fixture.nav, exact: true });
      await expect(switcher.getByText(fixture.label, { exact: true })).toBeVisible();
      await expect(switcher.getByRole('link', { name: fixture.to.toUpperCase(), exact: true })).toHaveCount(0);
      expect(await switcher.ariaSnapshot()).toContain(fixture.label);

      await publish(to);
      await page.reload();
      await expect(switcher.getByRole('link', { name: fixture.to.toUpperCase(), exact: true })).toHaveAttribute('href', fixture.toRoute + to.slug);
      await expect(switcher.getByText(fixture.label, { exact: true })).toHaveCount(0);
    }
  } finally {
    for (const id of articleIds) await removeArticleFixture(admin, id);
  }
});
