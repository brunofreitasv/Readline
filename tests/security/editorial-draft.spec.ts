import { expect, test } from '@playwright/test';

test('an editorial review saves a private draft and lets the author undo individual changes after reload', async ({ page, request }) => {
  test.skip(process.env.READLINE_EDITORIAL_ARTICLE !== '1', 'Requires the isolated migrated DB');
  await page.goto('/login');
  await page.getByRole('button', { name: 'Entrar com Google' }).click();
  await expect(page).toHaveURL('/studio');
  await page.goto('/studio/articles/new');
  await page.getByRole('textbox', { name: 'Título', exact: true }).fill('Rascunho de revisão reversível');
  const editor = page.getByRole('textbox', { name: 'Markdown', exact: true });
  const original = 'Primeira frase. Segunda frase.';
  await editor.fill(original);
  await page.getByRole('button', { name: 'Salvar versão', exact: true }).click();
  await expect(page).toHaveURL(/articles\/[0-9a-f-]{36}/);
  const articleId = new URL(page.url()).pathname.split('/').at(-1);
  await page.getByRole('link', { name: 'Revisar', exact: true }).click();
  if (process.env.READLINE_TEST_SOURCE_FORM === '1') {
    const facts = page.getByRole('checkbox', { name: 'Checagem factual', exact: true });
    await expect(facts).toBeChecked();
    await facts.uncheck();
    await expect(facts).not.toBeChecked();
  }
  await page.getByRole('button', { name: 'Revisar com IA', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Cancelar revisão' })).toBeVisible();
  const finish = await request.post('http://127.0.0.1:54389/rest/v1/editorial_fixture_fault',
    { data: { mode: 'complete-editorial-with-slow-publication', articleId } });
  expect(finish.ok()).toBeTruthy();

  const diff = page.getByRole('region', { name: 'Mudanças no rascunho' });
  try {
    // The write/publish preview is delayed by 9 seconds; the Review result shouldn't wait on it.
    await expect(diff.getByRole('button', { name: 'Reverter trecho' })).toHaveCount(2, { timeout: 7_000 });
    await expect(page.getByRole('button', { name: 'Cancelar revisão' })).toHaveCount(0);
    await expect(page.getByText('Revisão em andamento.', { exact: true })).toHaveCount(0);
  } finally {
    await request.post('http://127.0.0.1:54389/rest/v1/editorial_fixture_fault', { data: { mode: null } });
  }
  await page.reload();
  await expect(diff.getByRole('button', { name: 'Reverter trecho' })).toHaveCount(2);
  const topActions = page.getByRole('button', { name: 'Revisar com IA', exact: true }).locator('..');
  await expect(topActions.getByRole('button', { name: 'Salvar versão revisada', exact: true })).toBeVisible();
  await diff.getByRole('button', { name: 'Reverter trecho' }).first().click();
  await expect(diff.getByText('Trecho revertido e salvo.', { exact: true })).toBeVisible();
  await expect(diff.getByRole('button', { name: 'Restaurar mudança' })).toHaveCount(1);
  await page.getByRole('link', { name: 'Escrever', exact: true }).click();
  await expect(editor).toHaveValue('Primeira frase. Última frase.');
  await page.getByText('Histórico de versões', { exact: true }).click();
  await expect(page.locator('.studio-history > li')).toHaveCount(1);
  await page.getByRole('link', { name: 'Revisar', exact: true }).click();
  await diff.getByRole('button', { name: 'Desfazer revisão inteira' }).click();
  await expect(diff.getByText('Revisão inteira desfeita e salva.', { exact: true })).toBeVisible();
  await expect(diff.getByRole('button', { name: 'Restaurar mudança' })).toHaveCount(2);
  await page.reload();
  await expect(diff.getByRole('button', { name: 'Restaurar mudança' })).toHaveCount(2);
  await page.getByRole('link', { name: 'Escrever', exact: true }).click();
  await expect(editor).toHaveValue(original);
  expect((await request.get('/pt/artigos/rascunho-de-revisao-reversivel')).status()).toBe(404);

  await page.getByRole('link', { name: 'Revisar', exact: true }).click();
  await diff.getByRole('button', { name: 'Restaurar mudança' }).last().click();
  await expect(diff.getByText('Mudança restaurada e salva.', { exact: true })).toBeVisible();
  await expect(diff.getByRole('button', { name: 'Reverter trecho' })).toHaveCount(1);
  if (process.env.READLINE_TEST_SOURCE_FORM === '1') {
    await page.getByText('Opções de checagem factual', { exact: true }).click();
    await page.getByRole('textbox', { name: 'Fontes para uma nova revisão' }).fill('Git public history');
    await page.getByRole('checkbox', { name: 'Revisão editorial', exact: true }).uncheck();
    await page.getByRole('checkbox', { name: 'Checagem factual', exact: true }).check();
    await page.getByRole('button', { name: 'Revisar com IA', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Cancelar revisão' })).toBeVisible();
    const job = await request.post('http://127.0.0.1:54389/rest/v1/editorial_fixture_fault',
      { data: { mode: 'factual-job', articleId } });
    expect(job.ok()).toBe(true);
    expect(await job.json()).toMatchObject({
      body: 'Primeira frase. Última frase.',
      payload: { reviewOptions: { sources: ['Git public history'], recheck: false } },
    });
  } else {
    await page.getByRole('button', { name: 'Salvar versão revisada', exact: true }).click();
    await expect(diff).toHaveCount(0);
  }
  await page.getByRole('link', { name: 'Escrever', exact: true }).click();
  await page.getByText('Histórico de versões', { exact: true }).click();
  await expect(page.locator('.studio-history > li')).toHaveCount(2);
  await expect(editor).toHaveValue('Primeira frase. Última frase.');
});

test('a full review checks the exact edited checkpoint and retains the editorial result on reload', async ({ page, request }) => {
  test.skip(process.env.READLINE_EDITORIAL_ARTICLE !== '1' || process.env.READLINE_TEST_SOURCE_FORM !== '1', 'Requires source search fixture');
  await page.goto('/login');
  await page.getByRole('button', { name: 'Entrar com Google' }).click();
  await expect(page).toHaveURL('/studio');
  await page.goto('/studio/articles/new');
  await page.getByRole('textbox', { name: 'Título', exact: true }).fill('Revisão completa automática');
  await page.getByRole('textbox', { name: 'Markdown', exact: true }).fill('Primeira frase. Segunda frase.');
  await page.getByRole('button', { name: 'Salvar versão', exact: true }).click();
  await expect(page).toHaveURL(/articles\/[0-9a-f-]{36}/);
  const articleId = new URL(page.url()).pathname.split('/').at(-1);
  await page.getByRole('link', { name: 'Revisar', exact: true }).click();
  await expect(page.getByRole('checkbox', { name: 'Revisão editorial', exact: true })).toBeChecked();
  await expect(page.getByRole('checkbox', { name: 'Checagem factual', exact: true })).toBeChecked();
  await page.getByRole('button', { name: 'Revisar com IA', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Cancelar revisão' })).toBeVisible();
  const fixture = 'http://127.0.0.1:54389/rest/v1/editorial_fixture_fault';
  expect((await request.post(fixture, { data: { mode: 'complete-editorial', articleId } })).ok()).toBe(true);
  await expect.poll(async () => {
    const res = await request.post(fixture, { data: { mode: 'factual-job', articleId } });
    return (await res.json())?.body;
  }, { timeout: 7000 }).toBe('Frase inicial. Última frase.');
  await page.reload();
  await expect(page.getByText('Revisão editorial concluída nesta rodada, antes da checagem factual.', { exact: true })).toBeVisible();
  await expect(page.getByText(/Histórico editorial/)).toHaveCount(0);
  const diff = page.getByRole('region', { name: 'Mudanças no rascunho' });
  await expect(diff.getByText('Frase inicial.', { exact: true })).toBeVisible();
  expect((await request.post(fixture, { data: { mode: 'complete-factual', articleId } })).ok()).toBe(true);
  await expect(page.getByText('Checagem concluída · Nenhuma afirmação verificável identificada', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: /^(Checar fatos|Repetir checagem factual)$/ })).toHaveCount(0);
  await diff.getByRole('button', { name: 'Reverter trecho' }).first().click();
  await expect(diff.getByRole('button', { name: 'Restaurar mudança' })).toHaveCount(1);
  await expect(page.getByText('A checagem é da versão salva. As mudanças no rascunho ainda não foram checadas.', { exact: true })).toBeVisible();
  await page.reload();
  await expect(diff.getByRole('button', { name: 'Restaurar mudança' })).toHaveCount(1);
  await page.getByRole('link', { name: 'Escrever', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Markdown', exact: true })).toHaveValue('Primeira frase. Última frase.');

  expect((await request.get('/pt/artigos/revisao-completa-automatica')).status()).toBe(404);
});

test('shows why Gemini made no edits and keeps its linked factual check in the same round', async ({ page, request }) => {
  test.skip(process.env.READLINE_EDITORIAL_ARTICLE !== '1' || process.env.READLINE_TEST_SOURCE_FORM !== '1', 'Requires source search fixture');
  await page.goto('/login');
  await page.getByRole('button', { name: 'Entrar com Google' }).click();
  await expect(page).toHaveURL('/studio');
  await page.goto('/studio/articles/new');
  await page.getByRole('textbox', { name: 'Título', exact: true }).fill('Revisão sem correções');
  await page.getByRole('textbox', { name: 'Markdown', exact: true }).fill('Pedi a otimizacao. Teste novamenteh.');
  await page.getByRole('button', { name: 'Salvar versão', exact: true }).click();
  await expect(page).toHaveURL(/articles\/[0-9a-f-]{36}/);
  const articleId = new URL(page.url()).pathname.split('/').at(-1);
  await page.getByRole('link', { name: 'Revisar', exact: true }).click();
  const fixture = 'http://127.0.0.1:54389/rest/v1/editorial_fixture_fault';
  const diff = page.getByRole('region', { name: 'Mudanças no rascunho' });
  for (const [mode, message] of [
    ['complete-editorial-empty', /O Gemini não retornou sugestões nesta rodada/],
    ['complete-editorial-rejected', /nenhuma passou pela validação/],
  ] as const) {
    await page.getByRole('button', { name: 'Revisar com IA', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Cancelar revisão' })).toBeVisible();
    expect((await request.post(fixture, { data: { mode, articleId } })).ok()).toBe(true);
    await expect(diff.getByText(message)).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText('Concluída · Resultado da rodada anterior', { exact: true })).toHaveCount(0);
    expect((await request.post(fixture, { data: { mode: 'complete-factual', articleId } })).ok()).toBe(true);
    await expect(page.getByText(/Checagem concluída · Nenhuma afirmação verificável/)).toBeVisible();
    await page.reload();
    await expect(diff.getByText(message)).toBeVisible();
  }
});
