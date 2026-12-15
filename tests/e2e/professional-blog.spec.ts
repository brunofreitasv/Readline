import { expect, test } from '@playwright/test';
import { integrationClient } from '../integration/fixtures';

for (const viewport of [{ width:390,height:844 },{ width:1440,height:900 }]) {
  test(`editorial navigation and theme work at ${viewport.width}px without a language switch`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.emulateMedia({ colorScheme:'light' });
    await page.goto('/pt');
    await expect(page.getByRole('heading', { name:'Engenharia na fronteira.' })).toBeVisible();
    await expect(page.getByRole('heading', { name:'Publicações recentes' })).toBeVisible();
    await page.getByRole('button', { name:'Ativar tema escuro' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-editorial-theme','dark');
    await page.getByRole('navigation', { name:'Navegação principal' }).getByRole('link', { name:'Artigos' }).click();
    await expect(page).toHaveURL('/pt/blog');
    await expect(page.getByRole('navigation', { name:'Idioma' })).toHaveCount(0);
    await page.goto('/en/blog');
    await expect(page).toHaveURL('/pt/blog');
    await expect(page.locator('html')).toHaveAttribute('lang','pt-BR');
    await expect(page.locator('html')).toHaveAttribute('data-editorial-theme','dark');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
    await page.getByRole('button', { name:'Ativar tema claro' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-editorial-theme','light');
  });
}

test('project bookmarks reach Projetos and standard topics stay in Artigos', async ({ page }) => {
  await page.goto('/pt?tag=projeto');
  await expect(page).toHaveURL('/pt/projects');
  await page.goto('/en?tag=SQL');
  await expect(page).toHaveURL('/pt/blog?tag=SQL');
});

test('one saved profile and identity are consistent on direct navigation and reload', async ({ page }) => {
  test.skip(!process.env.SUPABASE_SERVICE_ROLE_KEY, 'Requires the isolated local Supabase fixture');
  const admin = integrationClient('SUPABASE_SERVICE_ROLE_KEY');
  const { data: oldProfile, error } = await admin.from('site_settings').select('*').eq('singleton', true).maybeSingle();
  if (error) throw error;
  const longBio = 'Software, systems, and decisions. '.repeat(40).trim() + ' Full biography ending.';
  const { error: seedError } = await admin.from('site_settings').upsert({
    singleton: true, identity_source_locale:'en', identity_canonical:{slogan:'Canonical English headline.'},
    profile_source_locale:'en', profile_canonical:{title:'Canonical English profile',bio:longBio},
    github_url:'https://github.com/readline-fixture',
  });
  if (seedError) throw seedError;
  try {
    for (const home of ['/pt','/en']) {
      await page.goto(home);
      await expect(page).toHaveURL('/pt');
      await expect(page.getByRole('heading', { name:'Canonical English headline.' })).toHaveAttribute('lang','en-US');
      await page.reload();
      await expect(page.getByRole('heading', { name:'Canonical English headline.' })).toBeVisible();
      await expect(page.getByRole('heading', { name:'Publicações recentes' })).toBeVisible();
      await expect(page.getByRole('link', { name:'GitHub', exact:true })).toBeVisible();
      await expect(page.getByRole('link', { name:'Currículo', exact:true })).toHaveAttribute('href','/pt/resume');
    }
    for (const about of ['/pt/about','/en/about']) {
      await page.goto(about);
      await expect(page).toHaveURL('/pt/about');
      await expect(page.locator('.profile-bio')).toHaveText(longBio);
      await expect(page.locator('.profile-bio')).toHaveAttribute('lang','en-US');
    }
  } finally {
    const restored = oldProfile
      ? await admin.from('site_settings').upsert(oldProfile)
      : await admin.from('site_settings').delete().eq('singleton', true);
    if (restored.error) throw restored.error;
  }
});
