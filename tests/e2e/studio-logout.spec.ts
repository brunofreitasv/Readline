import { expect, test } from '@playwright/test';
import { signInStudio } from './studio-session';

for (const path of ['/studio', '/studio/settings', '/studio/resume', '/studio/metrics']) {
  test(`owner can end the current session from ${path}`, async ({ page, context, baseURL }) => {
    test.skip(!process.env.TEST_OWNER_EMAIL, 'Requires a disposable local owner account');
    if (!baseURL) throw new Error('Playwright baseURL is required');
    await signInStudio(context, baseURL, 'owner');
    await page.setViewportSize({ width: 390, height: 844 });
    const signOut = page.getByRole('button', { name: 'Sair', exact: true });
    const previousStudioPath = path === '/studio' ? '/studio/settings' : '/studio';
    await page.goto(previousStudioPath);
    await expect(page).toHaveURL(previousStudioPath);
    await expect(signOut).toBeVisible();
    await page.goto(path);
    await expect(signOut).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    const response = page.waitForResponse((candidate) => candidate.request().method() === 'POST'
      && new URL(candidate.url()).pathname === path);
    await signOut.click();
    expect((await response).status()).toBe(303);
    await expect(page).toHaveURL(/\/login$/);
    expect((await context.cookies()).some(({ name }) => /^(sb-.*-auth-token)(\.\d+)?$/.test(name))).toBe(false);

    await page.goBack({ waitUntil: 'domcontentloaded' });
    // A reload must not hide a restored private document.
    expect(await page.locator('#studio-content').count()).toBe(0);
    expect(await signOut.count()).toBe(0);
    await expect(page).toHaveURL('/login');

    await page.reload();
    await expect(page).toHaveURL('/login');
    await expect(signOut).toHaveCount(0);
    await page.goto(path);
    await expect(page).toHaveURL(/\/login$/);
    const exported = await context.request.get('/api/exports/00000000-0000-4000-8000-000000000004', { maxRedirects: 0 });
    expect(exported.status()).toBe(307);
    expect(exported.headers().location).toBe('/login');
  });
}
