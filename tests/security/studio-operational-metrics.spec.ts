import { expect, test } from '@playwright/test';

test('operations shows compact stage cards on mobile and the full table on desktop', async ({ page, context }) => {
  test.skip(process.env.READLINE_EDITORIAL_ARTICLE !== '1', 'Requires migrated diagnostics fixture');
  await context.route('**/*', route => ['http://localhost:3039', 'http://127.0.0.1:54389'].includes(new URL(route.request().url()).origin)
    ? route.continue() : route.abort());
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/login');
  await page.getByRole('button', { name: 'Entrar com Google' }).click();
  await expect(page).toHaveURL('/studio');
  await page.goto('/studio/metrics?window=7d');
  const operations = page.getByRole('region', { name: 'Operação', exact: true });
  const stage = operations.getByRole('listitem').filter({ has: page.getByRole('heading', { name: 'Consultar Gemini' }) });
  await expect(stage).toBeVisible();
  await expect(stage.getByText('Falhas terminais', { exact: true })).toBeVisible();
  await expect(stage.getByText('p95', { exact: true })).toBeVisible();
  const detail = stage.locator('summary');
  await detail.focus();
  await page.keyboard.press('Enter');
  await expect(stage.getByText('Amostras', { exact: true })).toBeVisible();
  await expect(operations.getByRole('table')).toBeHidden();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(stage).toBeHidden();
  await expect(operations.getByRole('rowheader', { name: 'Consultar Gemini' })).toBeVisible();
  await expect(operations.getByRole('link', { name: '7d' })).toHaveAttribute('aria-current', 'page');
});
