import { expect, test } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { integrationClient, removeArticleFixture } from '../integration/fixtures';
import { signInStudio } from './studio-session';

for (const locale of ['pt', 'en'] as const) {
  test(`${locale.toUpperCase()} original publishes by itself and never exposes a later draft`, async ({ page, context, baseURL }) => {
    test.skip(!process.env.TEST_OWNER_EMAIL || !process.env.SUPABASE_SERVICE_ROLE_KEY,
      'Requires disposable loopback Supabase and owner');
    const admin = integrationClient('SUPABASE_SERVICE_ROLE_KEY');
    await signInStudio(context, baseURL!, 'owner');
    const slug = 'original-only-' + randomUUID();
    const liveBody = 'First frozen public snapshot.';
    const draftBody = 'Later private replacement.';
    const publicPath = locale === 'pt' ? '/pt/artigos/' : '/en/articles/';
    const alternatePath = locale === 'en' ? '/pt/artigos/' : '/en/articles/';
    let articleId: string | undefined;
    try {
      await page.goto('/studio/articles/new');
      const language = page.getByLabel('Idioma original', { exact: true });
      await expect(language).toHaveValue('pt');
      if (locale === 'en') await language.selectOption('en');
      await page.getByRole('textbox', { name: 'Título', exact: true }).fill('Synthetic original');
      await page.getByRole('textbox', { name: 'Slug', exact: true }).fill(slug);
      const markdown = page.getByRole('textbox', { name: 'Markdown', exact: true });
      await markdown.fill(liveBody);
      await page.getByRole('button', { name: 'Salvar', exact: true }).click();
      await expect(page).toHaveURL(/\/studio\/articles\/[0-9a-f-]{36}$/);
      articleId = page.url().split('/').pop()!;
      await expect(language).toHaveCount(0);
      await expect(page.getByText(`Idioma original: ${locale === 'pt' ? 'Português' : 'Inglês'}`)).toBeVisible();
      await expect(markdown).toHaveCount(1);
      await expect(page.getByRole('button', { name: /Preparar publicação|Confirmar revisão das duas versões|Usar este idioma como original/ })).toHaveCount(0);
      expect((await page.request.get(publicPath + slug)).status()).toBe(404);
      const translation = page.getByRole('button', { name: /Gerar versão em|Atualizar versão em|Cancelar tradução|Retirar versão em/ });
      await expect(translation).toHaveCount(0);
      const publish = page.getByRole('button', { name: 'Publicar original', exact: true });
      await expect(publish).toBeEnabled();
      await publish.click();
      await expect(page.getByRole('status').filter({ hasText: 'Publicado no blog.' })).toBeVisible();
      await expect(page.getByRole('link', { name: 'Ver artigo' })).toHaveAttribute('href', publicPath + slug);
      const { data: live, error } = await admin.from('publications').select('locale,revision_id,body').eq('article_id', articleId);
      if (error) throw error;
      expect(live).toEqual([{ locale, revision_id: expect.any(String), body: liveBody }]);
      await expect(page.getByRole('link', { name: 'Preparar LinkedIn e Substack' })).toHaveAttribute('href', `/studio/distribution/${live![0].revision_id}`);
      expect((await page.request.get(alternatePath + slug)).status()).toBe(404);
      await expect(translation).toHaveCount(0);
      await expect(page.getByRole('heading', { name: /Versão em (inglês|português)/ })).toHaveCount(0);
      await expect(page.getByRole('heading', { name: 'Revisão fundamentada' })).toBeVisible();
      await page.reload();
      await expect(translation).toHaveCount(0);
      await expect(markdown).toHaveValue(liveBody);

      await markdown.fill(draftBody);
      await expect(page.getByText('Salvo', { exact: true })).toBeVisible();
      await expect(publish).toBeEnabled();
      const response = await page.request.get(publicPath + slug);
      expect(response.ok()).toBe(true);
      const html = await response.text();
      expect(html).toContain(liveBody);
      expect(html).not.toContain(draftBody);

      const { data: revisions, error: revisionError } = await admin.from('article_revisions').select('id,locale').eq('article_id', articleId);
      if (revisionError) throw revisionError;
      expect(revisions?.map((revision) => revision.locale)).toEqual([locale, locale]);
      const { data: jobs, error: jobError } = await admin.from('jobs').select('id').in('revision_id', revisions!.map(({ id }) => id));
      if (jobError) throw jobError;
      expect(jobs).toEqual([]);

      page.once('dialog', async (dialog) => {
        expect(dialog.message()).toContain('original e todas as versões');
        await dialog.accept();
      });
      await page.getByRole('button', { name: 'Retirar do blog' }).click();
      await expect(page.getByRole('status').filter({ hasText: 'Retirado do blog.' })).toBeVisible();
      expect((await page.request.get(publicPath + slug)).status()).toBe(404);
    } finally {
      const id = articleId ?? page.url().match(/\/studio\/articles\/([0-9a-f-]{36})$/)?.[1];
      if (id) await removeArticleFixture(admin, id);
    }
  });
}
