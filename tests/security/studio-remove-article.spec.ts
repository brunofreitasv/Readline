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
    const dialog = page.getByRole('dialog', { name: 'Excluir este artigo definitivamente?' });
    const cancel = dialog.getByRole('button', { name: 'Cancelar', exact: true });
    const confirm = dialog.getByRole('button', { name: 'Excluir definitivamente', exact: true });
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

test('archives and restores a private draft, and only requests deletion on confirmation', async ({ page }) => {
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

  await page.getByRole('button', { name: 'Arquivar artigo', exact: true }).click();
  const archive = page.getByRole('dialog', { name: 'Arquivar este artigo?' });
  await expect(archive.getByText(/tentará cancelar/)).toBeVisible();
  await archive.getByRole('button', { name: 'Arquivar artigo' }).click();
  await expect(page.getByRole('heading', { name: 'Artigo arquivado' })).toBeVisible();
  await page.getByRole('link', { name: 'Ver artigos arquivados' }).click();
  await expect(page).toHaveURL('/studio?status=archived');
  await expect(page.getByText('Arquivado', { exact: true })).toBeVisible();
  await page.goto('/studio');
  await expect(page.locator(`a[href="${draftPath}"]`)).toHaveCount(0);
  await page.getByRole('link', { name: /^Arquivados/ }).click();
  await page.getByRole('listitem').filter({ hasText: 'Rascunho descartável do modal' })
    .getByRole('link', { name: 'Opções de restauração' }).click();
  await page.getByRole('button', { name: 'Restaurar como rascunho' }).click();
  await expect(page.getByRole('textbox', { name: 'Título' })).toHaveValue('Rascunho descartável do modal');
  await page.locator('.studio-editor-header').getByRole('button', { name: 'Remover artigo', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Excluir este artigo definitivamente?' });
  await expect(dialog.getByText('Rascunho descartável do modal', { exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: 'Excluir definitivamente', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Exclusão pendente' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Restaurar como rascunho' })).toHaveCount(0);
  await page.goto('/studio');
  await expect(page.locator(`a[href="${draftPath}"]`)).toHaveCount(0);
});

test('verifies two ambiguous Buffer receipts separately before the worker can finalize', async ({ page, request }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const fixture = 'http://127.0.0.1:54389/rest/v1/editorial_fixture_fault';
  const seeded = await request.post(fixture, { data: { mode: 'ambiguous-removal-fixture' } });
  expect(seeded.ok()).toBe(true);
  const { id } = await seeded.json();
  await page.goto('/login');
  await page.getByRole('button', { name: 'Entrar com Google' }).click();
  await expect(page).toHaveURL('/studio');
  await page.goto('/studio/articles/' + id);

  const action = 'Confirmar ausência no Buffer';
  const status = 'Ausência confirmada por você';
  const first = page.getByRole('listitem').filter({ hasText: 'Publicação 1' });
  const second = page.getByRole('listitem').filter({ hasText: 'Publicação 2' });
  await first.getByRole('button', { name: action }).click();
  const dialog = page.getByRole('dialog', { name: 'Confirmar ausência deste envio?' });
  await expect(dialog.getByText('fixture-receipt-1', { exact: true })).toBeVisible();
  await expect(dialog.getByText(/fila, os rascunhos e as aprovações/)).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Cancelar' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(first).toContainText('Verificação necessária');

  await first.getByRole('button', { name: action }).click();
  await dialog.getByRole('button', { name: 'Conferi: o envio não está no Buffer' }).click();
  await expect(first).toContainText(status);
  await expect(second).toContainText('Verificação necessária');
  await expect(page.getByRole('heading', { name: 'Exclusão pendente' })).toBeVisible();

  await second.getByRole('button', { name: action }).click();
  await expect(dialog.getByText('fixture-receipt-2', { exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: 'Conferi: o envio não está no Buffer' }).click();
  await expect(second).toContainText(status);
  await expect(page.getByRole('button', { name: action })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

  await expect.poll(async () => {
    const tick = await request.post('/api/internal/worker', { headers: { Authorization: 'Bearer local-test-fixture-worker' } });
    expect(tick.status()).toBe(200);
    await page.reload();
    return page.getByRole('heading', { name: 'Artigo excluído' }).isVisible();
  }).toBe(true);
});
