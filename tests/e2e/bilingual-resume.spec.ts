import { expect, test } from '@playwright/test';
import { integrationClient, requireIdleIntegrationQueue } from '../integration/fixtures';
import { signInStudio } from './studio-session';

test('English résumé prepares once, accepts a reviewed Portuguese correction, and retains the live pair on budget failure', async ({ page, context, baseURL }) => {
  test.skip(!process.env.TEST_OWNER_EMAIL || !process.env.SUPABASE_SERVICE_ROLE_KEY,
    'Requires disposable loopback Supabase and owner; worker scheduler must be disabled');
  const admin = integrationClient('SUPABASE_SERVICE_ROLE_KEY');
  await requireIdleIntegrationQueue(admin);
  await signInStudio(context, baseURL!, 'owner');
  const snapshot = async () => {
    const { data, error } = await admin.from('resume_release').select('*');
    if (error) throw error;
    return data;
  };
  const requests = async () => {
    const { data, error } = await admin.from('content_translation_requests').select('id,source_locale').eq('subject', 'resume').is('invalidated_at', null);
    if (error) throw error;
    return data;
  };
  const select = (view: 'Editar original' | 'Tradução e revisão') =>
    page.getByRole('tab', { name: view, exact: true }).click();
  const more = async () => {
    const details = page.locator('details').filter({ hasText: 'Idioma original e mais opções' });
    if (await details.getAttribute('open') === null) await details.locator('summary').click();
  };
  const discard = async () => {
    await select('Editar original');
    await more();
    await page.getByRole('button', { name: 'Descartar rascunho' }).click();
    await page.getByRole('button', { name: 'Confirmar descarte' }).click();
    await expect(page.getByText('Rascunho descartado.', { exact: true })).toBeVisible();
  };
  await page.goto('/studio/resume');
  const previous = await snapshot();
  expect(previous.every((release) => release.withdrawn_at !== null)).toBe(true);
  const source = page.getByRole('group', { name: 'Original · Inglês' }).getByRole('textbox', { name: 'Resumo profissional' });
  const publish = page.getByRole('button', { name: 'Publicar nos dois idiomas' });
  const prepare = page.getByRole('button', { name: 'Preparar publicação', exact: true });
  const original = page.getByLabel('Idioma original');
  await discard();
  if (await original.inputValue() !== 'en') await original.selectOption('en');
  await expect(source).toBeEmpty();
  try {
    await source.fill('Synthetic systems engineer.');
    await select('Tradução e revisão');
    await expect(publish).toBeHidden();
    await select('Editar original');
    await expect(source).toHaveValue('Synthetic systems engineer.');
    await expect(page.locator('.studio-edit-actions .studio-button--primary:visible')).toHaveCount(1);
    for (const heading of ['Resumo', 'Experiência', 'Formação', 'Competências']) {
      await expect(page.getByRole('heading', { name: heading, exact: true })).toBeVisible();
    }
    await page.getByRole('button', { name: 'Salvar rascunho' }).click();
    await expect(page.getByText('Rascunho salvo.', { exact: true })).toBeVisible();
    expect(await requests()).toEqual([]);
    await expect(publish).toBeHidden();
    await prepare.click();
    await expect(page.getByText('Tradução em fila.', { exact: true })).toBeVisible();
    await page.reload();
    await expect(page.getByText('Tradução em fila.', { exact: true })).toBeVisible();
    const jobs = await requests();
    expect(jobs).toHaveLength(1);
    expect(jobs[0].source_locale).toBe('en');
    // Simulate the provider result at the worker completion boundary.
    const { data: leased, error: claimError } = await admin.rpc('claim_job');
    if (claimError) throw claimError;
    expect(leased.content_request_id).toBe(jobs[0].id);
    const { error: finishError } = await admin.rpc('finish_content_translation_job', {
      p_job_id: leased.id, p_lease_token: leased.lease_token,
      p_result: { summary: 'Engenharia de sistemas.', experience: [], education: [], skills: [] },
    });
    if (finishError) throw finishError;
    expect(await snapshot()).toEqual(previous);
    await expect(page.getByText('Há uma tradução preparada para conferir.')).toBeVisible({ timeout: 15000 });
    await page.reload();
    await select('Tradução e revisão');
    await expect(page.getByRole('tabpanel', { name: 'Português' })).toContainText('Ainda não há conteúdo neste rascunho.');
    await expect(page.getByRole('button', { name: 'Confirmar revisão da tradução' })).toBeHidden();
    await page.getByText('Prévia da tradução preparada', { exact: true }).click();
    await expect(page.getByText('Engenharia de sistemas.', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Usar tradução preparada' }).click();
    await expect(page.getByRole('tabpanel', { name: 'Português' })).toContainText('Engenharia de sistemas.');
    await page.getByRole('tab', { name: 'Inglês' }).click();
    await expect(page.getByRole('tabpanel', { name: 'Inglês' })).toContainText('Synthetic systems engineer.');
    await page.getByRole('button', { name: 'Editar tradução manualmente' }).click();
    const target = page.getByRole('group', { name: 'Tradução · Português' }).getByRole('textbox', { name: 'Resumo profissional' });
    await target.fill('Engenharia de sistemas revisada.');
    await page.getByRole('button', { name: 'Salvar tradução' }).click();
    await expect(publish).toBeHidden();
    await page.getByRole('button', { name: 'Confirmar revisão da tradução' }).click();
    await publish.click();
    await expect(page.getByText('Currículo publicado nos dois idiomas.', { exact: true })).toBeVisible();
    const live = await snapshot();
    expect(live[0].content).toMatchObject({
      en: { summary: 'Synthetic systems engineer.' }, pt: { summary: 'Engenharia de sistemas revisada.' },
    });

    await select('Editar original');
    await source.fill('Unpublished edits.');
    await page.getByRole('button', { name: 'Salvar rascunho' }).click();
    await expect(page.getByText('Rascunho salvo.', { exact: true })).toBeVisible();
    expect(await requests()).toEqual([]);
    await prepare.click();
    await page.getByRole('button', { name: 'Confirmar substituição' }).click();
    await expect(page.getByText('Tradução em fila.', { exact: true })).toBeVisible();
    const { data: retry, error: retryError } = await admin.rpc('claim_job');
    if (retryError) throw retryError;
    const { error: failureError } = await admin.rpc('finish_job_step', {
      p_job_id: retry.id, p_lease_token: retry.lease_token, p_status: 'failed', p_checkpoint: {},
      p_error_code: 'BUDGET_EXCEEDED', p_retry: false, p_findings: [],
    });
    if (failureError) throw failureError;
    await expect(page.getByText('Limite de gastos da IA atingido.')).toBeVisible({ timeout: 15000 });
    expect(await snapshot()).toEqual(live);
    await expect(publish).toBeHidden();
    const history = page.getByRole('region', { name: 'Versões anteriores da tradução' });
    await history.getByText('Versões anteriores da tradução', { exact: true }).click();
    const archived = history.locator('details.studio-inset').filter({ hasText: 'Engenharia de sistemas.' }).first();
    await archived.locator('summary').click();
    await archived.getByRole('button', { name: 'Usar como rascunho manual' }).click();
    await expect(target).toHaveValue('Engenharia de sistemas.');
    await expect(publish).toBeHidden();
    expect(await snapshot()).toEqual(live);
    await page.getByRole('button', { name: 'Salvar tradução' }).click();
    await expect(page.getByText('Tradução salva.', { exact: true })).toBeVisible();
    await expect(publish).toBeHidden();
  } finally {
    await page.goto('/studio/resume');
    await more();
    const withdraw = page.getByRole('button', { name: 'Retirar publicação' });
    if (await withdraw.isVisible()) {
      await withdraw.click();
      await page.getByRole('button', { name: 'Confirmar retirada' }).click();
      await expect(page.getByText('Currículo retirado nos dois idiomas.', { exact: true })).toBeVisible();
    }
    await discard();
    if (await original.inputValue() !== 'pt') await original.selectOption('pt');
  }
});
