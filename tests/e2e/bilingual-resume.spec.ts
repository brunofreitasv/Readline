import { expect, test } from '@playwright/test';
import { integrationClient } from '../integration/fixtures';
import { signInStudio } from './studio-session';

test('one résumé draft, explicit publication, and manual language change never enqueue translation', async ({ page, context, baseURL, browser }) => {
  test.skip(!process.env.TEST_OWNER_EMAIL || !process.env.SUPABASE_SERVICE_ROLE_KEY,
    'Requires disposable loopback Supabase and owner');
  const admin = integrationClient('SUPABASE_SERVICE_ROLE_KEY');
  await signInStudio(context, baseURL!, 'owner');
  const snapshot = async () => {
    const { data, error } = await admin.from('resume_release').select('content,source_locale,canonical_only,source_revision,withdrawn_at');
    if (error) throw error;
    return data;
  };
  const requests = async () => {
    const { data, error } = await admin.from('content_translation_requests').select('id,invalidated_at').eq('subject', 'resume').order('id');
    if (error) throw error;
    return data;
  };
  const initialRequests = await requests();
  const initialRelease = await snapshot();
  expect(initialRelease.every((release) => release.withdrawn_at !== null)).toBe(true);
  const publicPage = await browser.newPage();
  await page.goto('/studio/resume');
  const original = page.getByLabel('Idioma original');
  const summary = page.getByRole('textbox', { name: 'Resumo profissional' });
  const save = page.getByRole('button', { name: 'Salvar rascunho' });
  const publish = page.getByRole('button', { name: 'Publicar currículo' });
  const withdraw = page.getByRole('button', { name: 'Retirar publicação' });
  const more = async () => {
    const details = page.locator('details').filter({ hasText: 'Idioma original e mais opções' });
    if (await details.getAttribute('open') === null) await details.locator('summary').click();
  };
  const choose = async (locale: 'pt' | 'en') => {
    await more();
    if (await original.inputValue() === locale) return;
    await original.selectOption(locale);
    await page.getByRole('button', { name: 'Confirmar idioma' }).click();
    await expect(original).toHaveValue(locale);
  };
  const saved = page.getByText('Rascunho salvo.', { exact: true });
  const checkNoPublicDraft = async (text: string) => {
    for (const locale of ['pt', 'en']) {
      await publicPage.goto(new URL(`/${locale}/resume`, page.url()).href);
      await expect(publicPage.getByText(text, { exact: true })).toHaveCount(0);
    }
  };
  try {
    await choose('en');
    await expect(page.getByRole('group', { name: 'Original · Inglês' })).toHaveCount(1);
    await expect(page.getByRole('tab')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Preparar publicação' })).toHaveCount(0);
    await summary.fill('Synthetic résumé in English.');
    await expect(publish).toHaveCount(0);
    page.once('dialog', (dialog) => dialog.dismiss());
    await page.getByRole('link', { name: 'Artigos', exact: true }).click();
    await expect(page).toHaveURL(/\/studio\/resume$/);
    await expect(summary).toHaveValue('Synthetic résumé in English.');

    // A failed transport does not replace the buffer; the same save can retry.
    await page.route('**/studio/resume', async (route) => {
      if (route.request().headers()['next-action']) await route.abort();
      else await route.continue();
    });
    await save.click();
    await expect(page.getByRole('alert')).toContainText('Tente novamente');
    await expect(summary).toHaveValue('Synthetic résumé in English.');
    await page.unroute('**/studio/resume');
    await save.click();
    await expect(saved).toBeVisible();
    await expect(publish).toBeVisible();
    await checkNoPublicDraft('Synthetic résumé in English.');
    expect(await snapshot()).toEqual(initialRelease);
    await publish.click();
    await expect(page.getByText('Currículo publicado.', { exact: true })).toBeFocused();
    const english = await snapshot();
    expect(english[0]).toMatchObject({ source_locale: 'en', canonical_only: true, withdrawn_at: null });
    expect(Object.keys(english[0].content)).toEqual(['en']);
    await publicPage.goto(new URL('/pt', page.url()).href);
    await expect(publicPage.locator('html')).toHaveAttribute('lang', 'pt-BR');
    await expect(publicPage.locator('.portfolio-theme')).toBeEnabled(); // Wait for hydration before clicking.
    await publicPage.getByRole('link', { name: 'Currículo', exact: true }).click();
    await expect(publicPage).toHaveURL(/\/en\/resume$/);
    await expect(publicPage.locator('html')).toHaveAttribute('lang', 'en-US');
    await expect(publicPage.getByText('Synthetic résumé in English.', { exact: true })).toBeVisible();
    await expect(publicPage.locator('link[rel=alternate][hreflang]')).toHaveCount(0);

    await choose('pt');
    await expect(page.getByRole('group', { name: 'Original · Português' })).toHaveCount(1);
    await expect(summary).toHaveCount(1);
    await summary.fill('Currículo sintético em português.');
    await save.click();
    await expect(saved).toBeVisible();
    await checkNoPublicDraft('Currículo sintético em português.');
    expect(await snapshot()).toEqual(english);
    await publish.click();
    await expect(page.getByText('Currículo publicado.', { exact: true })).toBeVisible();
    const portuguese = await snapshot();
    expect(portuguese[0]).toMatchObject({ source_locale: 'pt', canonical_only: true, withdrawn_at: null });
    expect(Object.keys(portuguese[0].content)).toEqual(['pt']);
    await publicPage.goto(new URL('/en', page.url()).href);
    await expect(publicPage.locator('html')).toHaveAttribute('lang', 'en-US');
    await expect(publicPage.locator('.portfolio-theme')).toBeEnabled();
    await publicPage.getByRole('link', { name: 'Resume', exact: true }).click();
    await expect(publicPage).toHaveURL(/\/pt\/resume$/);
    await expect(publicPage.locator('html')).toHaveAttribute('lang', 'pt-BR');
    await expect(publicPage.getByText('Currículo sintético em português.', { exact: true })).toBeVisible();

    await choose('en');
    await expect(summary).toHaveValue('Synthetic résumé in English.');
    await expect(page.getByText('Conteúdo anterior (privado)')).toBeVisible();
    await page.reload();
    await expect(summary).toHaveValue('Synthetic résumé in English.');
    expect(await snapshot()).toEqual(portuguese);
    expect(await requests()).toEqual(initialRequests);
  } finally {
    await page.unroute('**/studio/resume');
    await page.reload();
    await more();
    if (await withdraw.count()) {
      await withdraw.click();
      await page.getByRole('button', { name: 'Confirmar retirada' }).click();
      await expect(page.getByText('Currículo retirado.', { exact: true })).toBeVisible();
    }
    for (const locale of ['pt', 'en'] as const) {
      await choose(locale);
      const discard = page.getByRole('button', { name: 'Descartar rascunho' });
      if (await discard.isEnabled()) {
        await discard.click();
        await page.getByRole('button', { name: 'Confirmar descarte' }).click();
        await expect(page.getByText('Rascunho descartado.', { exact: true })).toBeVisible();
      }
    }
    await choose('en');
    await publicPage.close();
  }
});
