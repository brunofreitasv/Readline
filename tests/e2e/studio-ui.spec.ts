import { expect, test } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { integrationClient, removeArticleFixture, requireIdleIntegrationQueue } from '../integration/fixtures';
import { signInStudio } from './studio-session';

test('Login restores the saved public theme across a full page load', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/en');
  await page.getByRole('button', { name: 'Use dark theme' }).click();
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
  await expect(page.getByRole('alert')).toBeVisible();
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
      header.getByRole('link', { name: 'Ver publicação' }), ...await header.getByRole('navigation').getByRole('link').all(), theme]) {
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
});
