import { randomUUID } from 'node:crypto';
import { integrationClient, removeArticleFixture } from '../integration/fixtures';
import { expect, test } from '@playwright/test';

test('public navigation is Portuguese and old section URLs retain their filters', async ({ page }) => {
  expect((await page.goto('/pt/artigos/private-draft-probe'))?.status()).toBe(404);
  await page.goto('/en/blog?q=C%2B%2B&tag=SQL&page=2');
  await expect(page).toHaveURL('/pt/blog?q=C%2B%2B&tag=SQL&page=2');
  await expect(page.locator('html')).toHaveAttribute('lang', 'pt-BR');
  await expect(page.getByRole('searchbox')).toHaveValue('C++');
  await expect(page.getByRole('link', { name:'EN', exact:true })).toHaveCount(0);
  await expect(page.getByRole('link', { name:'Sobre' })).toBeVisible();
  await expect(page.locator('link[hreflang]')).toHaveCount(0);
  expect(await (await page.request.get('/en/rss.xml')).text()).not.toContain('private-draft-probe');
  expect(await (await page.request.get('/sitemap.xml')).text()).not.toContain('private-draft-probe');
});

test('archive and feeds contain both original languages but never duplicate a historical translation', async ({ page }) => {
  test.skip(!process.env.SUPABASE_SERVICE_ROLE_KEY, 'Requires the isolated local Supabase fixture');
  const admin = integrationClient('SUPABASE_SERVICE_ROLE_KEY');
  const { data: owner, error: ownerError } = await admin.from('owners').select('user_id').single();
  if (ownerError) throw ownerError;
  const articleIds: string[] = [];
  const probe = 'archive-' + randomUUID();
  const addArticle = async (source_locale: 'pt' | 'en') => {
    const id = randomUUID();
    const { error } = await admin.from('articles').insert({ id, owner_id: owner.user_id, source_locale });
    if (error) throw error;
    articleIds.push(id);
    return id;
  };
  const add = async (article_id: string, locale: 'pt' | 'en', label: string, source_revision_id: string | null = null,
    state: 'live' | 'withdrawn' | 'draft' = 'live') => {
    const id = randomUUID();
    const slug = probe + '-' + label;
    const title = slug;
    const fields = { article_id, locale, title, slug, body: 'Frozen fixture body', tags:[probe], hash:'a'.repeat(64), source_revision_id };
    const row = await admin.from('article_revisions').insert({ id, ...fields });
    if (row.error) throw row.error;
    if (state !== 'draft') {
      const result = await admin.from('publications').insert({ ...fields, revision_id:id, withdrawn_at:state === 'withdrawn' ? new Date().toISOString() : null });
      if (result.error) throw result.error;
    }
    return { id, title, url: (locale === 'pt' ? '/pt/artigos/' : '/en/articles/') + slug };
  };
  try {
    const paired = await addArticle('en'); // Mutable source was promoted; PT remains the frozen original.
    const pt = await add(paired,'pt','portugues');
    const historical = await add(paired,'en','historical',pt.id);
    const en = await add(await addArticle('en'),'en','english');
    const withdrawn = await add(await addArticle('en'),'en','withdrawn',null,'withdrawn');
    const draft = await add(await addArticle('pt'),'pt','draft',null,'draft');

    await page.goto('/pt/blog?q=' + probe + '&tag=' + probe);
    for (const [post, lang] of [[pt,'pt-BR'],[en,'en-US']] as const) {
      const link = page.getByRole('link', { name:post.title, exact:true });
      await expect(link).toHaveCount(1);
      await expect(link).toHaveAttribute('href', post.url);
      await expect(link).toHaveAttribute('lang', lang);
    }
    await expect(page.getByRole('link', { name:historical.title, exact:true })).toHaveCount(0);
    await page.getByRole('link', { name:en.title, exact:true }).click();
    await expect(page).toHaveURL(en.url);
    await expect(page.locator('article')).toHaveAttribute('lang','en-US');
    await expect(page.getByRole('navigation', { name:'Navegação principal' })).toBeVisible();

    for (const path of ['/pt/rss.xml','/sitemap.xml']) {
      const result = await page.request.get(path);
      expect(result.status()).toBe(200);
      const body = await result.text();
      expect(body).toContain(pt.url);
      expect(body).toContain(en.url);
      for (const item of [historical,withdrawn,draft]) expect(body).not.toContain(item.url);
    }
    await page.goto(historical.url);
    await expect(page.getByText('Tradução histórica.', {exact:false})).toBeVisible();
    await expect(page.getByRole('link', {name:'Ler o original'})).toHaveAttribute('href',pt.url);
    expect((await page.goto(withdrawn.url))?.status()).toBe(404);
    expect((await page.goto(draft.url))?.status()).toBe(404);
  } finally {
    for (const id of articleIds) await removeArticleFixture(admin,id);
  }
});
