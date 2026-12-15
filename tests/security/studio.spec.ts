import { expect, test } from '@playwright/test';

test.beforeEach(async ({ context }) => {
  const allowed = new Set(['http://localhost:3039', 'http://127.0.0.1:54389']);
  await context.route('**/*', (route) => allowed.has(new URL(route.request().url()).origin)
    ? route.continue()
    : route.abort());
});

test('anonymous visitors browse one site but must sign in for Studio', async ({ page }) => {
  await page.goto('/pt');
  await expect(page.locator('html')).toHaveAttribute('lang', 'pt-BR');
  await page.goto('/en');
  await expect(page).toHaveURL('/pt');
  await expect(page.locator('html')).toHaveAttribute('lang', 'pt-BR');
  await page.goto('/studio');
  await expect(page).toHaveURL('/login');
  await expect(page.getByRole('button', { name: 'Entrar com Google' })).toBeVisible();
});

test('the actual owner session cookie is HttpOnly', async ({ page, context }) => {
  await page.goto('/login');
  await page.getByRole('button', { name: 'Entrar com Google' }).click();
  await expect(page).toHaveURL('/studio');

  const sessionPattern = /^sb-.*-auth-token(?:\.\d+)?$/;
  const metadata = (await context.cookies(page.url()))
    .filter(({ name }) => sessionPattern.test(name))
    .map(({ name, httpOnly, sameSite, secure, path }) => ({ name, httpOnly, sameSite, secure, path }));
  expect(metadata.length).toBeGreaterThan(0);
  for (const cookie of metadata) {
    expect(cookie).toMatchObject({ httpOnly: true, sameSite: 'Lax', secure: false, path: '/' });
  }

  const readableNames = await page.evaluate(() =>
    document.cookie.split(';').map((pair) => pair.trim().split('=')[0]));
  expect(readableNames.some((name) => sessionPattern.test(name))).toBe(false);
});

for (const [screen, path] of [
  ['article editor', '/studio/articles/00000000-0000-4000-8000-000000000003'],
  ['distribution', '/studio/distribution/00000000-0000-4000-8000-000000000005'],
]) {
  test(`owner can sign out from the synthetic ${screen}`, async ({ page }) => {
    await page.goto('/login');
    await page.getByRole('button', { name: 'Entrar com Google' }).click();
    await expect(page).toHaveURL('/studio');
    const signOut = page.getByRole('button', { name: 'Sair', exact: true });
    await expect(signOut).toBeVisible();
    await page.goto(path);
    await expect(page).toHaveURL(path);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await signOut.click();
    await expect(page).toHaveURL('/login');
    await page.goBack({ waitUntil: 'domcontentloaded' });
    // Check the history navigation itself, before separately checking reload.
    expect(await page.locator('#studio-content').count()).toBe(0);
    expect(await signOut.count()).toBe(0);
    await expect(page).toHaveURL('/login');

    await page.reload();
    await expect(page).toHaveURL('/login');
    await expect(signOut).toHaveCount(0);
    await page.goto(path);
    await expect(page).toHaveURL('/login');
  });
}
