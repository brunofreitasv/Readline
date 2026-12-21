import { expect, test } from '@playwright/test';

test.skip(process.env.READLINE_EDITORIAL_ARTICLE !== '1', 'Requires migrated loopback article fixture');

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
    await expect(remove).not.toHaveCSS('border-top-color', 'rgba(0, 0, 0, 0)');
    await expect(page.getByText('Mais ações', { exact: true })).toHaveCount(0);

    const nativeDialogs: string[] = [];
    page.on('dialog', async dialog => {
      nativeDialogs.push(dialog.type());
      await dialog.dismiss();
    });
    await remove.click();
    const dialog = page.getByRole('dialog', { name: 'Remover este artigo do estúdio?' });
    const cancel = dialog.getByRole('button', { name: 'Cancelar', exact: true });
    const confirm = dialog.getByRole('button', { name: 'Remover artigo', exact: true });
    await expect(dialog).toBeVisible();
    await expect(cancel).toBeFocused();
    await expect(confirm).toBeEnabled();
    await cancel.click();
    await expect(dialog).toBeHidden();
    await expect(remove).toBeFocused();

    await remove.click();
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(remove).toBeFocused();

    expect(nativeDialogs).toEqual([]);
    await expect(page).toHaveURL(pageUrl);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);

    await page.getByRole('link', { name: 'Revisar', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Remover artigo', exact: true })).toHaveCount(0);
    await page.getByRole('link', { name: 'Publicar', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Remover artigo', exact: true })).toHaveCount(0);
  });
}

test('only confirming removes a disposable draft from the article list', async ({ page }) => {
  await page.goto('/login');
  await page.getByRole('button', { name: 'Entrar com Google' }).click();
  await expect(page).toHaveURL('/studio');
  await page.goto('/studio/articles/new');
  await page.getByRole('textbox', { name: 'Título', exact: true }).fill('Rascunho descartável do modal');
  await page.getByRole('textbox', { name: 'Markdown', exact: true }).fill('Um artigo privado para testar a remoção.');
  await page.getByRole('button', { name: 'Salvar versão', exact: true }).click();
  await expect(page).toHaveURL(/\/studio\/articles\/[a-f0-9-]{36}/);
  const draftPath = new URL(page.url()).pathname;
  await page.goto('/studio');
  await expect(page.locator(`a[href="${draftPath}"]`)).toBeVisible();
  await page.goto(draftPath);

  await page.locator('.studio-editor-header').getByRole('button', { name: 'Remover artigo', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Remover este artigo do estúdio?' });
  await expect(dialog.getByText('Rascunho descartável do modal', { exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: 'Remover artigo', exact: true }).click();
  await expect(page).toHaveURL('/studio');
  await page.reload();
  await expect(page.locator(`a[href="${draftPath}"]`)).toHaveCount(0);
});
