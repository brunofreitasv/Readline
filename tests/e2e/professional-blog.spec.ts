import { expect, test } from '@playwright/test';
import { integrationClient } from '../integration/fixtures';

test('editorial home keeps mobile navigation, locale and theme working', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/pt');
  await expect(page.getByRole('heading', { name: 'Engenharia na fronteira.' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Publicações recentes' })).toBeVisible();
  await page.getByRole('button', { name: 'Ativar tema escuro' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-editorial-theme', 'dark');
  await page.getByRole('navigation', { name: 'Navegação principal' }).getByRole('link', { name: 'Artigos' }).click();
  await expect(page).toHaveURL(/\/pt\/blog$/);
  await page.getByRole('link', { name: 'EN', exact: true }).click();
  await expect(page).toHaveURL(/\/en\/blog$/);
  await expect(page.locator('html')).toHaveAttribute('lang', 'en-US');
  await expect(page.locator('html')).toHaveAttribute('data-editorial-theme', 'dark');
  await expect(page.getByRole('link', { name: 'EN', exact: true })).toHaveAttribute('aria-current', 'true');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.getByRole('button', { name: 'Use light theme' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-editorial-theme', 'light');
});

test('project bookmarks reach Projects and standard topics stay in Writing', async ({ page }) => {
  await page.goto('/pt?tag=projeto');
  await expect(page).toHaveURL(/\/pt\/projects$/);
  await page.goto('/en?tag=SQL');
  await expect(page).toHaveURL(/\/en\/blog\?tag=SQL$/);
});

test('home uses the editorial introduction and About retains the full biography', async ({ page }) => {
  test.skip(!process.env.SUPABASE_SERVICE_ROLE_KEY, 'Requires the isolated local Supabase fixture');
  const admin = integrationClient('SUPABASE_SERVICE_ROLE_KEY');
  const { data: oldProfile, error } = await admin.from('site_settings').select('*').eq('singleton', true).maybeSingle();
  if (error) throw error;
  const longBio = 'Software, systems, and decisions. '.repeat(40).trim() + ' Full biography ending.';
  const { error: seedError } = await admin.from('site_settings').upsert({
    singleton: true, title_pt: oldProfile?.title_pt ?? 'Caderno técnico', title_en: oldProfile?.title_en ?? 'Technical notebook',
    bio_en: longBio, bio_pt: '', github_url: 'https://github.com/readline-fixture', linkedin_url: oldProfile?.linkedin_url ?? '',
  });
  if (seedError) throw seedError;
  try {
    await page.goto('/en');
    await expect(page.getByRole('heading', { name: 'Engineering at the frontier.' })).toBeVisible();
    await expect(page.getByText('Exploring how intelligent systems are changing the way we build software.')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Latest writing' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'GitHub', exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Selected projects' })).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Resume', exact: true })).toHaveAttribute('href', '/en/resume');
    await page.goto('/en/about');
    await expect(page.locator('.profile-bio')).toHaveText(longBio);
    await page.goto('/pt');
    await expect(page.getByRole('heading', { name: 'Publicações recentes' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'GitHub', exact: true })).toBeVisible();
  } finally {
    const restored = oldProfile
      ? await admin.from('site_settings').upsert(oldProfile)
      : await admin.from('site_settings').delete().eq('singleton', true);
    if (restored.error) throw restored.error;
  }
});
