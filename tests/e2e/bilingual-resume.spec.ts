import { expect, test } from '@playwright/test';
import { integrationClient } from '../integration/fixtures';
import { signInStudio } from './studio-session';

test('one résumé draft survives reloads and stale saves without changing its language or publishing', async ({ page, context, baseURL, browser }) => {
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
  const summary = page.getByRole('textbox', { name: 'Resumo profissional' });
  const save = page.getByRole('button', { name: 'Salvar rascunho' });
  const publish = page.getByRole('button', { name: 'Publicar currículo' });
  const withdraw = page.getByRole('button', { name: 'Retirar publicação' });
  const more = async () => {
    const details = page.locator('details').filter({ has: page.getByText('Mais opções', { exact: true }) });
    if (await details.getAttribute('open') === null) await details.locator('summary').click();
  };
  const saved = page.getByText('Rascunho salvo.', { exact: true });
  const checkNoPublicDraft = async (text: string) => {
    for (const locale of ['pt', 'en']) {
      await publicPage.goto(new URL(`/${locale}/resume`, page.url()).href);
      await expect(publicPage.getByText(text, { exact: true })).toHaveCount(0);
    }
  };
  try {
    await expect(page.getByRole('group', { name: 'Conteúdo', exact: true })).toHaveCount(1);
    await expect(summary).toHaveAttribute('lang', 'en-US');
    await expect(page.getByText(/Original · Inglês/)).toHaveCount(0);
    await expect(page.getByRole('tab')).toHaveCount(0);
    await expect(page.getByRole('combobox')).toHaveCount(0);
    await expect(summary).toHaveCount(1);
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
    for (const locale of ['pt', 'en']) {
      await publicPage.goto(new URL(`/${locale}/resume`, page.url()).href);
      await expect(publicPage).toHaveURL(/\/pt\/resume$/);
      await expect(publicPage.getByText('Synthetic résumé in English.', { exact: true })).toBeVisible();
      await expect(publicPage.locator('link[rel=alternate][hreflang]')).toHaveCount(0);
    }
    await page.reload();
    await expect(summary).toHaveValue('Synthetic résumé in English.');

    const otherTab = await context.newPage();
    try {
      await otherTab.goto('/studio/resume');
      await expect(otherTab.getByRole('textbox', { name: 'Resumo profissional' })).toHaveValue('Synthetic résumé in English.');
      await summary.fill('Synthetic private edit from first tab.');
      await save.click();
      await expect(saved).toBeVisible();
      const otherSummary = otherTab.getByRole('textbox', { name: 'Resumo profissional' });
      await otherSummary.fill('Unsaved text from stale tab.');
      await otherTab.getByRole('button', { name: 'Salvar rascunho' }).click();
      await expect(otherTab.getByRole('alert')).toContainText('O currículo mudou em outra sessão.');
      await expect(otherSummary).toHaveValue('Unsaved text from stale tab.');
    } finally {
      await otherTab.close();
    }
    await checkNoPublicDraft('Synthetic private edit from first tab.');
    await page.reload();
    await expect(summary).toHaveValue('Synthetic private edit from first tab.');
    expect(await snapshot()).toEqual(english);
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
    const discard = page.getByRole('button', { name: 'Descartar rascunho' });
    if (await discard.isEnabled()) {
      await discard.click();
      await page.getByRole('button', { name: 'Confirmar descarte' }).click();
      await expect(page.getByText('Rascunho descartado.', { exact: true })).toBeVisible();
    }
    await publicPage.close();
  }
});
