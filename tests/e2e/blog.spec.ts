import { expect, test } from '@playwright/test';

test('public bilingual blog exposes only published routes and language availability', async ({ page }) => {
  const response = await page.goto('/pt/artigos/private-draft-probe');
  expect(response?.status()).toBe(404);
  await page.goto('/pt');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(page.getByRole('link', { name: 'EN' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Sobre' })).toBeVisible();
  const rss = await page.request.get('/pt/rss.xml');
  expect(rss.status()).toBe(200);
  expect(await rss.text()).not.toContain('private-draft-probe');
  const sitemap = await page.request.get('/sitemap.xml');
  expect(sitemap.status()).toBe(200);
  expect(await sitemap.text()).not.toContain('private-draft-probe');
});
