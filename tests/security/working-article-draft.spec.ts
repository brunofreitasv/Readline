import { expect, test } from '@playwright/test';

test('short pauses recover a private draft without filling revision history', async ({ page, context }) => {
  test.skip(process.env.READLINE_EDITORIAL_ARTICLE !== '1', 'Requires the migrated loopback fixture');
  await context.route('**/*', route => ['http://localhost:3039', 'http://127.0.0.1:54389'].includes(new URL(route.request().url()).origin)
    ? route.continue() : route.abort());
  await page.goto('/login');
  await page.getByRole('button', { name: 'Entrar com Google' }).click();
  await expect(page).toHaveURL('/studio');
  await page.getByRole('link', { name: 'Novo artigo' }).click();
  await page.getByLabel('Título').fill('Meu rascunho privado');
  const markdown = page.getByRole('textbox', { name: 'Markdown', exact: true });
  await markdown.fill('Primeira alteração');
  await expect(page.getByText('Rascunho salvo.', { exact: true })).toBeVisible();
  await expect(page).toHaveURL(/\/studio\/articles\/[\da-f-]{36}$/);
  await markdown.fill('Segunda alteração');
  await expect(page.getByText('Rascunho salvo.', { exact: true })).toBeVisible();
  await expect(page.getByText('Histórico de revisões', { exact: true })).toHaveCount(0);
  const draftUrl = page.url();
  await page.getByRole('link', { name: 'Artigos', exact: true }).click();
  await page.getByRole('link', { name: 'Meu rascunho privado', exact: true }).click();
  await expect(page).toHaveURL(draftUrl);
  await page.reload();
  await expect(markdown).toHaveValue('Segunda alteração');
  await expect(page.getByRole('button', { name: 'Publicar', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Salvar versão e revisar' }).click();
  await page.getByRole('link', { name: 'Revisar', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Revisar artigo' })).toBeVisible();
  const history = page.locator('details').filter({ has: page.getByText('Histórico de revisões', { exact: true }) }).first();
  await history.locator('summary').first().click();
  await expect(history.locator('.studio-history > li')).toHaveCount(1);
  await page.getByRole('link', { name: 'Escrever', exact: true }).click();
  await expect(markdown).toHaveValue('Segunda alteração');

  // Autosave stays in the private draft after long idle periods; only an explicit save creates a version.
  await page.clock.install();
  await page.clock.fastForward(600_000);
  await markdown.fill('Terceira alteração');
  await page.clock.fastForward(3100);
  await expect(page.getByText('Rascunho salvo.', { exact: true })).toBeVisible();
  await expect(history.locator('.studio-history > li')).toHaveCount(1);
  await page.clock.fastForward(600_000);
  await expect(page.getByText('Rascunho salvo.', { exact: true })).toBeVisible();
  await expect(history.locator('.studio-history > li')).toHaveCount(1);
});
