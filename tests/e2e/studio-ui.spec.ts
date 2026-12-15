import { expect, test } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { integrationClient, removeArticleFixture, requireIdleIntegrationQueue } from '../integration/fixtures';
import { signInStudio } from './studio-session';

test('Login restores the saved public theme across a full page load', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/en');
  await expect(page).toHaveURL('/pt');
  await page.getByRole('button', { name: 'Ativar tema escuro' }).click();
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

test('anonymous visitors cannot open Studio metrics directly', async ({ page }) => {
  await page.goto('/studio/metrics');
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole('heading', { name: 'Acesso privado' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Métricas do estúdio' })).toHaveCount(0);
});

test('signed-in non-owners cannot open Studio settings directly', async ({ page, context, baseURL }) => {
  test.skip(!process.env.TEST_OTHER_EMAIL, 'Requires a disposable local non-owner account');
  await signInStudio(context, baseURL!, 'other');

  await page.goto('/studio/settings');
  await expect(page).toHaveURL(/\/login\?error=unauthorized$/);
  await expect(page.getByRole('main').getByRole('alert')).toHaveText('A conta não está autorizada.');
  await expect(page.getByRole('heading', { name: 'Configurações' })).toHaveCount(0);
});

test.describe('owner Studio shell', () => {
  test.beforeEach(async ({ page, context, baseURL }) => {
    test.skip(!process.env.TEST_OWNER_EMAIL, 'Requires a disposable local owner account');
    await page.setViewportSize({ width: 390, height: 844 });
    await signInStudio(context, baseURL!, 'owner');
  });

  test('shared navigation reaches every destination and marks the current page', async ({ page }) => {
    await page.goto('/studio');
    const nav = page.getByRole('navigation', { name: 'Navegação do estúdio' });
    await expect(nav.getByRole('link')).toHaveText(['Artigos', 'Currículo', 'Métricas', 'Configurações']);

    for (const [label, url, heading] of [
      ['Artigos', '/studio', 'Artigos'],
      ['Currículo', '/studio/resume', 'Currículo'],
      ['Métricas', '/studio/metrics', 'Métricas do estúdio'],
      ['Configurações', '/studio/settings', 'Configurações'],
    ]) {
      const link = nav.getByRole('link', { name: label, exact: true });
      if (url !== '/studio') await link.click();
      await expect(page).toHaveURL(url);
      await expect(link).toHaveAttribute('aria-current', 'page');
      await expect(nav.locator('[aria-current]')).toHaveCount(1);
      await expect(page.getByRole('main')).toHaveCount(1);
      await expect(page.getByRole('main')).toHaveAttribute('id', 'studio-content');
      await expect(page.getByRole('main').getByRole('heading', { level: 1, name: heading })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    }
  });

  test('the saved public theme follows full loads into Studio and the header follows tab order', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'light' });
    await page.goto('/pt');
    await page.getByRole('button', { name: 'Ativar tema escuro' }).click();
    await page.goto('/login');
    await expect(page.locator('html')).toHaveAttribute('data-editorial-theme', 'dark');

    await page.goto('/studio');
    await expect(page.locator('.studio-surface')).toHaveCSS('background-color', 'rgb(23, 23, 25)');
    const header = page.getByRole('banner');
    const theme = header.getByRole('button', { name: 'Ativar tema claro' });
    const skip = page.getByRole('link', { name: 'Pular para o conteúdo' });
    await expect(theme).toBeEnabled();
    await expect(header.getByRole('link', { name: 'Ver publicação' })).toHaveAttribute('href', '/pt');
    for (const link of [skip, header.getByRole('link', { name: 'readline', exact: true }),
      header.getByRole('link', { name: 'Ver publicação' }), ...await header.getByRole('navigation').getByRole('link').all(),
      theme, header.getByRole('button', { name: 'Sair', exact: true })]) {
      await page.keyboard.press('Tab');
      await expect(link).toBeFocused();
    }

    await page.reload();
    await page.keyboard.press('Tab');
    await expect(skip).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('main')).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.getByRole('link', { name: 'Novo artigo' })).toBeFocused();
  });

  test('Studio Settings groups profile fields and uses the active theme', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.goto('/studio/settings');
    const main = page.getByRole('main');
    const profile = main.getByRole('region', { name: 'Perfil público' });
    const name = profile.getByRole('textbox', { name: 'Nome' });
    await expect(name).toHaveCSS('background-color', 'rgb(32, 32, 35)');
    await expect(name).toHaveCSS('color', 'rgb(244, 244, 245)');
    await expect(profile.getByRole('group', { name: 'Links' }).getByRole('textbox', { name: 'Perfil do GitHub' })).toBeVisible();
    await expect(profile.getByRole('textbox', { name: 'Sobre' })).toHaveCount(1);
    await expect(profile.getByRole('button', { name: 'Salvar e publicar' })).toHaveClass(/studio-button--primary/);
    await expect(profile.getByRole('tab')).toHaveCount(0);
    await expect(profile.getByRole('combobox')).toHaveCount(0);
    const bio = profile.getByRole('textbox', { name: 'Sobre' });
    await bio.fill('Rascunho local não publicado');
    await expect(profile.getByText('Há alterações ainda não salvas.')).toBeVisible();
    await page.getByRole('tab', { name: 'Identidade do site', exact: true }).click();
    const identity = main.getByRole('region', { name: 'Identidade do site' });
    await expect(identity.getByRole('combobox')).toHaveCount(0);
    await page.getByRole('tab', { name: 'Perfil público', exact: true }).click();
    await expect(bio).toHaveValue('Rascunho local não publicado');
    await page.getByRole('button', { name: 'Ativar tema claro' }).click();
    await expect(name).toHaveCSS('background-color', 'rgb(255, 255, 255)');
    await expect(name).toHaveCSS('color', 'rgb(24, 24, 27)');
  });

  test('Studio Metrics keeps empty and populated activity in the dark palette and scrolls wide tables', async ({ page }) => {
    test.skip(!process.env.SUPABASE_SERVICE_ROLE_KEY, 'Requires the disposable local Supabase fixture');
    const admin = integrationClient('SUPABASE_SERVICE_ROLE_KEY');
    await requireIdleIntegrationQueue(admin);
    const { data: owner, error: ownerError } = await admin.from('owners').select('user_id').single();
    if (ownerError) throw ownerError;
    const articleId = randomUUID();
    const revisionId = randomUUID();
    const errorCode = `STUDIO_METRICS_${randomUUID()}`;
    const activity = page.getByRole('region', { name: 'Atividade do sistema' });
    const empty = activity.getByText('As tarefas aparecem aqui conforme você usa o estúdio.');
    await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
    await page.goto('/studio/metrics');
    await expect(empty).toBeVisible();
    await expect(activity.getByRole('table')).toHaveCount(0);

    const article = await admin.from('articles').insert({ id: articleId, owner_id: owner.user_id });
    if (article.error) throw article.error;
    try {
      const revision = await admin.from('article_revisions').insert({
        id: revisionId, article_id: articleId, locale: 'pt', title: 'Métricas de teste', slug: `metrics-${articleId}`,
        body: 'Rascunho para verificar as métricas.', hash: 'e'.repeat(64),
      });
      if (revision.error) throw revision.error;
      const job = await admin.from('jobs').insert({
        owner_id: owner.user_id, revision_id: revisionId, kind: 'adaptation_linkedin', status: 'failed', error_code: errorCode,
      });
      if (job.error) throw job.error;

      await page.reload();
      const table = activity.getByRole('table');
      const row = table.getByRole('row').filter({ hasText: errorCode });
      await expect(row.getByRole('rowheader')).toHaveText('Adaptação para LinkedIn');
      await expect(row.getByRole('cell').first()).toContainText('Falhou');
      await expect(row.locator('time')).toHaveAttribute('datetime', /^\d{4}-\d{2}-\d{2}T/);
      await expect(empty).toHaveCount(0);
      const scroll = table.locator('..');
      expect(await scroll.evaluate((node) => node.scrollWidth)).toBeGreaterThan(await scroll.evaluate((node) => node.clientWidth));
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
      await expect(scroll).toHaveCSS('overflow-x', 'auto');
      const cost = page.getByRole('region', { name: 'Consumo de IA' });
      await expect(cost.getByText('Apurado', { exact: true }).locator('..')).toHaveCSS('background-color', 'rgb(23, 23, 25)');
      await expect(activity).toHaveCSS('background-color', 'rgb(32, 32, 35)');
      await expect(scroll).toHaveAccessibleName('Tarefas recentes');
      await scroll.focus();
      await page.keyboard.press('End');
      await page.keyboard.press('ArrowRight');
      await expect.poll(() => scroll.evaluate((node) => node.scrollLeft)).toBeGreaterThan(0);
    } finally {
      await removeArticleFixture(admin, articleId);
    }
    await page.reload();
    await expect(empty).toBeVisible();
  });

  test('Studio currículo keeps one editor across screen sizes and confirms discard and withdrawal', async ({ page, browser }) => {
    test.skip(!process.env.SUPABASE_SERVICE_ROLE_KEY, 'Requires the disposable local Supabase fixture');
    integrationClient('SUPABASE_SERVICE_ROLE_KEY'); // Reject a non-loopback environment before editing.
    await page.goto('/studio/resume');
    const summary = page.getByRole('textbox', { name: 'Resumo profissional' });
    const content = 'A résumé to check publication in English.';
    const publish = page.getByRole('button', { name: 'Publicar currículo' });
    const save = page.getByRole('button', { name: 'Salvar rascunho' });
    const discard = page.getByRole('button', { name: 'Descartar rascunho' });
    const withdraw = page.getByRole('button', { name: 'Retirar publicação' });
    const confirmDiscard = page.getByRole('button', { name: 'Confirmar descarte' });
    const confirmWithdraw = page.getByRole('button', { name: 'Confirmar retirada' });
    const more = async () => {
      const options = page.locator('details').filter({ has: page.getByText('Mais opções', { exact: true }) });
      if (await options.getAttribute('open') === null) await options.locator('summary').click();
    };
    await expect(withdraw).toHaveCount(0);
    await expect(summary).toBeEmpty();
    await expect(publish).toBeHidden();
    await expect(page.getByText('Preencha os campos obrigatórios do currículo para publicar.')).toBeVisible();
    for (const [width, height] of [[390, 844], [768, 1024], [1440, 900]]) {
      await page.setViewportSize({ width, height });
      for (const scheme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme: scheme });
        await expect(page.getByRole('heading', { name: 'Experiência', exact: true })).toBeVisible();
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      }
    }
    await expect(page.getByRole('group', { name: 'Original · Inglês' })).toHaveCount(1);
    await expect(page.getByRole('tab')).toHaveCount(0);
    await expect(page.getByRole('combobox')).toHaveCount(0);

    const publicPage = await browser.newPage();
    try {
      await summary.fill(content);
      await save.click();
      await expect(page.getByRole('status').filter({ hasText: 'Rascunho salvo.' })).toBeVisible();
      await publish.click();
      await expect(page.getByRole('status').filter({ hasText: 'Currículo publicado.' })).toBeFocused();
      const expectRelease = async () => {
        await publicPage.goto(new URL('/en/resume', page.url()).href);
        await expect(publicPage.getByText(content)).toBeVisible();
        await expect(publicPage.getByText('Uma mudança privada.', { exact: true })).toHaveCount(0);
      };
      await expectRelease();
      await summary.fill('Uma mudança privada.');
      await expect(summary).toBeFocused();
      await expect(publish).toBeHidden();
      await save.click();
      await expect(page.getByRole('status').filter({ hasText: 'Rascunho salvo.' })).toBeVisible();
      await expectRelease();

      await more();
      await discard.click();
      await expect(page.getByText('Descartar o rascunho atual? A versão publicada não muda.')).toBeVisible();
      const cancel = page.getByRole('button', { name: 'Cancelar', exact: true });
      await expect(cancel).toBeFocused();
      await cancel.press('Enter');
      await expect(discard).toBeFocused();
      await discard.press('Enter');
      await confirmDiscard.click();
      await expect(page.getByRole('status').filter({ hasText: 'Rascunho descartado.' })).toBeFocused();
      await expect(summary).toBeEmpty();
      await expectRelease();

      await withdraw.click();
      await expect(page.getByText('Retirar o currículo do site? Seu rascunho não muda.')).toBeVisible();
      await confirmWithdraw.click();
      await expect(page.getByRole('status').filter({ hasText: 'Currículo retirado.' })).toBeFocused();
      await publicPage.goto(new URL('/pt/resume', page.url()).href);
      await expect(publicPage.getByText('O currículo ainda não está disponível.')).toBeVisible();
      await publicPage.goto(new URL('/en/resume', page.url()).href);
      await expect(publicPage).toHaveURL(/\/pt\/resume$/);
      await expect(publicPage.getByText('O currículo ainda não está disponível.')).toBeVisible();
    } finally {
      await page.goto('/studio/resume');
      await more();
      if (await withdraw.count()) {
        await withdraw.click();
        await confirmWithdraw.click();
        await expect(page.getByRole('status').filter({ hasText: 'Currículo retirado.' })).toBeVisible();
      }
      if (await discard.isEnabled()) {
        await discard.click();
        await confirmDiscard.click();
        await expect(page.getByRole('status').filter({ hasText: 'Rascunho descartado.' })).toBeVisible();
      }
      await publicPage.close();
    }
  });

  test('a long article title wraps and its article and distribution routes select Artigos', async ({ page }) => {
    test.skip(!process.env.SUPABASE_SERVICE_ROLE_KEY, 'Requires the disposable local Supabase fixture');
    const admin = integrationClient('SUPABASE_SERVICE_ROLE_KEY');
    await requireIdleIntegrationQueue(admin);
    const { data: owner, error: ownerError } = await admin.from('owners').select('user_id').single();
    if (ownerError) throw ownerError;
    const articleId = randomUUID();
    const revisionId = randomUUID();
    const title = `Título ${'Extraordinariamente'.repeat(7)} ${articleId.slice(0, 8)}`;
    const article = await admin.from('articles').insert({ id: articleId, owner_id: owner.user_id });
    if (article.error) throw article.error;

    try {
      const revision = await admin.from('article_revisions').insert({
        id: revisionId, article_id: articleId, locale: 'pt', title, slug: `title-${articleId}`,
        body: 'Rascunho para o teste do estúdio.', hash: '0'.repeat(64),
      });
      if (revision.error) throw revision.error;
      const head = await admin.from('article_heads').insert({ article_id: articleId, locale: 'pt', revision_id: revisionId });
      if (head.error) throw head.error;

      await page.goto('/studio');
      const titleLink = page.getByRole('link', { name: title, exact: true });
      expect(await titleLink.evaluate((link) => {
        const text = document.createRange();
        text.selectNodeContents(link);
        return new Set(Array.from(text.getClientRects(), (rect) => rect.top)).size;
      })).toBeGreaterThan(1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
      await titleLink.click();
      await page.waitForURL(`/studio/articles/${articleId}`);
      await expect(page.getByRole('main')).toHaveAttribute('id', 'studio-content');
      const articles = page.getByRole('navigation', { name: 'Navegação do estúdio' }).getByRole('link', { name: 'Artigos' });
      await expect(articles).toHaveAttribute('aria-current', 'location');

      await page.goto(`/studio/distribution/${revisionId}`);
      await expect(page.getByRole('main')).toHaveCount(1);
      await expect(page.getByRole('main')).toHaveAttribute('id', 'studio-content');
      await expect(page.getByText('Publique esta revisão no blog para preparar os canais externos.')).toBeVisible();
      await expect(articles).toHaveAttribute('aria-current', 'location');
    } finally {
      await removeArticleFixture(admin, articleId);
    }
  });

  test('article editor enables Save for dirty content and keeps feedback next to the action', async ({ page }) => {
    test.skip(!process.env.SUPABASE_SERVICE_ROLE_KEY, 'Requires the disposable local Supabase fixture');
    const admin = integrationClient('SUPABASE_SERVICE_ROLE_KEY');
    const title = `Rascunho de teste ${randomUUID()}`;
    await page.goto('/studio/articles/new');
    const main = page.getByRole('main');
    const save = main.getByRole('button', { name: 'Salvar', exact: true });
    const status = main.getByRole('status').filter({ hasText: /^(Salvo|Alterações pendentes|Salvando…)$/ });
    await expect(save).toBeDisabled();
    await expect(status).toHaveText('Salvo');
    await main.getByRole('textbox', { name: 'Título' }).fill(title);
    await expect(save).toBeEnabled();
    await expect(save).toHaveClass(/studio-button--primary/);
    await expect(status).toHaveText('Alterações pendentes');

    try {
      await main.getByRole('textbox', { name: 'Markdown' }).fill('Um rascunho para verificar **Markdown**.');
      await save.click();
      await expect(status).toHaveText('Salvo');
      await expect(save).toBeDisabled();
      await expect(page).toHaveURL(/\/studio\/articles\/[0-9a-f-]{36}$/);
      await expect(main.getByRole('region', { name: 'Prévia', exact: true })).toContainText('Um rascunho para verificar Markdown.');
      await expect(save).not.toHaveClass(/studio-button--primary/);
      await expect(main.getByRole('button', { name: 'Remover artigo' })).toHaveClass(/studio-button--danger/);
      await expect(main.locator('.studio-actions').filter({ has: page.getByRole('button', { name: 'Salvar', exact: true }) })).toHaveCSS('flex-wrap', 'wrap');
      await expect(main.getByRole('textbox', { name: 'Markdown' })).toHaveCSS('font-family', /JetBrains Mono/);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    } finally {
      const articleId = page.url().match(/\/studio\/articles\/([0-9a-f-]{36})$/)?.[1];
      if (articleId) await removeArticleFixture(admin, articleId);
    }
  });

  test('article workflows preserve read-only legacy translation, original approval and disconnected distribution', async ({ page }) => {
    test.skip(!process.env.SUPABASE_SERVICE_ROLE_KEY, 'Requires the disposable local Supabase fixture');
    const admin = integrationClient('SUPABASE_SERVICE_ROLE_KEY');
    await requireIdleIntegrationQueue(admin);
    const { data: owner, error: ownerError } = await admin.from('owners').select('user_id').single();
    if (ownerError) throw ownerError;
    const articleId = randomUUID();
    const revisionId = randomUUID();
    const olderRevisionId = randomUUID();
    const translationId = randomUUID();
    const slug = `studio-workflows-${articleId}`;
    const title = `Artigo ${'extraordinariamente'.repeat(8)}`;
    const common = { article_id: articleId, tags: [], hash: 'a'.repeat(64) };
    const pt = { ...common, id: revisionId, locale: 'pt', title, slug, body: 'Uma afirmação para revisar.' };
    const article = await admin.from('articles').insert({ id: articleId, owner_id: owner.user_id });
    if (article.error) throw article.error;

    try {
      const originals = await admin.from('article_revisions').insert([pt, { ...pt, id: olderRevisionId }]);
      if (originals.error) throw originals.error;
      const translation = await admin.from('article_revisions').insert({ ...common,
        id: translationId, locale: 'en', title: 'Previous translation', slug: `en-${slug}`,
        body: 'A previous English draft.', source_pt_revision_id: olderRevisionId, source_revision_id: olderRevisionId,
      });
      if (translation.error) throw translation.error;
      const heads = await admin.from('article_heads').insert([
        { article_id: articleId, revision_id: revisionId, locale: 'pt' },
        { article_id: articleId, revision_id: translationId, locale: 'en' },
      ]);
      if (heads.error) throw heads.error;
      const finding = await admin.from('review_findings').insert({ revision_id: revisionId, status: 'inconclusive',
        category: 'fact', quote: pt.body, explanation: 'Um apontamento para o teste.',
        evidence: [{ title: 'Fonte de teste', url: 'https://example.com/source', consultedAt: '2026-01-01T00:00:00Z', relation: 'qualifies' }],
      });
      if (finding.error) throw finding.error;

      await page.goto(`/studio/distribution/${revisionId}`);
      await expect(page.getByText('Publique esta revisão no blog para preparar os canais externos.')).toBeVisible();
      await expect(page.getByRole('link', { name: 'Voltar ao estúdio' })).toHaveAttribute('href', '/studio');

      await page.goto(`/studio/articles/${articleId}`);
      const review = page.getByRole('region', { name: 'Revisão fundamentada' });
      await expect(review.getByText('Afirmação factual · Inconclusivo')).toBeVisible();
      await expect(review.getByRole('link', { name: 'Fonte de teste' })).toHaveAttribute('href', 'https://example.com/source');
      await expect(review.getByRole('button', { name: 'Recusar apontamento' })).toBeEnabled();
      await review.getByRole('button', { name: 'Recusar apontamento' }).click();
      await expect(review.getByRole('status').filter({ hasText: 'Apontamento recusado' })).toBeVisible();
      await page.getByText('Histórico de revisões', { exact: true }).click();
      const archived = page.getByRole('listitem').filter({ hasText: 'Previous translation' });
      await archived.getByText('Ver revisão', { exact: true }).click();
      const archivedMarkdown = archived.getByRole('textbox', { name: 'Markdown desta revisão' });
      await expect(archivedMarkdown).toHaveValue('A previous English draft.');
      await expect(archivedMarkdown).not.toBeEditable();
      await expect(archived.getByRole('button', { name: 'Copiar Markdown' })).toBeVisible();
      await expect(archived.getByRole('button', { name: 'Restaurar' })).toHaveCount(0);

      const publish = page.getByRole('button', { name: 'Publicar original', exact: true });
      await expect(publish).toBeDisabled();
      const acknowledgment = page.getByRole('checkbox', { name: /Reconheço o apontamento/ });
      await expect(acknowledgment).toBeVisible();
      await acknowledgment.check();
      await expect(publish).toBeEnabled();
      await publish.click();
      await expect(page.getByRole('status').filter({ hasText: 'Publicado no blog.' })).toBeVisible();
      const versions = [
        { id: randomUUID(), channel: 'linkedin', body: 'Resumo de teste para o LinkedIn.' },
        { id: randomUUID(), channel: 'substack', body: 'Rascunho de teste para o Substack.' },
      ];
      const drafts = await admin.from('channel_versions').insert(versions.map((version) => ({ ...version,
        revision_id: revisionId, locale: 'pt', hash: 'c'.repeat(64), blog_url: `https://example.com/pt/artigos/${slug}`,
      })));
      if (drafts.error) throw drafts.error;
      const draftHeads = await admin.from('channel_version_heads').insert(versions.map(({ id, channel }) => ({
        revision_id: revisionId, version_id: id, channel,
      })));
      if (draftHeads.error) throw draftHeads.error;
      const adaptationJobs = await admin.from('jobs').insert(versions.map(({ channel }) => ({
        owner_id: owner.user_id, revision_id: revisionId, kind: `adaptation_${channel}`, status: 'succeeded',
      })));
      if (adaptationJobs.error) throw adaptationJobs.error;

      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

      await page.getByRole('link', { name: 'Preparar LinkedIn e Substack' }).click();
      await expect(page).toHaveURL(`/studio/distribution/${revisionId}`);
      await expect(page.getByRole('link', { name: 'Voltar ao editor' })).toHaveAttribute('href', `/studio/articles/${articleId}`);
      const linkedIn = page.getByRole('region', { name: 'Publicação no LinkedIn' });
      const connectionLink = linkedIn.getByRole('link', { name: 'Conecte seu perfil no estúdio' });
      if (process.env.TEST_LINKEDIN_CONFIGURED === '1') {
        await expect(connectionLink).toHaveAttribute('href', '/studio');
      } else {
        await expect(linkedIn.getByRole('status')).toContainText('A publicação automática está indisponível.');
        await expect(connectionLink).toHaveCount(0);
      }
      const channels = page.getByRole('region', { name: 'Canais externos' });
      await expect(channels.getByRole('definition')).toHaveText(['Concluída', 'Concluída']);
      await expect(linkedIn.getByRole('button', { name: 'Aprovar e publicar no LinkedIn' })).toHaveCount(0);
      await expect(page.getByRole('textbox', { name: 'Editar rascunho' })).toHaveCount(2);
      await expect(page.getByRole('link', { name: 'Baixar Markdown' }).first()).toHaveAttribute('href', /\?format=md$/);
      await expect(page.getByRole('link', { name: 'Baixar HTML' }).first()).toHaveAttribute('href', /\?format=html$/);
      await page.getByRole('textbox', { name: 'URL publicada' }).fill('https://example.com/publicacao-manual');
      await page.getByRole('button', { name: 'Registrar publicação manual' }).click();
      await expect(page.getByRole('status').filter({ hasText: 'Publicação manual registrada' })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Gerar rascunho para LinkedIn' })).toHaveClass(/studio-button--primary/);
      await expect(page.getByRole('link', { name: 'Baixar Markdown' }).first()).toHaveClass(/studio-button/);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    } finally {
      await removeArticleFixture(admin, articleId);
    }
  });
});
