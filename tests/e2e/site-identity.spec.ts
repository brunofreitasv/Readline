import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { integrationClient, removeArticleFixture } from '../integration/fixtures';
import { signInStudio } from './studio-session';

test('shared site identity controls wordmark and browser title with an explicit publication', async ({ page, context, baseURL }) => {
  test.skip(!process.env.SUPABASE_SERVICE_ROLE_KEY || !process.env.TEST_OWNER_EMAIL,
    'Requires the isolated local Supabase fixture and owner account');
  const admin = integrationClient('SUPABASE_SERVICE_ROLE_KEY');
  const { data: oldProfile, error } = await admin.from('site_settings').select('*').eq('singleton', true).maybeSingle();
  if (error) throw error;
  const { data: owner, error: ownerError } = await admin.from('owners').select('user_id').single();
  if (ownerError) throw ownerError;
  const articleId = randomUUID();
  const revisionId = randomUUID();
  await signInStudio(context, baseURL!, 'owner');
  const identity = page.getByRole('region', { name: 'Identidade do site' });
  const save = identity.getByRole('button', { name: 'Salvar e publicar' });
  let changed = false;
  try {
    const { error: articleError } = await admin.from('articles').insert({ id: articleId, owner_id: owner.user_id });
    if (articleError) throw articleError;
    const revision = { id: revisionId, article_id: articleId, locale: 'pt', slug: `identity-${articleId}`,
      title: 'Artigo de identidade', body: 'Conteúdo de teste.', tags: [], hash: 'a'.repeat(64),
      source_pt_revision_id: null, source_revision_id: null };
    const { error: revisionError } = await admin.from('article_revisions').insert(revision);
    if (revisionError) throw revisionError;
    const { error: publicationError } = await admin.from('publications').insert({ ...revision, revision_id: revisionId });
    if (publicationError) throw publicationError;
    await page.goto('/studio/settings');
    await page.getByRole('tab', { name: 'Identidade do site', exact: true }).click();
    await expect(identity.getByRole('combobox')).toHaveCount(0);
    const sourceLocale = oldProfile?.identity_source_locale ?? 'pt';
    const slogan = sourceLocale === 'en' ? 'One test slogan' : 'Um slogan de teste';
    await identity.getByLabel('Slogan').fill(slogan);
    await identity.getByLabel('Título do site').fill('Linha Editorial.');
    await identity.getByLabel('Nome na aba do navegador').fill('Engineering %s Notes');
    await save.click();
    await expect(identity.getByRole('status')).toHaveText('Alterações publicadas.');
    changed = true;
    await expect(page.locator('.studio-identity .portfolio-brand')).toHaveText('Linha Editorial.');
    await expect(page).toHaveTitle('Studio · Engineering %s Notes');
    await page.goto('/pt');
    await expect(page.locator('.portfolio-brand')).toHaveText('Linha Editorial.');
    await expect(page.getByRole('heading', { level: 1, name: slogan })).toBeVisible();
    await expect(page).toHaveTitle('Início · Engineering %s Notes');
    await page.goto('/en');
    await expect(page).toHaveURL(/\/pt$/);
    await expect(page).toHaveTitle('Início · Engineering %s Notes');
    await expect(page.getByRole('heading', { level: 1, name: slogan })).toHaveAttribute('lang', sourceLocale === 'en' ? 'en-US' : 'pt-BR');
    await expect(page.locator('link[rel=canonical]')).toHaveAttribute('href', /\/pt$/);
    await expect(page.locator('link[rel=alternate][hreflang]')).toHaveCount(0);
    await page.goto(`/pt/artigos/${revision.slug}`);
    await expect(page).toHaveTitle('Artigo de identidade · Engineering %s Notes');
    await page.goto('/studio/settings');
    await page.getByRole('tab', { name: 'Identidade do site', exact: true }).click();
    await expect(identity.getByLabel('Slogan')).toHaveValue(slogan);
    const title = identity.getByLabel('Título do site');
    await title.evaluate((element: HTMLInputElement) => element.removeAttribute('maxlength'));
    await title.fill('A'.repeat(65));
    await save.click();
    await expect(identity.getByRole('alert')).toHaveText('Confira os campos e tente novamente.');
    await expect(title).toHaveValue('A'.repeat(65));
    await title.fill('A'.repeat(64));
    await save.click();
    await expect(identity.getByRole('status')).toHaveText('Alterações publicadas.');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/pt');
    await expect(page.locator('.portfolio-brand')).toHaveText(`${'A'.repeat(64)}.`);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  } finally {
    if (changed) {
      const { error: restoreError } = oldProfile ? await admin.from('site_settings').upsert(oldProfile)
        : await admin.from('site_settings').delete().eq('singleton', true);
      if (restoreError) throw restoreError;
    }
    await removeArticleFixture(admin, articleId);
  }
});

test('site identity settings fit desktop, tablet, and mobile in both color schemes', async ({ page, context, baseURL }) => {
  test.skip(!process.env.TEST_OWNER_EMAIL, 'Requires the isolated local owner account');
  await signInStudio(context, baseURL!, 'owner');
  for (const [width, height] of [[1440, 900], [768, 1024], [390, 844]]) {
    await page.setViewportSize({ width, height });
    for (const scheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.goto('/studio/settings');
      await page.getByRole('tab', { name: 'Identidade do site', exact: true }).click();
      await expect(page.locator('.studio-surface')).toHaveCSS('background-color',
        scheme === 'dark' ? 'rgb(23, 23, 25)' : 'rgb(250, 250, 248)');
      const identity = page.getByRole('region', { name: 'Identidade do site' });
      for (const label of ['Título do site', 'Nome na aba do navegador', 'Slogan']) {
        await expect(identity.getByLabel(label, { exact: true })).toBeVisible();
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    }
  }
});
