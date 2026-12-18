import { expect, test } from '@playwright/test';

const articleId = '00000000-0000-4000-8000-000000000003';

test('operational history paginates and distinguishes retry, terminal failure, and load failure', async ({ page, context, request }) => {
  test.skip(process.env.READLINE_EDITORIAL_ARTICLE !== '1', 'Requires migrated loopback article fixture');
  const origins = ['http://localhost:3039', 'http://127.0.0.1:54389'];
  await context.route('**/*', route => origins.includes(new URL(route.request().url()).origin) ? route.continue() : route.abort());
  const fault = async (mode: boolean) => {
    expect((await request.post(origins[1] + '/rest/v1/diagnostics_fixture_fault', { data: { mode } })).ok()).toBe(true);
  };
  await page.goto('/login');
  await page.getByRole('button', { name: 'Entrar com Google' }).click();
  await expect(page).toHaveURL('/studio');
  await page.goto('/studio/articles/' + articleId);
  const history = page.getByText('Histórico operacional', { exact: true }).locator('..');
  await history.getByText('Histórico operacional', { exact: true }).click();
  await expect(history.locator('li')).toHaveCount(20);
  await expect(history.getByText('O provedor limitou as solicitações')).toBeVisible();
  await expect(history.getByText('Próxima tentativa:')).toBeVisible();
  await expect(history.getByText('Sem nova tentativa registrada').first()).toBeVisible();
  await history.getByRole('button', { name: 'Carregar eventos anteriores' }).click();
  await expect(history.locator('li')).toHaveCount(21);
  await expect(history.getByRole('button', { name: 'Carregar eventos anteriores' })).toHaveCount(0);
  try {
    await fault(true);
    await history.getByRole('button', { name: 'Recarregar diagnósticos' }).click();
    await expect(history.getByText('Não foi possível carregar os diagnósticos.')).toBeVisible();
  } finally {
    await fault(false);
  }
  await page.goto('/studio/metrics?window=7d');
  await expect(page.getByRole('link', { name: '7d' })).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('rowheader', { name: 'Consultar Gemini' })).toBeVisible();
  const operations = page.getByRole('region', { name: 'Operação', exact: true });
  await expect(operations.getByText('Não medido', { exact: true })).toBeVisible();
});
