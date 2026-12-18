import { expect, test } from '@playwright/test';

test('an owner switches public and Studio chrome without changing authored content', async ({ page, context }) => {
  test.skip(process.env.READLINE_EDITORIAL_ARTICLE !== '1', 'Requires the migrated loopback fixture');
  const origins = new Set(['http://localhost:3039', 'http://127.0.0.1:54389']);
  await context.route('**/*', route => origins.has(new URL(route.request().url()).origin)
    ? route.continue() : route.abort());

  await page.goto('/login');
  await page.getByRole('button', { name: 'Entrar com Google' }).click();
  await expect(page).toHaveURL('/studio');
  await page.getByRole('link', { name: 'Configurações', exact: true }).click();
  await page.getByRole('tab', { name: 'Idioma da interface' }).click();
  await page.getByRole('combobox', { name: 'Idioma da interface' }).selectOption('en');
  await page.getByRole('button', { name: 'Salvar idioma' }).click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en-US');
  await expect(page.getByRole('status').filter({ hasText: 'Language saved.' })).toBeVisible();

  try {
    await page.getByRole('link', { name: 'Résumé', exact: true }).click();
    const summary = page.getByRole('textbox', { name: 'Professional summary' });
    await expect(summary).toHaveValue('Original English CV');
    await expect(summary).toHaveAttribute('lang', 'en-US');

    await page.goto('/pt');
    await expect(page.getByRole('navigation').getByRole('link', { name: 'Articles' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Slogan público PT' })).toHaveAttribute('lang', 'pt-BR');
  } finally {
    await page.goto('/studio/settings');
    await page.getByRole('tab', { name: 'Interface language' }).click();
    await page.getByRole('combobox', { name: 'Interface language' }).selectOption('pt');
    await page.getByRole('button', { name: 'Save language' }).click();
    await expect(page.locator('html')).toHaveAttribute('lang', 'pt-BR');
    await expect(page.getByRole('status').filter({ hasText: 'Idioma salvo.' })).toBeVisible();
  }
});
