import { expect, test } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { integrationClient, removeArticleFixture, requireIdleIntegrationQueue } from '../integration/fixtures';
import { signInStudio } from './studio-session';

test('English original prepares once, publishes each locale explicitly, retains live snapshots, and recovers the stale manual draft', async ({ page, context, baseURL }) => {
  test.skip(!process.env.TEST_OWNER_EMAIL || !process.env.SUPABASE_SERVICE_ROLE_KEY,
    'Requires disposable loopback Supabase and owner; worker scheduler must be disabled');
  const admin = integrationClient('SUPABASE_SERVICE_ROLE_KEY');
  await requireIdleIntegrationQueue(admin);
  await signInStudio(context, baseURL!, 'owner');

  const slug = 'bilingual-article-' + randomUUID();
  const title = 'Synthetic English essay';
  const tags = ['synthetic'];
  const publicSnapshots = async (id: string) => {
    const { data, error } = await admin.from('publications').select('id,revision_id,locale,title,slug,body,tags,hash,published_at,withdrawn_at')
      .eq('article_id', id).order('locale');
    if (error) throw error;
    return data;
  };
  let articleId: string | undefined;
  try {
    await page.goto('/studio/articles/new');
    await page.getByLabel('Idioma original').selectOption('en');
    await page.getByRole('textbox', { name: 'Título', exact: true }).fill(title);
    await page.getByRole('textbox', { name: 'Slug', exact: true }).fill(slug);
    await page.getByRole('textbox', { name: 'Tags', exact: true }).fill(tags.join(', '));
    await page.getByRole('textbox', { name: 'Markdown', exact: true }).fill('Original synthetic paragraph.');
    await page.getByRole('button', { name: 'Salvar', exact: true }).click();
    await expect(page).toHaveURL(/\/studio\/articles\/[0-9a-f-]{36}$/);
    articleId = page.url().match(/\/studio\/articles\/([0-9a-f-]{36})$/)![1];
    await expect(page.getByRole('button', { name: 'Salvar', exact: true })).toBeDisabled();
    for (const body of ['Revised synthetic paragraph.', 'Final synthetic paragraph.']) {
      await page.getByRole('textbox', { name: 'Markdown', exact: true }).fill(body);
      await expect(page.getByText('Salvo', { exact: true })).toBeVisible();
    }
    const languages = page.getByLabel('Idioma', { exact: true });
    await languages.selectOption('pt');
    await expect(page.getByRole('textbox', { name: 'Título', exact: true })).toHaveValue('');
    await expect(page.getByRole('textbox', { name: 'Slug', exact: true })).toHaveValue(slug);
    await expect(page.getByRole('textbox', { name: 'Slug', exact: true })).toBeDisabled();
    await expect(page.getByRole('textbox', { name: 'Tags', exact: true })).toHaveValue(tags.join(', '));
    await expect(page.getByRole('textbox', { name: 'Tags', exact: true })).toBeDisabled();
    await languages.selectOption('en');
    await expect(page.getByRole('textbox', { name: 'Título', exact: true })).toHaveValue(title);
    const { data: article, error: articleError } = await admin.from('articles').select('source_locale').eq('id',articleId).single();
    if (articleError) throw articleError;
    expect(article.source_locale).toBe('en');
    const { data: heads, error: headError } = await admin.from('article_heads').select('revision_id,locale').eq('article_id',articleId);
    if (headError) throw headError;
    const original = heads.find(h => h.locale === 'en')!;
    expect(original).toBeDefined();
    const { data: revisions, error: revisionError } = await admin.from('article_revisions').select('id').eq('article_id', articleId);
    if (revisionError) throw revisionError;
    expect(revisions).toHaveLength(3);
    const translationJobs = async () => {
      const { data, error } = await admin.from('jobs').select('id,revision_id').eq('kind','translation')
        .in('revision_id', revisions.map((revision) => revision.id));
      if (error) throw error;
      return data;
    };
    expect(await translationJobs()).toHaveLength(0);

    const panel = page.getByRole('region', { name: 'Preparação · Inglês → Português' });
    await expect(page.getByRole('button', { name: 'Aprovar e publicar no blog' })).toBeDisabled();
    await panel.getByRole('button', { name: 'Preparar publicação' }).click();
    await expect(panel.getByText('Tradução em fila.')).toBeVisible();
    await page.reload();
    await expect(panel.getByText('Tradução em fila.')).toBeVisible();
    const jobs = await translationJobs();
    expect(jobs).toHaveLength(1);
    expect(jobs[0].revision_id).toBe(original.revision_id);

    // Exercise the real queue and service-only completion with a synthetic
    // candidate instead of invoking paid Gemini; no publication occurs here.
    const { data: leased, error: leaseError } = await admin.rpc('claim_job');
    if (leaseError) throw leaseError;
    expect(leased.id).toBe(jobs[0].id);
    const { error: finishError } = await admin.rpc('finish_translation_job', {
      p_job_id: leased.id, p_lease_token: leased.lease_token,
      p_title: 'Ensaio sintético', p_slug: leased.payload.targetSlug,
      p_body: 'Parágrafo sintético final.', p_tags: tags, p_hash: 'b'.repeat(64),
    });
    if (finishError) throw finishError;
    const { data: unpublished, error: publicationError } = await admin.from('publications').select('id').eq('article_id',articleId);
    if (publicationError) throw publicationError;
    expect(unpublished).toHaveLength(0);
    await expect(panel.getByText('Ensaio sintético')).toBeVisible({ timeout: 15000 });
    await panel.getByRole('button', { name: 'Editar tradução manualmente' }).click();
    await panel.getByRole('textbox', {name:'Título em português'}).fill('Ensaio sintético revisado');
    await panel.getByRole('button', { name: 'Salvar versão em português' }).click();
    await expect(panel.getByText('Ensaio sintético revisado')).toBeVisible();
    await panel.getByRole('button', { name: 'Confirmar revisão das duas versões' }).click();
    await expect(panel.getByText('As duas versões foram revisadas.')).toBeVisible();
    await page.getByRole('button', { name: 'Aprovar e publicar no blog' }).click();
    await expect(page.getByRole('status').filter({hasText:'Publicado no blog.'})).toBeVisible();
    await expect(panel.getByText('Inglês: versão atual publicada', { exact: true })).toBeVisible();
    await expect(panel.getByText('Português: não publicado', { exact: true })).toBeVisible();
    expect((await publicSnapshots(articleId)).map((snapshot) => snapshot.locale)).toEqual(['en']);
    const absentTarget = await page.request.get('/pt/artigos/' + slug);
    expect(absentTarget.status()).toBe(404);
    await page.getByLabel('Idioma', {exact:true}).selectOption('pt');
    await expect(page.getByRole('textbox', {name:'Título',exact:true})).toHaveValue('Ensaio sintético revisado');
    await page.getByRole('button', { name: 'Aprovar e publicar no blog' }).click();
    await expect(page.getByRole('status').filter({hasText:'Publicado no blog.'})).toBeVisible();
    const live = await publicSnapshots(articleId);
    expect(live.map((snapshot) => snapshot.locale)).toEqual(['en', 'pt']);
    await page.getByLabel('Idioma', { exact: true }).selectOption('en');
    await expect(page.getByRole('textbox', { name: 'Título', exact: true })).toHaveValue(title);
    await page.getByRole('textbox', { name: 'Markdown', exact: true }).fill('Unpublished replacement.');
    await expect(page.getByText('Salvo', { exact: true })).toBeVisible();
    await expect(panel.getByText('Inglês: versão anterior publicada', { exact: true })).toBeVisible();
    await expect(panel.getByText('Português: versão atual publicada', { exact: true })).toBeVisible();
    await panel.getByRole('button', { name: 'Preparar publicação' }).click();
    await expect(panel.getByText('A tradução manual está desatualizada.', { exact: false })).toBeVisible();
    expect(await publicSnapshots(articleId)).toEqual(live);
    page.once('dialog', (dialog) => dialog.accept());
    await panel.getByRole('button', { name: 'Preparar e substituir tradução manual' }).click();
    await expect(panel.getByText('Tradução em fila.')).toBeVisible();
    const { data: replacement, error: replacementError } = await admin.rpc('claim_job');
    if (replacementError) throw replacementError;
    expect(replacement.kind).toBe('translation');
    expect(replacement.revision_id).not.toBe(original.revision_id);
    const { error: failError } = await admin.rpc('finish_job_step', {
      p_job_id: replacement.id, p_lease_token: replacement.lease_token, p_status: 'failed',
      p_checkpoint: {}, p_error_code: 'AI_TRANSLATION_FAILED', p_retry: false, p_findings: [],
    });
    if (failError) throw failError;
    await expect(panel.getByText('A preparação falhou (AI_TRANSLATION_FAILED).', { exact: false })).toBeVisible({ timeout: 15000 });
    expect(await publicSnapshots(articleId)).toEqual(live);

    await panel.getByRole('button', { name: 'Preparar publicação' }).click();
    await expect(panel.getByText('A tradução manual está desatualizada.', { exact: false })).toBeVisible();
    page.once('dialog', (dialog) => dialog.accept());
    await panel.getByRole('button', { name: 'Preparar e substituir tradução manual' }).click();
    await expect(panel.getByText('Tradução em fila.')).toBeVisible();
    const { data: retry, error: retryError } = await admin.rpc('claim_job');
    if (retryError) throw retryError;
    const { error: retryFinishError } = await admin.rpc('finish_translation_job', {
      p_job_id: retry.id, p_lease_token: retry.lease_token,
      p_title: 'Novo ensaio sintético', p_slug: retry.payload.targetSlug,
      p_body: 'Nova tradução não publicada.', p_tags: tags, p_hash: 'c'.repeat(64),
    });
    if (retryFinishError) throw retryFinishError;
    await expect(panel.getByText('Novo ensaio sintético', { exact: true })).toBeVisible({ timeout: 15000 });

    await page.getByLabel('Idioma', { exact: true }).selectOption('pt');
    await expect(page.getByRole('textbox', { name: 'Título', exact: true })).toHaveValue('Novo ensaio sintético');
    const prior = page.getByRole('region', { name: 'Histórico' }).getByRole('listitem').filter({ hasText: 'Ensaio sintético revisado' });
    await expect(prior.getByRole('button', { name: 'Restaurar' })).toBeDisabled();
    await prior.getByText('Ver revisão', { exact: true }).click();
    await expect(prior.getByText(slug, { exact: true })).toBeVisible();
    const historyMarkdown = prior.getByRole('textbox', { name: 'Markdown desta revisão' });
    await expect(historyMarkdown).toHaveValue('Parágrafo sintético final.');
    await expect(historyMarkdown).not.toBeEditable();
    await expect(prior.getByRole('button', { name: 'Copiar Markdown' })).toBeVisible();
    await expect(prior.getByRole('article').getByText('Parágrafo sintético final.')).toBeVisible();
    expect(await publicSnapshots(articleId)).toEqual(live);

    await page.goto('/en/articles/' + slug);
    await expect(page.getByRole('heading', {name:title})).toBeVisible();
    await page.goto('/pt/artigos/' + slug);
    await expect(page.getByRole('heading', {name:'Ensaio sintético revisado'})).toBeVisible();
  } finally {
    const id = articleId ?? page.url().match(/\/studio\/articles\/([0-9a-f-]{36})$/)?.[1];
    if (id) await removeArticleFixture(admin,id);
  }
});
