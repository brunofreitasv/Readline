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
  const versions = page.getByText('Histórico de versões', { exact: true });
  const reviewSummary = page.getByText('Diagnósticos de revisão', { exact: true });
  const publishSummary = page.getByText('Diagnósticos de publicação e distribuição', { exact: true });
  const tab = (name: string) => page.getByRole('link', { name, exact: true });
  await expect(versions).toBeVisible();
  await expect(reviewSummary).toBeHidden();
  await expect(publishSummary).toBeHidden();
  await tab('Revisar').click();
  await expect(versions).toBeHidden();
  await expect(publishSummary).toBeHidden();
  const summary = reviewSummary;
  await expect(summary).toHaveCount(1);
  await expect(page.getByText('Histórico operacional', { exact: true })).toHaveCount(0);
  const history = summary.locator('..');
  await expect(history).toHaveJSProperty('open', false);
  await summary.click();
  await expect(history.getByRole('combobox')).toHaveCount(0);
  const revision = history.locator('details').filter({ has: page.locator('summary').getByText('Revisão 00000000', { exact: true }) });
  const toggle = revision.locator('summary');
  await expect(revision).toHaveJSProperty('open', false);
  await expect(revision.getByRole('button', { name: 'Copiar ID' }).first()).toBeHidden();
  await toggle.focus();
  await toggle.press('Space');
  await expect(revision).toHaveJSProperty('open', true);
  await expect(revision.locator('li')).toHaveCount(20);
  await toggle.click();
  await expect(revision).toHaveJSProperty('open', false);
  await toggle.click();
  await expect(revision).toHaveJSProperty('open', true);
  await expect(history.getByRole('textbox')).toHaveCount(0);
  await history.getByRole('button', { name: 'Copiar ID' }).first().click();
  await expect(history.getByText('Selecione e copie o ID completo:')).toContainText(/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}/);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await expect(history.getByText('O provedor limitou as solicitações')).toBeVisible();
  await expect(history.getByText('Próxima tentativa:')).toBeVisible();
  await expect(history.getByText('Sem nova tentativa registrada').first()).toBeVisible();
  await history.getByRole('button', { name: 'Carregar eventos anteriores' }).click();
  await expect(revision).toHaveCount(1);
  await expect(revision.locator('li')).toHaveCount(21);
  await expect(revision).toHaveJSProperty('open', true);
  await expect(history.getByRole('button', { name: 'Carregar eventos anteriores' })).toHaveCount(0);
  try {
    await fault(true);
    await history.getByRole('button', { name: 'Recarregar diagnósticos' }).click();
    await expect(history.getByText('Não foi possível carregar os diagnósticos.')).toBeVisible();
    await fault(false);
    await tab('Publicar').click();
    await expect(versions).toBeHidden();
    await expect(reviewSummary).toBeHidden();
    await publishSummary.click();
    const distribution = publishSummary.locator('..').getByRole('region', { name: 'Distribuição', exact: true });
    const blog = publishSummary.locator('..').getByRole('region', { name: 'Blog', exact: true });
    await expect(blog).toBeVisible();
    const blogEvent = blog.locator('li > details').first();
    await expect(blogEvent).toHaveJSProperty('open', false);
    await expect(blogEvent.getByRole('button', { name: 'Copiar ID' })).toBeHidden();
    await blogEvent.locator('summary').click();
    await expect(blogEvent.getByRole('button', { name: 'Copiar ID' })).toBeVisible();
    await blogEvent.locator('summary').click();
    await expect(blogEvent).toHaveJSProperty('open', false);
    await expect(distribution.getByText('Não foi possível carregar os diagnósticos.')).toHaveCount(0);
    const publication = distribution.getByRole('combobox', { name: 'Publicação' });
    const empty = distribution.getByText('Nenhum diagnóstico registrado nos últimos 30 dias.');
    await expect(publication.or(empty).first()).toBeVisible();
    if (await publication.count()) {
      const versions = (await publication.locator('option').allTextContents()).map(label => Number(label.match(/\d+/)?.[0]));
      const latest = Math.max(...versions);
      const currentLabel = `Publicação ${latest}`;
      await expect(publication.locator('option:checked')).toHaveText(currentLabel);
      await expect.poll(async () => (await distribution.locator('li').count()) +
        (await distribution.getByText('Nenhum diagnóstico registrado nos últimos 30 dias.').count())).toBeGreaterThan(0);
      await expect(distribution.getByText('Não foi possível carregar os diagnósticos.')).toHaveCount(0);
      if (versions.length > 1) {
        const prior = Math.max(...versions.filter(version => version < latest));
        await publication.selectOption({ label: `Publicação ${prior}` });
        await expect(distribution.getByText('Não foi possível carregar os diagnósticos.')).toHaveCount(0);
        await publication.selectOption({ label: currentLabel });
      }
    } else {
      await expect(distribution.getByText('Nenhum diagnóstico registrado nos últimos 30 dias.')).toBeVisible();
    }
  } finally {
    await fault(false);
  }
  await tab('Revisar').click();
  await reviewSummary.click();
  await expect(history.locator('li')).toHaveCount(20);
  await tab('Escrever').click();
  await expect(versions).toBeVisible();
  await expect(reviewSummary).toBeHidden();
  await expect(publishSummary).toBeHidden();
  await page.goto('/studio/metrics?window=7d');
  await expect(page.getByRole('link', { name: '7d' })).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('rowheader', { name: 'Consultar Gemini' })).toBeVisible();
  const operations = page.getByRole('region', { name: 'Operação', exact: true });
  const queues = operations.getByRole('region', { name: 'Filas prontas para execução' });
  await expect(queues.getByText('Maior espera: —').first()).toBeVisible();
  await expect(operations.getByText('Não medido', { exact: true })).toBeVisible();
});
