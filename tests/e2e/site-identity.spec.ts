import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { integrationClient, removeArticleFixture } from '../integration/fixtures';
import { signInStudio } from './studio-session';

test('owner edits site identity without losing profile settings', async ({ page, context, baseURL }) => {
  test.skip(!process.env.SUPABASE_SERVICE_ROLE_KEY || !process.env.TEST_OWNER_EMAIL,
    'Requires the isolated local Supabase fixture and owner account');
  const admin = integrationClient('SUPABASE_SERVICE_ROLE_KEY');
  const { data: oldProfile, error } = await admin.from('site_settings').select('*').eq('singleton', true).maybeSingle();
  if (error) throw error;
  const { data: owner, error: ownerError } = await admin.from('owners').select('user_id').single();
  if (ownerError) throw ownerError;
  const articleId = randomUUID();
  const revisionId = randomUUID();
  try {
    const { error: clearError } = await admin.from('site_settings').delete().eq('singleton', true);
    if (clearError) throw clearError;
    const { error: articleError } = await admin.from('articles').insert({ id: articleId, owner_id: owner.user_id });
    if (articleError) throw articleError;
    const revision = { id: revisionId, article_id: articleId, locale: 'pt', slug: `identity-${articleId}`,
      title: 'Artigo de identidade', body: 'Conteúdo de teste.', tags: [], hash: 'a'.repeat(64), source_pt_revision_id: null };
    const { error: revisionError } = await admin.from('article_revisions').insert(revision);
    if (revisionError) throw revisionError;
    const { error: publicationError } = await admin.from('publications').insert({ ...revision, revision_id: revisionId });
    if (publicationError) throw publicationError;

    await signInStudio(context, baseURL!, 'owner');
    await page.goto('/studio/settings');
    const identity = page.locator('form[aria-labelledby="settings-identity"]');
    await expect(identity).toBeVisible();
    await identity.getByLabel('Título do site').fill('Linha Editorial.');
    await identity.getByLabel('Nome na aba do navegador').fill('Engineering %s Notes');
    await identity.getByLabel('Slogan em português').fill('Construindo com IA');
    await identity.getByLabel('Slogan em inglês').fill('Building with AI');
    await identity.getByRole('button', { name: 'Salvar identidade do site' }).click();
    await expect(identity.getByRole('status')).toHaveText('Identidade do site salva.');

    await page.goto('/pt');
    await expect(page.locator('.portfolio-brand')).toHaveText('Linha Editorial.');
    await expect(page.getByRole('heading', { level: 1, name: 'Construindo com IA' })).toBeVisible();
    await expect(page).toHaveTitle('Início · Engineering %s Notes');
    await page.goto('/en');
    await expect(page.locator('.portfolio-brand')).toHaveText('Linha Editorial.');
    await expect(page.getByRole('heading', { level: 1, name: 'Building with AI' })).toBeVisible();
    await expect(page).toHaveTitle('Home · Engineering %s Notes');
    await page.goto(`/pt/artigos/${revision.slug}`);
    await expect(page).toHaveTitle('Artigo de identidade · Engineering %s Notes');

    await page.goto('/studio/settings');
    const profile = page.locator('form[aria-labelledby="settings-profile"]');
    await profile.getByLabel('Nome em português').fill('Perfil atualizado');
    const profileSave = page.waitForResponse((response) => response.request().method() === 'POST'
      && response.request().headers()['next-action'] !== undefined);
    await profile.getByRole('button', { name: 'Salvar perfil público' }).click();
    expect((await profileSave).ok()).toBeTruthy();
    await page.goto('/studio/settings');
    await expect(page.locator('form[aria-labelledby="settings-profile"]').getByLabel('Nome em português')).toHaveValue('Perfil atualizado');
    await expect(page.locator('form[aria-labelledby="settings-identity"]').getByLabel('Título do site')).toHaveValue('Linha Editorial');
    await page.goto('/pt');
    await expect(page.locator('.portfolio-brand')).toHaveText('Linha Editorial.');
    await expect(page.getByRole('heading', { level: 1, name: 'Construindo com IA' })).toBeVisible();

    await page.goto('/studio/settings');
    const settingsForm = page.locator('form[aria-labelledby="settings-identity"]');
    const title = settingsForm.getByLabel('Título do site');
    await title.evaluate((element: HTMLInputElement) => element.removeAttribute('maxlength'));
    await title.fill('A'.repeat(65));
    await settingsForm.getByRole('button', { name: 'Salvar identidade do site' }).click();
    await expect(settingsForm.getByRole('alert')).toHaveText('Confira os campos e tente novamente.');
    await expect(title).toHaveValue('A'.repeat(65));
    await page.goto('/pt');
    await expect(page.locator('.portfolio-brand')).toHaveText('Linha Editorial.');
    await expect(page.getByRole('heading', { level: 1, name: 'Construindo com IA' })).toBeVisible();

    await page.goto('/studio/settings');
    const longTitleForm = page.locator('form[aria-labelledby="settings-identity"]');
    await longTitleForm.getByLabel('Título do site').fill('A'.repeat(64));
    await longTitleForm.getByRole('button', { name: 'Salvar identidade do site' }).click();
    await expect(longTitleForm.getByRole('status')).toHaveText('Identidade do site salva.');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/pt');
    await expect(page.locator('.portfolio-brand')).toHaveText(`${'A'.repeat(64)}.`);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

    await page.goto('/studio/settings');
    const restoreIdentity = page.locator('form[aria-labelledby="settings-identity"]');
    await restoreIdentity.getByLabel('Título do site').fill('Linha Editorial.');
    await restoreIdentity.getByRole('button', { name: 'Salvar identidade do site' }).click();
    await expect(restoreIdentity.getByRole('status')).toHaveText('Identidade do site salva.');
  } finally {
    const restored = oldProfile
      ? await admin.from('site_settings').upsert(oldProfile)
      : await admin.from('site_settings').delete().eq('singleton', true);
    if (restored.error) throw restored.error;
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
      await expect(page.locator('.studio-surface')).toHaveCSS('background-color',
        scheme === 'dark' ? 'rgb(23, 23, 25)' : 'rgb(250, 250, 248)');
      const identity = page.locator('form[aria-labelledby="settings-identity"]');
      for (const label of ['Título do site', 'Nome na aba do navegador', 'Slogan em português', 'Slogan em inglês']) {
        await expect(identity.getByLabel(label)).toBeVisible();
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    }
  }
});
