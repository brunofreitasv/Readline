import { expect, test } from '@playwright/test';

test('Login restores the saved public theme across a full page load', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/en');
  await page.getByRole('button', { name: 'Use dark theme' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-editorial-theme', 'dark');

  await page.goto('/login');
  await expect(page.locator('.studio-surface')).toHaveCSS('background-color', 'rgb(23, 23, 25)');
  await expect(page.locator('html')).toHaveAttribute('data-editorial-theme', 'dark');
  await expect(page.locator('html')).toHaveAttribute('lang', 'pt-BR');
  await expect(page.getByRole('button', { name: 'Entrar com Google' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'readline', exact: true })).toHaveAttribute('href', '/pt');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('Login restores an explicit light theme and skips to sign-in', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto('/login');
  await page.getByRole('button', { name: 'Ativar tema claro' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-editorial-theme', 'light');

  await page.reload();
  await expect(page.locator('.studio-surface')).toHaveCSS('background-color', 'rgb(250, 250, 248)');
  await expect(page.locator('html')).toHaveAttribute('data-editorial-theme', 'light');
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: 'Pular para o conteúdo' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('main')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Entrar com Google' })).toBeFocused();
});

test('Login keeps the existing alert for both sign-in errors', async ({ page }) => {
  for (const error of ['unauthorized', 'auth']) {
    await page.goto(`/login?error=${error}`);
    await expect(page.getByRole('main').getByRole('alert')).toHaveText('A conta não está autorizada.');
  }
});

for (const [colorScheme, background] of [
  ['dark', 'rgb(23, 23, 25)'],
  ['light', 'rgb(250, 250, 248)'],
] as const) {
  test(`Login follows the system ${colorScheme} theme without a saved preference`, async ({ page }) => {
    await page.emulateMedia({ colorScheme });
    await page.goto('/login');
    await expect(page.locator('html')).not.toHaveAttribute('data-editorial-theme');
    await expect(page.locator('.studio-surface')).toHaveCSS('background-color', background);
  });
}
