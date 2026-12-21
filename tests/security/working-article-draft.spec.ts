import { expect, test } from '@playwright/test';

test('draft saves keep time receipts, avoid revisions, and require explicit version and AI actions', async ({ page, context, request }) => {
  test.skip(process.env.READLINE_EDITORIAL_ARTICLE !== '1', 'Requires the migrated loopback fixture');
  await context.route('**/*', route => ['http://localhost:3039', 'http://127.0.0.1:54389'].includes(new URL(route.request().url()).origin)
    ? route.continue() : route.abort());
  await page.goto('/login');
  await page.getByRole('button', { name: 'Entrar com Google' }).click();
  await expect(page).toHaveURL('/studio');
  await page.getByRole('link', { name: 'Novo artigo' }).click();
  // Keep the router cache on the same timeline as the initial navigation.
  await page.clock.install();
  expect((await request.post('http://127.0.0.1:54389/rest/v1/editorial_fixture_fault', { data: { mode: 'delay-next-draft-save' } })).ok()).toBe(true);
  await page.getByLabel('Título').fill('Meu rascunho privado');
  const markdown = page.getByRole('textbox', { name: 'Markdown', exact: true });
  const saveStatus = page.locator('.studio-save-status');
  await markdown.fill('Primeira alteração');
  await page.clock.fastForward(600);
  await expect(saveStatus).toHaveText('Alterações locais');
  await markdown.fill('Primeira alteração em andamento');
  await page.clock.fastForward(900);
  await expect(saveStatus).toHaveText('Alterações locais');
  await page.clock.fastForward(400);
  await expect(saveStatus).toHaveText('Salvando rascunho…', { timeout: 800 });
  await markdown.fill('Texto mais novo durante a resposta lenta');
  await expect(page.getByRole('button', { name: 'Salvando rascunho…', exact: true })).toBeDisabled();
  await page.clock.pauseAt(new Date((await page.evaluate(() => Date.now())) + 1300));
  await page.waitForTimeout(1000);
  await page.clock.runFor(25);
  await expect(saveStatus).toHaveText(/^Rascunho salvo às \d{2}h\d{2}$/);
  await page.clock.resume();
  await expect(page).toHaveURL(/\/studio\/articles\/[\da-f-]{36}$/);
  await expect(markdown).toHaveValue('Texto mais novo durante a resposta lenta');
  await expect(page.getByRole('button', { name: 'Salvar versão', exact: true })).toBeEnabled();
  await expect(page.getByText('Histórico de versões', { exact: true })).toHaveCount(0);
  await page.getByRole('link', { name: 'Revisar', exact: true }).click();
  await expect(page.getByText('Seu rascunho já foi salvo. Para revisar ou publicar este texto, salve uma versão.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Salvar versão e continuar' })).toBeEnabled();
  await page.getByRole('link', { name: 'Escrever', exact: true }).click();
  expect((await request.post('http://127.0.0.1:54389/rest/v1/editorial_fixture_fault', { data: { mode: 'fail-next-draft-save' } })).ok()).toBe(true);
  await markdown.fill('Texto preservado após perda de conexão');
  await page.clock.fastForward(3100);
  await expect(saveStatus).toHaveText('Não foi possível salvar o rascunho. Tente novamente.');
  await page.getByRole('button', { name: 'Tentar salvar novamente' }).click();
  await expect(saveStatus).toHaveText(/^Rascunho salvo às \d{2}h\d{2}$/);
  await expect(markdown).toHaveValue('Texto preservado após perda de conexão');
  const savedStatus = await saveStatus.textContent();
  const draftUrl = new URL(page.url()).pathname;
  await page.getByRole('link', { name: 'Artigos', exact: true }).click();
  await page.getByRole('link', { name: 'Meu rascunho privado', exact: true }).click();
  await expect(page).toHaveURL(draftUrl);
  await page.reload();
  await expect(markdown).toHaveValue('Texto preservado após perda de conexão');
  await expect(saveStatus).toHaveText(savedStatus!);
  await expect(page.getByRole('button', { name: 'Publicar no blog', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Salvar versão' }).evaluate(button => {
    button.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    button.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  });
  await page.getByRole('link', { name: 'Revisar', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Revisar artigo' })).toBeVisible();
  const history = page.getByText('Histórico de versões', { exact: true });
  const versions = history.locator('..').locator('.studio-history > li');
  await expect(history).toBeHidden();
  await page.getByRole('link', { name: 'Escrever', exact: true }).click();
  await history.click();
  await expect(versions).toHaveCount(1);
  await markdown.fill('Salvar versão sem iniciar a revisão');
  await page.getByRole('link', { name: 'Revisar', exact: true }).click();
  await page.getByRole('button', { name: 'Salvar versão e continuar' }).click();
  await expect(page).toHaveURL(/step=review/);
  await expect(saveStatus).toHaveText('Versão salva');
  await expect(page.getByRole('button', { name: 'Revisar com IA' })).toBeVisible();
  for (const phase of ['Revisão editorial', 'Checagem factual']) {
    await expect(page.getByRole('region', { name: phase, exact: true }).getByRole('status')).toHaveText('Não solicitada');
  }
  await expect(history).toBeHidden();
  await page.getByRole('link', { name: 'Escrever', exact: true }).click();
  await expect(versions).toHaveCount(2);
  await markdown.fill('Salvar antes de permanecer em Publicar');
  await page.getByRole('link', { name: 'Publicar', exact: true }).click();
  await page.getByRole('button', { name: 'Salvar versão e continuar' }).click();
  await expect(page).toHaveURL(/step=publish/);
  await expect(saveStatus).toHaveText('Versão salva');
  await expect(history).toBeHidden();
  await page.getByRole('link', { name: 'Escrever', exact: true }).click();
  await expect(versions).toHaveCount(3);

  // Autosave stays in the private draft after long idle periods; only an explicit save creates a version.
  await page.clock.fastForward(600_000);
  await markdown.fill('Terceira alteração');
  await page.clock.fastForward(3100);
  await expect(saveStatus).toHaveText(/^Rascunho salvo às \d{2}h\d{2}$/);
  await expect(versions).toHaveCount(3);
  await page.clock.fastForward(600_000);
  await expect(saveStatus).toHaveText(/^Rascunho salvo às \d{2}h\d{2}$/);
  await expect(versions).toHaveCount(3);
});

test('two tabs reconcile the current working draft and retry against a newer token', async ({ page, context }) => {
  test.skip(process.env.READLINE_EDITORIAL_ARTICLE !== '1', 'Requires the migrated loopback fixture');
  await context.route('**/*', route => ['http://localhost:3039', 'http://127.0.0.1:54389'].includes(new URL(route.request().url()).origin)
    ? route.continue() : route.abort());
  await page.goto('/login');
  await page.getByRole('button', { name: 'Entrar com Google' }).click();
  await expect(page).toHaveURL('/studio');
  await page.getByRole('link', { name: 'Novo artigo' }).click();

  const body = page.getByRole('textbox', { name: 'Markdown', exact: true });
  const status = page.locator('.studio-save-status');
  const save = page.getByRole('button', { name: 'Salvar versão', exact: true });
  await page.getByLabel('Título').fill('Conflito entre abas');
  await body.fill('Revisão-base');
  await save.click();
  await expect(status).toHaveText('Versão salva');

  const second = await context.newPage();
  await second.goto(page.url());
  const secondBody = second.getByRole('textbox', { name: 'Markdown', exact: true });
  const secondStatus = second.locator('.studio-save-status');
  await expect(secondBody).toHaveValue('Revisão-base');
  await second.clock.install();
  await page.clock.install();
  async function saveSecondDraft(value: string) {
    await secondBody.fill(value);
    await second.clock.fastForward(3200);
    await expect(secondStatus).toHaveText(/^Rascunho salvo às/);
  }

  await saveSecondDraft('Primeiro texto da outra aba');
  await body.fill('Meu texto em conflito');
  await save.click();
  const conflict = page.getByRole('region', { name: 'Resolver conflito de rascunho' });
  await expect(conflict.getByText('Primeiro texto da outra aba', { exact: true })).toBeVisible();
  await expect(conflict.getByText('Meu texto em conflito', { exact: true })).toBeVisible();
  await expect(conflict.getByRole('heading', { name: /^Rascunho salvo no servidor às/ })).toBeVisible();
  await expect(conflict.getByText('Revisão-base', { exact: true })).toHaveCount(0);

  await saveSecondDraft('Texto mais novo da outra aba');
  const keep = conflict.getByRole('button', { name: 'Salvar meu rascunho' });
  await keep.click();
  await expect(conflict.getByText('Texto mais novo da outra aba', { exact: true })).toBeVisible();
  await expect(body).toHaveValue('Meu texto em conflito');
  await keep.click();
  await expect(conflict).toHaveCount(0);
  await expect(status).toHaveText(/^Rascunho salvo às/);

  await secondBody.fill('Texto para descartar mediante confirmação');
  await second.getByRole('button', { name: 'Salvar versão', exact: true }).click();
  const secondConflict = second.getByRole('region', { name: 'Resolver conflito de rascunho' });
  await expect(secondConflict.getByText('Meu texto em conflito', { exact: true })).toBeVisible();
  const useServer = secondConflict.getByRole('button', { name: 'Usar texto do servidor' });
  second.once('dialog', dialog => dialog.dismiss());
  await useServer.click();
  await expect(secondBody).toHaveValue('Texto para descartar mediante confirmação');
  second.once('dialog', dialog => dialog.accept());
  await useServer.click();
  await expect(secondConflict).toHaveCount(0);
  await expect(secondBody).toHaveValue('Meu texto em conflito');
  await second.getByRole('button', { name: 'Salvar versão', exact: true }).click();
  await expect(secondStatus).toHaveText('Versão salva');
  await second.reload();
  await expect(secondBody).toHaveValue('Meu texto em conflito');
  await second.getByText('Histórico de versões', { exact: true }).click();
  await expect(second.locator('.studio-history > li')).toHaveCount(2);
});
