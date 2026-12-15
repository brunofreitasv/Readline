import { expect, test } from '@playwright/test';

const articleId = '00000000-0000-4000-8000-000000000003';
const revisionId = '00000000-0000-4000-8000-000000000005';

test.beforeEach(async ({ context }) => {
  await context.route('**/*', route => ['http://localhost:3039', 'http://127.0.0.1:54389'].includes(new URL(route.request().url()).origin)
    ? route.continue() : route.abort());
});

test('removed social endpoints have no handler', async ({ request }) => {
  for (const path of ['/api/linkedin/connect', '/api/linkedin/callback', '/api/exports/' + revisionId]) {
    expect((await request.get(path, { maxRedirects: 0 })).status(), path).toBe(404);
  }
  expect((await request.post('/api/linkedin/connect', { maxRedirects: 0 })).status()).toBe(404);
});

for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  test(`one editorial review control on ${viewport.width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize(viewport);
    await page.emulateMedia({ colorScheme: viewport.width < 500 ? 'dark' : 'light' });
    await page.goto('/login');
    await page.getByRole('button', { name: 'Entrar com Google' }).click();
    await expect(page).toHaveURL('/studio');
    await expect(page.getByText(/Conectar LinkedIn/)).toHaveCount(0);
    expect((await page.goto('/studio/distribution/' + revisionId))?.status()).toBe(404);
    await page.goto('/studio/articles/' + articleId);
    await expect(page.getByRole('heading', { name: 'Revisar artigo' })).toHaveCount(1);
    await expect(page.getByRole('button', { name: 'Solicitar revisão' })).toHaveCount(1);
    await expect(page.getByRole('heading', { name: 'Revisão editorial' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Checagem factual' })).toBeVisible();
    await expect(page.getByText(/Preparar LinkedIn e Substack/)).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
    if (process.env.READLINE_EDITORIAL_ARTICLE === '1') {
      await expect(page.getByText('Evidência insuficiente', { exact: true })).toBeVisible();
      await page.getByRole('heading', { name: 'Revisar artigo' }).evaluate(element => element.scrollIntoView({ behavior: 'instant', block: 'start' }));
      await page.screenshot({ path: testInfo.outputPath(`editorial-${viewport.width}x${viewport.height}.png`) });
    }
  });
}

test('cannot approve a preview whose full review is missing or failed; retries restore exact findings', async ({ page, request }) => {
  test.skip(process.env.READLINE_EDITORIAL_ARTICLE !== '1', 'Requires migrated loopback article fixture');
  const setFault = async (mode: 'error' | 'missing' | null) => {
    expect((await request.post('http://127.0.0.1:54389/rest/v1/editorial_fixture_fault', { data: { mode } })).ok()).toBe(true);
  };
  await page.goto('/login');
  await page.getByRole('button', { name: 'Entrar com Google' }).click();
  await expect(page).toHaveURL('/studio');
  try {
    for (const mode of ['missing', 'error'] as const) {
      await setFault(mode);
      await page.goto('/studio/articles/' + articleId);
      await expect(page.getByText('Não foi possível sincronizar a revisão e a publicação.')).toBeVisible();
      await expect(page.getByRole('button', { name: 'Publicar', exact: true })).toHaveCount(0);
      await expect(page.getByRole('group', { name: 'Reconheça os apontamentos desta revisão antes de publicar' })).toHaveCount(0);
      await setFault(null);
      await page.getByRole('button', { name: 'Atualizar revisão e prévia' }).click();
      await expect(page.getByText(/Trecho retornado pelo Tavily/)).toBeVisible();
      await expect(page.getByRole('button', { name: 'Publicar', exact: true })).toBeDisabled();
    }
  } finally {
    await setFault(null);
  }
});

test('batch edits require a preview, preserve unsaved text, and publish the exact saved revision', async ({ page, context, request }) => {
  test.skip(process.env.READLINE_EDITORIAL_ARTICLE !== '1', 'Requires migrated loopback article fixture');
  const deliveryBridge = process.env.READLINE_N8N_BROWSER_BRIDGE;
  if (deliveryBridge) test.setTimeout(90_000);
  await page.goto('/login');
  await page.getByRole('button', { name: 'Entrar com Google' }).click();
  await expect(page).toHaveURL('/studio');
  await page.goto('/studio/articles/' + articleId);
  await expect(page.getByText('Evidência insuficiente', { exact: true })).toBeVisible();
  await expect(page.getByText(/Trecho retornado pelo Tavily; página integral não verificada/)).toBeVisible();
  const editor = page.getByRole('textbox', { name: 'Markdown', exact: true });
  const first = page.getByRole('checkbox', { name: /Selecionar: Primeira frase/ });
  await first.focus();
  await page.keyboard.press('Space');
  await expect(first).toBeChecked();
  await page.getByRole('checkbox', { name: /Selecionar: Segunda frase/ }).check();
  await expect(page.getByRole('button', { name: 'Aplicar e salvar nova revisão' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Prévia das alterações (2)' }).click();
  await expect(page.locator('del')).toHaveText(['Primeira frase.', 'Segunda frase.']);
  await expect(page.locator('ins')).toHaveText('Primeira edição.');
  const apply = page.getByRole('button', { name: 'Aplicar e salvar nova revisão' });
  const before = await editor.inputValue();
  await editor.fill('Texto local ainda não salvo');
  await expect(apply).toBeDisabled();
  await expect(editor).toHaveValue('Texto local ainda não salvo');
  // Restore the old content explicitly and reload before its autosave.
  await editor.fill(before);
  await page.reload();
  await page.getByRole('checkbox', { name: /Selecionar: Primeira frase/ }).check();
  await page.getByRole('checkbox', { name: /Selecionar: Segunda frase/ }).check();
  await page.getByRole('button', { name: 'Prévia das alterações (2)' }).click();
  await apply.click();
  await expect(editor).toHaveValue('Primeira edição.  A informação não tem fonte suficiente.');
  await expect(page.getByText('Sugestões salvas em uma nova revisão')).toBeVisible();
  await expect(page.getByText('Busca de fontes indisponível', { exact: true })).toBeVisible();

  // The opt-in dry-run asks the runtime harness to send the exact published event.
  const sendToN8n = async (phase: 'original' | 'update') => {
    if (!deliveryBridge) throw Error('No browser control bridge configured');
    const url = new URL(deliveryBridge);
    if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.pathname !== '/browser-deliver'
        || url.username || url.password || url.search || url.hash) throw Error('Expected the isolated browser control endpoint');
    const response = await request.post(url.href, {
      headers: { authorization: 'Bearer ' + process.env.READLINE_FIXTURE_OUTBOX_TOKEN },
      data: { phase },
    });
    expect(response.ok(), await response.text()).toBe(true);
    await page.reload();
    await expect(page.getByText('Entrega do evento: aceita pelo serviço de distribuição. Isso não confirma uma publicação externa.')).toBeVisible();
  };
  // A second client changes the review token while the first has no review.
  const second = await context.newPage();
  await second.goto('/studio/articles/' + articleId);
  const publish = page.getByRole('button', { name: 'Publicar', exact: true });
  await expect(publish).toBeEnabled();
  await second.getByRole('button', { name: 'Solicitar revisão' }).click();
  await expect(second.getByText('Aguarde ou cancele a revisão para poder publicar.')).toBeVisible();
  await expect(second.getByRole('button', { name: 'Publicar', exact: true })).toBeDisabled();
  await second.getByRole('button', { name: 'Cancelar revisão' }).click();
  await expect(second.getByRole('button', { name: 'Cancelar revisão' })).toHaveCount(0);
  await publish.click();
  await expect(page.getByText(/A revisão mudou. Confira/)).toBeVisible();
  await expect(publish).toBeEnabled();
  await publish.click();
  await expect(page.getByText('Publicado no blog.', { exact: true })).toBeVisible();
  await expect(page.getByText('Entrega do evento: pendente')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Ver artigo' })).toHaveAttribute('href', '/pt/artigos/fixture-private');

  if (deliveryBridge) await sendToN8n('original');
  await editor.fill('Primeira edição atualizada.');
  await page.getByRole('button', { name: 'Salvar', exact: true }).click();
  const update = page.getByRole('button', { name: 'Publicar atualização', exact: true });
  await expect(update).toBeEnabled();
  // The preview was approved against a live original. A concurrent
  // withdrawal must not be undone by submitting that earlier preview.
  await second.reload();
  second.once('dialog', dialog => dialog.accept());
  await second.getByRole('button', { name: 'Retirar do blog', exact: true }).click();
  await expect(second.getByText('Retirado do blog.', { exact: true })).toBeVisible();
  await update.click();
  await expect(page.getByText(/A publicação no blog mudou/)).toBeVisible();
  await expect(page.getByRole('link', { name: 'Ver artigo' })).toHaveCount(0);
  await expect(update).toBeEnabled();
  await update.click();
  await expect(page.getByText('Publicado no blog.', { exact: true })).toBeVisible();
  await expect(page.getByText('Entrega do evento: pendente')).toBeVisible();

  if (deliveryBridge) {
    await sendToN8n('update');
  } else {
    const finish = async (outcome: 'accepted' | 'INVALID_PUBLICATION_EVENT') => {
      const response = await request.post('http://127.0.0.1:54389/rest/v1/editorial_fixture_delivery', { data: { outcome } });
      expect(response.ok()).toBe(true);
      return (await response.json()).eventId as string;
    };
    const failedEvent = await finish('INVALID_PUBLICATION_EVENT');
    await page.reload();
    await expect(page.getByText('Entrega do evento: falhou')).toBeVisible();
    const retry = page.getByRole('button', { name: 'Tentar entrega novamente' });
    await retry.click();
    await expect(page.getByText('Entrega do evento: pendente')).toBeVisible();
    expect(await finish('accepted')).toBe(failedEvent);
    await page.reload();
    await expect(page.getByText('Entrega do evento: aceita pelo serviço de distribuição. Isso não confirma uma publicação externa.')).toBeVisible();
    await expect(retry).toHaveCount(0);
  }

  await page.goto('/pt/artigos/fixture-private');
  await expect(page.getByText('Primeira edição atualizada.', { exact: true }).last()).toBeVisible();
  await page.goto('/pt');
  await expect(page.locator('a[href="https://www.linkedin.com/in/fixture/"]').first()).toBeVisible();
});
