import { expect, test } from '@playwright/test';

const articleId = '00000000-0000-4000-8000-000000000003';

for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  test(`Write exposes the remove action in the header and asks before deleting at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.goto('/login');
    await page.getByRole('button', { name: 'Entrar com Google' }).click();
    await expect(page).toHaveURL('/studio');
    const pageUrl = '/studio/articles/' + articleId;
    await page.goto(pageUrl);
    const header = page.locator('.studio-editor-header');
    const remove = header.getByRole('button', { name: 'Remover artigo', exact: true });
    await expect(header.getByRole('button', { name: 'Continuar para revisão', exact: true })).toBeVisible();
    await expect(remove).toBeInViewport();
    await expect(page.getByText('Mais ações', { exact: true })).toHaveCount(0);

    const confirmation = new Promise<{ type: string; message: string }>(resolve => {
      page.once('dialog', async dialog => {
        const details = { type: dialog.type(), message: dialog.message() };
        await dialog.dismiss();
        resolve(details);
      });
    });
    await remove.click();
    expect(await confirmation).toEqual({ type: 'confirm', message: 'Remover este artigo do estúdio?' });
    await expect(page).toHaveURL(pageUrl);
    await expect(remove).toBeEnabled();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);

    await page.getByRole('link', { name: 'Revisar', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Remover artigo', exact: true })).toHaveCount(0);
    await page.getByRole('link', { name: 'Publicar', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Remover artigo', exact: true })).toHaveCount(0);
  });
}
