import { expect, test } from '@playwright/test';

const articleId = '00000000-0000-4000-8000-000000000003';

test('article diagnostics open lazily, separate workflows, and paginate without duplicate errors', async ({ page, context, request }) => {
  test.skip(process.env.READLINE_EDITORIAL_ARTICLE !== '1', 'Requires migrated loopback article fixture');
  await page.setViewportSize({ width: 390, height: 844 });
  await context.addInitScript(() => Object.defineProperty(navigator, 'clipboard', {
    configurable: true, value: { writeText: async () => { throw new Error('Denied in the test'); } },
  }));
  const origins = ['http://localhost:3039', 'http://127.0.0.1:54389'];
  await context.route('**/*', route => origins.includes(new URL(route.request().url()).origin) ? route.continue() : route.abort());
  const fault = async (mode: boolean) => {
    expect((await request.post(origins[1] + '/rest/v1/diagnostics_fixture_fault', { data: { mode } })).ok()).toBe(true);
  };
  await page.goto('/login');
  await page.getByRole('button', { name: 'Entrar com Google' }).click();
  await expect(page).toHaveURL('/studio');
  await page.goto('/studio/articles/' + articleId);
  const summary = page.getByText('Diagnósticos do artigo', { exact: true });
  await expect(summary).toHaveCount(1);
  await expect(summary).not.toHaveAttribute('open', '');
  await expect(page.getByText('Histórico operacional', { exact: true })).toHaveCount(0);
  const history = summary.locator('..');
  const area = history.getByRole('combobox', { name: 'Área do diagnóstico' });
  await expect(area).toHaveCount(0);
  await summary.click();
  await expect(area).toHaveValue('editorial');
  await expect(history.locator('li')).toHaveCount(20);
  await expect(history.getByRole('textbox')).toHaveCount(0);
  await history.getByRole('button', { name: 'Copiar ID' }).first().click();
  await expect(history.getByText('Selecione e copie o ID completo:')).toContainText(/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}/);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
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
    await fault(false);
    await area.selectOption('distribution');
    await expect(history.getByText('Não foi possível carregar os diagnósticos.')).toHaveCount(0);
    const publication = history.getByRole('combobox').nth(1);
    const publicationCount = await publication.locator('option').count();
    if (publicationCount) {
      const versions = (await publication.locator('option').allTextContents()).map(label => Number(label.match(/\d+/)?.[0]));
      const latest = Math.max(...versions);
      const currentLabel = `Publicação ${latest}`;
      await expect(publication.locator('option:checked')).toHaveText(currentLabel);
      await expect.poll(async () => (await history.locator('li').count()) +
        (await history.getByText('Nenhum diagnóstico registrado nos últimos 30 dias.').count())).toBeGreaterThan(0);
      await expect(history.getByText('Não foi possível carregar os diagnósticos.')).toHaveCount(0);
      if (versions.length > 1) {
        const prior = Math.max(...versions.filter(version => version < latest));
        await publication.selectOption({ label: `Publicação ${prior}` });
        await expect(history.getByText('Não foi possível carregar os diagnósticos.')).toHaveCount(0);
        await publication.selectOption({ label: currentLabel });
      }
    } else {
      await expect(history.getByText('Nenhum diagnóstico registrado nos últimos 30 dias.')).toBeVisible();
    }
  } finally {
    await fault(false);
  }
  await area.selectOption('editorial');
  await expect(history.locator('li')).toHaveCount(20);
  await page.goto('/studio/metrics?window=7d');
  await expect(page.getByRole('link', { name: '7d' })).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('rowheader', { name: 'Consultar Gemini' })).toBeVisible();
  const operations = page.getByRole('region', { name: 'Operação', exact: true });
  const queues = operations.getByRole('region', { name: 'Filas prontas para execução' });
  await expect(queues.getByText('Maior espera: —').first()).toBeVisible();
  await expect(operations.getByText('Não medido', { exact: true })).toBeVisible();
});
