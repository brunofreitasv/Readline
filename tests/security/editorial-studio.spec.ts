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
    await page.goto('/studio/articles/' + articleId + '?step=review');
    await expect(page.getByRole('heading', { name: 'Revisar artigo' })).toHaveCount(1);
    await expect(page.getByRole('button', { name: 'Revisar com IA' })).toHaveCount(1);
    await expect(page.getByRole('heading', { name: 'Revisão editorial' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Checagem factual' })).toBeVisible();
    const reviewHeading = page.locator('#review-heading');
    await reviewHeading.evaluate(element => element.scrollIntoView({ behavior: 'instant', block: 'start' }));
    const reviewHeadingTop = await reviewHeading.evaluate(element => element.getBoundingClientRect().top);
    const reviewStickyBottom = await page.locator('.studio-editor-sticky').evaluate(element => element.getBoundingClientRect().bottom);
    expect(reviewHeadingTop).toBeGreaterThanOrEqual(reviewStickyBottom);
    await expect(page.getByText(/Preparar LinkedIn e Substack/)).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
    if (process.env.READLINE_EDITORIAL_ARTICLE === '1') {
      await expect(page.getByText('Evidência insuficiente', { exact: true })).toBeVisible();
      await page.getByRole('heading', { name: 'Revisar artigo' }).evaluate(element => element.scrollIntoView({ behavior: 'instant', block: 'start' }));
      await page.screenshot({ path: testInfo.outputPath(`editorial-${viewport.width}x${viewport.height}.png`) });
    }
  });
}

for (const width of [390, 1440]) {
  test(`factual source hints use the Studio form layout at ${width}px`, async ({ page }, testInfo) => {
    test.skip(process.env.READLINE_EDITORIAL_ARTICLE !== '1' || process.env.READLINE_TEST_SOURCE_FORM !== '1',
      'Requires the migrated article fixture with synthetic search enabled');
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/login');
    await page.getByRole('button', { name: 'Entrar com Google' }).click();
    await expect(page).toHaveURL('/studio');
    await page.goto(`/studio/articles/${articleId}?step=review`);
    const summary = page.getByText('Opções de checagem factual', { exact: true });
    await summary.click();
    const field = page.getByRole('textbox', { name: 'Fontes para uma nova revisão' });
    await expect(field).toHaveAccessibleDescription(/Até três fontes opcionais/);
    const layout = await field.evaluate(element => {
      const label = (element as HTMLTextAreaElement).labels?.[0];
      const help = document.getElementById(element.getAttribute('aria-describedby')?.split(' ')[0] ?? '');
      if (!label || !help) throw new Error('Missing source field label or instructions');
      return {
        gapAfterHelp: label.getBoundingClientRect().top - help.getBoundingClientRect().bottom,
        gapAfterLabel: element.getBoundingClientRect().top - label.getBoundingClientRect().bottom,
        font: getComputedStyle(element).fontFamily,
        studioFont: getComputedStyle(help).fontFamily,
        overflow: document.documentElement.scrollWidth > innerWidth,
      };
    });
    expect(layout.gapAfterHelp).toBeGreaterThanOrEqual(12);
    expect(layout.gapAfterLabel).toBeGreaterThanOrEqual(4);
    expect(layout.font).toBe(layout.studioFont);
    expect(layout.overflow).toBe(false);
    await field.fill('https://example.test/source');
    await expect(field).toHaveAttribute('aria-invalid', 'true');
    await expect(field).toHaveAccessibleDescription(/1 de 3 fontes.*Linha 1:/);
    await expect(page.getByRole('button', { name: 'Revisar com IA' })).toBeDisabled();
    await page.getByRole('link', { name: 'Escrever', exact: true }).click();
    await page.getByRole('link', { name: 'Revisar', exact: true }).click();
    await expect(field).toHaveValue('https://example.test/source');
    await summary.locator('..').screenshot({ path: testInfo.outputPath('factual-source-form.png') });
  });
}

test('writing previews unsaved Markdown even when Studio save requests cannot reach the server', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/login');
  await page.getByRole('button', { name: 'Entrar com Google' }).click();
  await expect(page).toHaveURL('/studio');
  await page.goto('/studio/articles/new');
  await page.route('**/studio/articles/new', route =>
    route.request().method() === 'POST' ? route.abort() : route.fallback());
  const editor = page.getByRole('textbox', { name: 'Markdown', exact: true });
  const preview = page.locator('.studio-writing-preview');
  const markdownWorker = page.workers()[0] ?? page.waitForEvent('worker', { timeout: 5000 });
  await editor.fill('Uma **prévia local**.\n\n<script>malicious()</script>\n\n[link inseguro](javascript:void(0))');
  expect(new URL((await markdownWorker).url()).origin).toBe('http://localhost:3039');
  await expect(preview.getByText('prévia local', { exact: true })).toBeVisible();
  await expect(preview.locator('script')).toHaveCount(0);
  await expect(preview.locator('a')).not.toHaveAttribute('href', /javascript:/);
  // A worker booting is not enough: exercise the compiled renderer directly,
  // including named HTML entities, which must work without a document.
  const workerOutput = await page.evaluate(url => new Promise<unknown>((resolve, reject) => {
    const worker = new Worker(url);
    const timeout = window.setTimeout(() => {
      worker.terminate();
      reject(new Error('Markdown worker did not respond'));
    }, 3000);
    worker.onmessage = ({ data }) => {
      if (data === 'ready') { worker.postMessage('**&copy;**'); return; }
      window.clearTimeout(timeout);
      worker.terminate();
      resolve(data);
    };
  }), (await markdownWorker).url());
  expect(workerOutput).toEqual({ html: '<p><strong>©</strong></p>', failed: false });
  const save = page.getByRole('button', { name: 'Salvar versão', exact: true });
  await expect(save).toBeDisabled();
  await expect(page.getByText('Inclua um título para salvar uma versão.')).toBeVisible();
  await page.getByRole('textbox', { name: 'Título', exact: true }).fill('Teste de prévia');
  await expect(save).toBeEnabled();
  await editor.fill('Texto **mais novo**.');
  await expect(preview.getByText('mais novo', { exact: true })).toBeVisible();
  await expect(preview.getByText('prévia local', { exact: true })).toHaveCount(0);
  const longDraft = ('Parágrafo com **Markdown** e [link](https://example.test).\n\n').repeat(700);
  await editor.fill(longDraft + '## Edição intermediária');
  await editor.fill(longDraft + '## Edição final');
  await expect(preview.getByRole('heading', { name: 'Edição final' })).toBeVisible();
  await expect(preview.getByRole('heading', { name: 'Edição intermediária' })).toHaveCount(0);
  await expect(page.getByText('Histórico de versões', { exact: true })).toHaveCount(0);
});

test('writing fields wait for Studio hydration so early input is not discarded', async ({ page, browser, context }) => {
  await page.goto('/login');
  await page.getByRole('button', { name: 'Entrar com Google' }).click();
  await expect(page).toHaveURL('/studio');
  const serverOnly = await browser.newContext({ javaScriptEnabled: false, storageState: await context.storageState() });
  try {
    const initial = await serverOnly.newPage();
    await initial.goto('http://localhost:3039/studio/articles/new');
    await expect(initial.getByRole('textbox', { name: 'Título', exact: true })).toBeDisabled();
    await expect(initial.getByRole('textbox', { name: 'Markdown', exact: true })).toBeDisabled();
  } finally { await serverOnly.close(); }
  await page.goto('/studio/articles/new');
  await expect(page.getByRole('textbox', { name: 'Markdown', exact: true })).toBeEnabled();
});

test('studio steps preserve the draft when browser history restores the prior step', async ({ page }) => {
  await page.goto('/login');
  await page.getByRole('button', { name: 'Entrar com Google' }).click();
  await expect(page).toHaveURL('/studio');
  await page.goto('/studio/articles/new?source=fixture');
  const body = page.getByRole('textbox', { name: 'Markdown', exact: true });
  const longDraft = 'Texto local longo ainda não salvo.\n\n'.repeat(80);
  await body.fill(longDraft);
  await body.evaluate((element: HTMLTextAreaElement) => {
    element.focus();
    element.setSelectionRange(12, 36);
    element.scrollIntoView({ behavior: 'instant', block: 'center' });
  });
  const writeScroll = await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return window.scrollY;
  });
  await page.getByRole('link', { name: 'Revisar', exact: true }).dispatchEvent('click');
  await expect(page).toHaveURL(/step=review/);
  await expect(page.getByRole('heading', { name: 'Revisar', exact: true })).toBeFocused();
  await page.goBack();
  await expect(page).toHaveURL(/source=fixture$/);
  await expect(page.getByRole('link', { name: 'Escrever', exact: true })).toHaveAttribute('aria-current', 'step');
  await expect(body).toHaveValue(longDraft);
  await expect(page.getByRole('heading', { name: 'Escrever', exact: true })).toBeFocused();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(writeScroll);
  await expect.poll(() => body.evaluate((element: HTMLTextAreaElement) => [element.selectionStart, element.selectionEnd]))
    .toEqual([12, 36]);
});

test('responsive writing keeps one rendered preview, restores selection, and keeps the sticky header clear', async ({ page, browser }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/login');
  await page.getByRole('button', { name: 'Entrar com Google' }).click();
  await expect(page).toHaveURL('/studio');
  await page.goto('/studio/articles/new?source=fixture');
  await page.getByRole('textbox', { name: 'Título', exact: true }).fill('A very long article title '.repeat(30));
  const body = page.getByRole('textbox', { name: 'Markdown', exact: true });
  await body.fill('**Git** renders correctly.\n\n```js\n' + 'const veryLongIdentifier = "wide code block";\n'.repeat(80) + '```');
  await body.evaluate(element => { const editor = element as HTMLTextAreaElement; editor.focus(); editor.setSelectionRange(3, 6); });
  await page.getByRole('button', { name: 'Prévia', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('.studio-article-preview strong')).toHaveText('Git');
  const save = page.getByRole('button', { name: 'Salvar versão', exact: true });
  await expect(save).toHaveCount(1);
  await expect(page.locator('.studio-editor-sticky').getByRole('button', { name: 'Salvar versão', exact: true })).toBeInViewport();
  await expect(page.locator('.studio-editing-title')).toHaveCSS('white-space', 'normal');
  await page.getByRole('button', { name: 'Texto', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect.poll(() => body.evaluate(element => [(element as HTMLTextAreaElement).selectionStart, (element as HTMLTextAreaElement).selectionEnd])).toEqual([3, 6]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const scrollAndCheckStickyLayout = async () => {
    await page.evaluate(() => window.scrollTo({ top: document.body.scrollHeight, behavior: 'instant' }));
    await expect.poll(() => page.locator('.studio-editor-sticky').evaluate(sticky => {
      const header = document.querySelector('.studio-editor-header')!.getBoundingClientRect();
      const navigation = sticky.querySelector('.studio-step-nav')!.getBoundingClientRect();
      return header.bottom <= 0 && navigation.top >= 0 && navigation.bottom <= innerHeight
        && sticky.getBoundingClientRect().height < 140;
    })).toBe(true);
  };
  await scrollAndCheckStickyLayout();
  await page.setViewportSize({ width: 1440, height: 900 });
  await scrollAndCheckStickyLayout();
  await body.evaluate(element => (element as HTMLTextAreaElement).blur());
  await body.focus();
  await expect.poll(() => body.evaluate(element =>
    element.getBoundingClientRect().top >= document.querySelector('.studio-editor-sticky')!.getBoundingClientRect().bottom,
  )).toBe(true);
  await expect(save).toBeInViewport();
  await expect(page.getByRole('link', { name: 'Revisar', exact: true })).toBeInViewport();
  expect(await page.locator('.studio-article-preview').count()).toBe(1);

  const touchContext = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await touchContext.route('**/*', route => ['http://localhost:3039', 'http://127.0.0.1:54389'].includes(new URL(route.request().url()).origin)
    ? route.continue() : route.abort());
  const touchPage = await touchContext.newPage();
  try {
    await touchPage.goto('/login');
    await touchPage.getByRole('button', { name: 'Entrar com Google' }).click();
    await expect(touchPage).toHaveURL('/studio');
    await touchPage.goto('/studio/articles/new?source=fixture');
    await touchPage.getByRole('button', { name: 'Prévia', exact: true }).tap();
    await expect(touchPage.locator('.studio-writing-preview')).toBeVisible();
  } finally { await touchContext.close(); }
});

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
      await page.goto('/studio/articles/' + articleId + '?step=publish');
      await expect(page.getByText('Não foi possível sincronizar a revisão e a publicação.')).toBeVisible();
      await expect(page.getByRole('button', { name: 'Publicar no blog', exact: true })).toHaveCount(0);
      await expect(page.getByRole('group', { name: 'Confirmações factuais' })).toHaveCount(0);
      await setFault(null);
      await page.getByRole('button', { name: 'Atualizar revisão e prévia' }).click();
      await expect(page.getByText(/Algumas afirmações não têm evidência suficiente/)).toBeVisible();
      await expect(page.getByRole('checkbox', { name: /Publicar apesar/ })).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Publicar no blog', exact: true })).toBeEnabled();
    }
  } finally {
    await setFault(null);
  }
});

test('failed review links directly to the single article diagnostics panel', async ({ page, request }) => {
  test.skip(process.env.READLINE_EDITORIAL_ARTICLE !== '1', 'Requires migrated loopback article fixture');
  const setFault = async (mode: 'revision-failed' | null) => {
    expect((await request.post('http://127.0.0.1:54389/rest/v1/editorial_fixture_fault', { data: { mode } })).ok()).toBe(true);
  };
  await page.goto('/login');
  await page.getByRole('button', { name: 'Entrar com Google' }).click();
  await expect(page).toHaveURL('/studio');
  try {
    await setFault('revision-failed');
    await page.goto('/studio/articles/' + articleId + '?step=review');
    const panel = page.locator('#article-diagnostics');
    await expect(panel).toHaveJSProperty('open', false);
    await expect(page.getByText('Não foi possível carregar a revisão', { exact: false })).toBeVisible();
    await page.getByRole('link', { name: 'Ver diagnósticos de revisão' }).click();
    await expect(panel).toHaveJSProperty('open', true);
    await expect(panel.locator(':scope > summary')).toBeFocused();
    await panel.locator('details > summary').first().click();
    await expect(panel.getByText('O provedor limitou as solicitações')).toBeVisible();
  } finally {
    await setFault(null);
  }
});

test('article index shows state separately from the original-language title', async ({ page }) => {
  test.setTimeout(90_000);
  test.skip(process.env.READLINE_EDITORIAL_ARTICLE !== '1', 'Requires migrated loopback article fixture');
  await page.goto('/login');
  await page.getByRole('button', { name: 'Entrar com Google' }).click();
  await expect(page).toHaveURL('/studio');
  const setLocale = async (locale: 'pt' | 'en') => {
    await page.goto('/studio/settings');
    await page.getByRole('tab', { name: /Idioma da interface|Interface language/ }).click();
    const select = page.locator('#site-interface-language');
    const current = await select.inputValue();
    if (current !== locale) {
      await select.selectOption(locale);
      await page.getByRole('button', { name: /Salvar idioma|Save language/ }).click();
      await expect(page.getByRole('status').filter({ hasText: /Idioma salvo|Language saved/ })).toBeVisible();
      await page.reload();
      await page.getByRole('tab', { name: /Idioma da interface|Interface language/ }).click();
      await expect(page.locator('#site-interface-language')).toHaveValue(locale);
    }
  };
  try {
    for (const locale of ['pt', 'en'] as const) {
      await setLocale(locale);
      for (const viewport of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
        await page.setViewportSize(viewport);
        await page.goto('/studio');
        await expect(page.getByRole('heading', { name: locale === 'pt' ? 'Artigos' : 'Articles' })).toBeVisible();
        const articleRow = page.locator('.studio-article-list > li').filter({
          has: page.getByRole('link', { name: 'Synthetic Studio article marker', exact: true }),
        });
        await expect(articleRow.getByRole('link')).toHaveAttribute('lang', 'pt');
        const badge = articleRow.getByText(locale === 'pt' ? 'Rascunho' : 'Draft', { exact: true });
        await expect(badge).toBeVisible();
        await expect(badge).toHaveAttribute('data-status', 'draft');
        await expect(badge).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
        const filters = page.getByRole('navigation', { name: locale === 'pt' ? 'Filtrar por situação' : 'Filter by status' });
        await expect(filters.getByRole('link', { name: /^(Todos|All) / })).toHaveAttribute('aria-current', 'page');
        const drafts = filters.getByRole('link', { name: /^(Rascunhos|Drafts) / });
        await drafts.click();
        await expect(page).toHaveURL(/status=draft$/);
        await expect(drafts).toHaveAttribute('aria-current', 'page');
        await expect(articleRow).toBeVisible();
        const published = filters.getByRole('link', { name: /^(Publicados|Published) / });
        await published.click();
        await expect(page).toHaveURL(/status=published$/);
        await expect(articleRow).toHaveCount(0);
        await expect(page.getByText(locale === 'pt' ? 'Nenhum artigo nesta situação.' : 'No articles with this status.')).toBeVisible();
        await page.goBack();
        await expect(articleRow).toBeVisible();
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);

        await page.goto('/studio/articles/' + articleId + '?step=write');
        const navigation = page.locator('.studio-step-nav');
        await expect(navigation.getByRole('link', { name: locale === 'pt' ? 'Escrever' : 'Write', exact: true })).toBeVisible();
        await expect(navigation.getByRole('link', { name: locale === 'pt' ? 'Revisar' : 'Review', exact: true })).toBeVisible();
        await expect(navigation.getByRole('link', { name: locale === 'pt' ? 'Publicar' : 'Publish', exact: true })).toBeVisible();
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
      }
    }
  } finally {
    await setLocale('pt');
  }
});

test('clicking a partly visible review item does not reposition the page', async ({ page }) => {
  test.skip(process.env.READLINE_EDITORIAL_ARTICLE !== '1', 'Requires migrated loopback article fixture');
  await page.setViewportSize({ width: 390, height: 640 });
  await page.goto('/login');
  await page.getByRole('button', { name: 'Entrar com Google' }).click();
  await expect(page).toHaveURL('/studio');
  await page.goto('/studio/articles/' + articleId + '?step=review');
  const checkbox = page.getByRole('checkbox', { name: /Selecionar: Segunda frase/ });
  await expect(checkbox).toBeEnabled();
  const point = await checkbox.evaluate(async input => {
    await document.fonts.ready;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const header = document.querySelector('.studio-editor-sticky')!;
    input.scrollIntoView({ block: 'center', behavior: 'instant' });
    window.scrollBy({ top: input.getBoundingClientRect().top - header.getBoundingClientRect().bottom + 3, behavior: 'instant' });
    const box = input.getBoundingClientRect();
    return { x: box.left + box.width / 2, y: box.bottom - 2, scroll: window.scrollY };
  });
  expect(point.scroll).toBeGreaterThan(100);
  await page.mouse.click(point.x, point.y);
  await expect(checkbox).toBeChecked();
  const after = await page.evaluate(async () => {
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return window.scrollY;
  });
  expect(after).toBe(point.scroll);
});

test('publish waits for the exact article preview and can retry a render failure', async ({ page }) => {
  test.skip(process.env.READLINE_EDITORIAL_ARTICLE !== '1', 'Requires migrated loopback article fixture');
  await page.addInitScript(() => {
    type Reply = (value: { html: string; failed: boolean }) => void;
    const waiting = new Set<Reply>();
    let next: { html: string; failed: boolean } | null = null;
    class ControlledWorker {
      onmessage?: (event: { data: unknown }) => void;
      reply: Reply = data => this.onmessage?.({ data });
      constructor() { queueMicrotask(() => this.onmessage?.({ data: 'ready' })); }
      postMessage() { if (next) this.reply(next); else waiting.add(this.reply); }
      terminate() { waiting.delete(this.reply); }
    }
    Object.defineProperty(window, 'Worker', { value: ControlledWorker });
    Object.assign(window, { releaseArticlePreview(failed: boolean) {
      next = { html: failed ? '' : '<p>Prévia sintética renderizada</p>', failed };
      for (const reply of waiting) reply(next);
      waiting.clear();
    } });
  });
  await page.goto('/login');
  await page.getByRole('button', { name: 'Entrar com Google' }).click();
  await expect(page).toHaveURL('/studio');
  await page.goto('/studio/articles/' + articleId + '?step=publish');
  const preview = page.getByRole('region', { name: 'Prévia exata da publicação' });
  await expect(preview.getByText(/Carregando a prévia da versão/)).toBeVisible();
  const publish = preview.getByRole('button', { name: /^(?:Publicar|Atualizar) no blog$/ });
  await expect(publish).toBeDisabled();
  const release = (fail: boolean) => page.evaluate(value =>
    (window as unknown as { releaseArticlePreview: (value: boolean) => void }).releaseArticlePreview(value), fail);
  await release(true);
  await expect(preview.getByText(/Não foi possível renderizar a prévia/)).toBeVisible();
  await expect(preview.locator('.studio-article-preview')).toHaveCount(0);
  await expect(publish).toBeDisabled();
  await release(false);
  await preview.getByRole('button', { name: 'Tentar carregar prévia novamente' }).click();
  await expect(preview.getByText('Prévia sintética renderizada')).toBeVisible();
  await expect(publish).toBeEnabled();
});

test('batch edits require a preview, preserve unsaved text, and publish the exact saved revision', async ({ page, context, request }) => {
  test.setTimeout(150_000);
  type DistributionFixtureSnapshot = {
    eventCount: number; destinations: Array<{ channel_id: string; status: string; error_code: string | null;
      preview_version: number; preview_hash: string | null; approved_at: string | null; armed_at: string | null;
      provider_post_id: string | null }>;
  };
  type FixtureControlResult = { mode: string; snapshot?: DistributionFixtureSnapshot };
  const setFixture = async (mode: 'distribution-draft' | 'distribution-live' | 'distribution-rejected'
    | 'distribution-preview-failed' | 'distribution-preview-generated' | 'effects-read-failed' | null) => {
    const response = await request.post('http://127.0.0.1:54389/rest/v1/editorial_fixture_fault', { data: { mode } });
    expect(response.ok()).toBe(true);
    return await response.json() as FixtureControlResult;
  };
  test.skip(process.env.READLINE_EDITORIAL_ARTICLE !== '1', 'Requires migrated loopback article fixture');
  await page.goto('/login');
  await page.getByRole('button', { name: 'Entrar com Google' }).click();
  await expect(page).toHaveURL('/studio');
  await page.goto('/studio');
  let articleRow = page.locator('.studio-article-list > li').filter({ has: page.locator(`a[href="/studio/articles/${articleId}"]`) });
  await expect(articleRow.getByText('Rascunho', { exact: true })).toBeVisible();
  await page.goto('/studio/articles/' + articleId + '?step=review');
  await expect(page.getByText('Evidência insuficiente', { exact: true })).toBeVisible();
  await expect(page.getByText(/Trecho retornado pelo Tavily; página integral não verificada/)).toBeVisible();
  await page.getByRole('link', { name: 'Publicar', exact: true }).click();
  await expect(page.getByText(/Algumas afirmações não têm evidência suficiente/)).toBeVisible();
  await expect(page.getByRole('checkbox', { name: /Publicar apesar/ })).toHaveCount(0);
  await expect(page.getByRole('checkbox', { name: /Primeira frase|Segunda frase/ })).toHaveCount(0);
  await page.getByRole('link', { name: 'Revisar', exact: true }).click();
  const editor = page.getByRole('textbox', { name: 'Markdown', exact: true });
  const first = page.getByRole('checkbox', { name: /Selecionar: Primeira frase/ });
  await expect(first).toBeEnabled();
  await first.focus();
  await page.keyboard.press('Space');
  await expect(first).toBeChecked();
  await page.getByRole('checkbox', { name: /Selecionar: Segunda frase/ }).check();
  await expect(page.getByRole('button', { name: 'Aplicar e salvar nova revisão' })).toHaveCount(0);
  await page.getByRole('region', { name: 'Revisão editorial' }).getByRole('button', { name: 'Prévia das alterações (2)' }).click();
  await expect(page.locator('del')).toHaveText(['Primeira frase.', 'Segunda frase.']);
  await expect(page.locator('ins')).toHaveText('Primeira edição.');
  const apply = page.getByRole('button', { name: 'Aplicar e salvar nova revisão' });
  await page.getByRole('link', { name: 'Escrever', exact: true }).click();
  const before = await editor.inputValue();
  await editor.fill('Texto local ainda não salvo');
  await page.getByRole('link', { name: 'Revisar', exact: true }).click();
  await expect(apply).toBeDisabled();
  await page.getByRole('link', { name: 'Escrever', exact: true }).click();
  await expect(editor).toHaveValue('Texto local ainda não salvo');
  // Restore the old content explicitly and reload before its draft autosave.
  await editor.fill(before);
  await page.reload();
  await page.getByRole('link', { name: 'Revisar', exact: true }).click();
  await page.getByRole('checkbox', { name: /Selecionar: Primeira frase/ }).check();
  await page.getByRole('checkbox', { name: /Selecionar: Segunda frase/ }).check();
  await page.getByRole('region', { name: 'Revisão editorial' }).getByRole('button', { name: 'Prévia das alterações (2)' }).click();
  await page.evaluate(() => {
    const scrollIntoView = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (...args) {
      if (this.matches('.studio-main h3')) {
        document.documentElement.dataset.unexpectedReviewScroll = this.textContent ?? '?';
      }
      scrollIntoView.apply(this, args);
    };
  });
  await apply.click();
  await expect(page.getByText('Sugestões salvas em uma nova revisão')).toBeVisible();
  if (process.env.READLINE_TEST_SOURCE_FORM === '1') {
    await expect(page.getByText('Opções de checagem factual', { exact: true })).toBeVisible();
  } else {
    await expect(page.getByText('Busca de fontes indisponível', { exact: true })).toBeVisible();
  }
  const appliedResult = page.getByRole('heading', { name: 'Revisão feita na v1', exact: true });
  await expect(appliedResult).toBeAttached();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await expect(page.locator("html")).not.toHaveAttribute("data-unexpected-review-scroll");
  await expect(page.getByText('Histórico de versões', { exact: true })).toBeHidden();
  await page.getByRole('link', { name: 'Escrever', exact: true }).click();
  await page.getByText('Histórico de versões', { exact: true }).click();
  const previousRevision = page.locator('.studio-history > li').nth(1);
  const historyHeading = previousRevision.getByRole('heading', { name: 'Apontamentos e fontes desta revisão' });
  await expect(historyHeading).toHaveCount(0);
  await previousRevision.getByText('Ver versão', { exact: true }).click();
  await expect(historyHeading).toBeVisible();
  await expect(previousRevision.getByText(/Trecho retornado pelo Tavily/)).toBeVisible();
  await expect(previousRevision.getByRole('button', { name: 'Revisar com IA' })).toHaveCount(0);
  await page.getByText('Histórico de versões', { exact: true }).click();
  await expect(editor).toHaveValue('Primeira edição.  A informação não tem fonte suficiente.');

  await setFixture('distribution-draft');
  await page.reload();

  // A second client changes the review token while the first has no review.
  const second = await context.newPage();
  await second.goto('/studio/articles/' + articleId);
  await second.getByRole('link', { name: 'Revisar', exact: true }).click();
  await page.getByRole('link', { name: 'Publicar', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Publicar artigo', exact: true })).toBeFocused();
  await expect(page.getByText('Preparar uma prévia editável. Nada é enviado ao Buffer sem sua aprovação.')).toBeVisible();
  const publish = page.getByRole('button', { name: 'Publicar no blog', exact: true });
  await expect(page.getByText(/Algumas afirmações não têm evidência suficiente/)).toBeVisible();
  await expect(page.getByRole('checkbox', { name: /Publicar apesar/ })).toHaveCount(0);
  await expect(publish).toBeEnabled();
  await second.getByRole('button', { name: 'Revisar com IA' }).click();
  await second.getByRole('link', { name: 'Publicar', exact: true }).click();
  await expect(second.getByRole('region', { name: 'Prévia exata da publicação' }).getByRole('status').filter({ hasText: 'Aguarde ou cancele a revisão para publicar' })).toBeVisible();
  await expect(second.getByRole('checkbox', { name: /Estou ciente de que a checagem factual/ })).toHaveCount(0);
  await expect(second.getByRole('button', { name: 'Publicar no blog', exact: true })).toBeDisabled();
  await second.getByRole('button', { name: 'Acompanhar revisão' }).click();
  await expect(second.locator('#review-active-status')).toBeFocused();
  await second.getByRole('button', { name: 'Cancelar revisão' }).click();
  await expect(second.getByRole('button', { name: 'Cancelar revisão' })).toHaveCount(0);
  await publish.click();
  await expect(page.getByText(/A revisão mudou. Confira/)).toBeVisible();
  await expect(publish).toBeEnabled();
  const publicLink = page.getByRole('link', { name: 'Ver artigo' });
  await setFixture('distribution-live');
  await publish.click();
  await expect(page.getByText(/A distribuição mudou/)).toBeVisible();
  await expect(page.getByText('Somente blog', { exact: true })).toBeVisible();
  await expect(publicLink).toHaveCount(0);
  await setFixture('distribution-draft');
  await page.reload();
  await expect(publish).toBeEnabled();

  await setFixture('effects-read-failed');
  try {
    await publish.click();
    await expect(page.getByText('Não foi possível sincronizar a revisão e a publicação.')).toBeVisible();
    await expect(page.getByText('Publicado no blog.', { exact: true })).toBeVisible();
    await expect(publicLink).toHaveAttribute('href', '/pt/artigos/fixture-private');
    await expect(publish).toHaveCount(0);
  } finally {
    await setFixture(null);
  }
  // The first release only prepares a preview. Unsaved and saved edits do not send it.
  await setFixture('distribution-preview-generated');
  await page.reload();
  const firstChannel = page.locator('.studio-distribution-card').first();
  await expect(firstChannel.getByText('Aguardando sua aprovação', { exact: true })).toBeVisible();
  await expect(firstChannel.getByText(/Gancho do artigo/)).toBeVisible();
  await firstChannel.getByRole('button', { name: 'Editar prévia' }).click();
  await firstChannel.getByRole('button', { name: 'Cancelar edição' }).click();
  await expect(firstChannel.getByRole('textbox', { name: 'Abertura' })).toHaveCount(0);
  await firstChannel.getByRole('button', { name: 'Editar prévia' }).click();
  await firstChannel.getByRole('textbox', { name: 'Abertura' }).fill('Abertura revisada');
  await firstChannel.getByRole('button', { name: 'Cancelar edição' }).click();
  await expect(firstChannel.getByText('Descartar as alterações que ainda não foram salvas?')).toBeVisible();
  await firstChannel.getByRole('button', { name: 'Continuar editando' }).click();
  await expect(firstChannel.getByRole('textbox', { name: 'Abertura' })).toHaveValue('Abertura revisada');
  await expect(firstChannel.getByRole('button', { name: 'Aprovar envio ao Buffer' })).toBeHidden();
  await second.goto(page.url());
  const concurrent = second.locator('.studio-distribution-card').first();
  await concurrent.getByRole('button', { name: 'Editar prévia' }).click();
  await concurrent.getByRole('textbox', { name: 'Abertura' }).fill('Abertura da outra aba');
  await concurrent.getByRole('button', { name: 'Salvar prévia' }).click();
  await expect(concurrent.locator('.studio-plain-preview')).toContainText('Abertura da outra aba');
  await page.getByRole('button', { name: 'Recarregar dados do Readline' }).click();
  await expect(firstChannel.getByText(/Copie seu texto antes de fechar/)).toBeVisible();
  await expect(firstChannel.getByRole('textbox', { name: 'Abertura' })).toHaveValue('Abertura revisada');
  await expect(firstChannel.getByRole('button', { name: 'Salvar prévia' })).toBeDisabled();
  await expect(firstChannel.getByRole('button', { name: 'Copiar minha edição' })).toBeVisible();
  await firstChannel.getByRole('button', { name: 'Cancelar edição' }).click();
  await firstChannel.getByRole('button', { name: 'Descartar alterações' }).click();
  await firstChannel.getByRole('button', { name: 'Editar prévia' }).click();
  await expect(firstChannel.getByRole('textbox', { name: 'Abertura' })).toHaveValue('Abertura da outra aba');
  await firstChannel.getByRole('textbox', { name: 'Abertura' }).fill('Abertura revisada');
  await firstChannel.getByRole('button', { name: 'Salvar prévia' }).click();
  await expect(firstChannel.getByText('Prévia salva. Aprove esta versão para enviar ao Buffer.')).toBeVisible();
  await expect(firstChannel.locator('.studio-plain-preview')).toContainText('Abertura revisada');
  await expect(firstChannel.getByText('Aguardando sua aprovação', { exact: true })).toBeVisible();
  await firstChannel.getByRole('button', { name: 'Aprovar envio ao Buffer' }).click();
  await expect(firstChannel.getByText('Pronto para enviar ao Buffer', { exact: true })).toBeVisible();

  await setFixture('distribution-rejected');
  await page.reload();
  await expect(page.getByText('Falha na distribuição', { exact: true })).toBeVisible();
  await expect(publicLink).toBeVisible();
  await expect(publish).toHaveCount(0);
  expect((await request.get('/pt/artigos/fixture-private')).status()).toBe(200);
  const diagnostics = page.locator('#article-publishing-diagnostics');
  await diagnostics.locator(':scope > summary').click();
  const distributionEvent = diagnostics.getByRole('region', { name: 'Distribuição', exact: true }).locator('li > details').first();
  await expect(distributionEvent).toHaveJSProperty('open', false);
  await expect(distributionEvent.getByRole('button', { name: 'Copiar ID' })).toBeHidden();
  await distributionEvent.locator('summary').click();
  await expect(distributionEvent.getByRole('button', { name: 'Copiar ID' })).toBeVisible();
  await distributionEvent.locator('summary').click();
  await expect(distributionEvent).toHaveJSProperty('open', false);

  await page.getByRole('link', { name: 'Escrever', exact: true }).click();
  await editor.fill('Primeira edição atualizada.');
  await page.getByRole('button', { name: 'Salvar versão', exact: true }).click();
  await page.getByRole('link', { name: 'Publicar', exact: true }).click();
  await expect(page.getByText('Preparar uma prévia editável. Nada é enviado ao Buffer sem sua aprovação.')).toBeVisible();
  const update = page.getByRole('button', { name: 'Atualizar no blog', exact: true });
  await expect(update).toBeEnabled();
  // The preview was approved against a live original. A concurrent
  // withdrawal must not be undone by submitting that earlier preview.
  await second.reload();
  await second.getByRole('link', { name: 'Publicar', exact: true }).click();
  const withdraw = second.getByRole('button', { name: 'Retirar do blog', exact: true });
  await withdraw.click();
  const dialog = second.getByRole('dialog', { name: 'Retirar do blog' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText(/não altera nada no Buffer/)).toBeVisible();
  await second.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(withdraw).toBeFocused();
  await withdraw.click();
  await dialog.getByRole('button', { name: 'Confirmar retirada' }).click();
  await expect(second.getByText('Retirado do blog.', { exact: true })).toBeVisible();
  await update.click();
  await expect(page.getByText(/A publicação no blog mudou/)).toBeVisible();
  await expect(page.getByRole('link', { name: 'Ver artigo' })).toHaveCount(0);
  await expect(update).toBeEnabled();
  await update.click();
  await expect(page.getByText('Publicado no blog.', { exact: true })).toBeVisible();
  await expect(page.getByText('Na fila', { exact: true })).toBeVisible();

  const distributionHistory = page.locator('.studio-distribution-history');
  await expect(distributionHistory).toHaveJSProperty('open', false);
  await distributionHistory.locator(':scope > summary').click();
  const previousDistribution = distributionHistory.locator('.studio-distribution-previous').first();
  await expect(previousDistribution).toHaveJSProperty('open', false);
  await previousDistribution.locator(':scope > summary').click();
  await expect(previousDistribution.locator('.studio-distribution-card').first()).toBeVisible();

  await page.goto('/pt/artigos/fixture-private');
  await expect(page.getByText('Primeira edição atualizada.', { exact: true }).last()).toBeVisible();
  await page.goto('/pt');
  await expect(page.locator('a[href="https://www.linkedin.com/in/fixture/"]').first()).toBeVisible();

  const snapshot = async (): Promise<DistributionFixtureSnapshot> => {
    const response = await request.post('http://127.0.0.1:54389/rest/v1/editorial_fixture_fault', {
      data: { mode: 'distribution-snapshot' },
    });
    expect(response.ok()).toBe(true);
    const result = await response.json() as FixtureControlResult;
    if (!result.snapshot) throw new Error('Fixture snapshot missing.');
    return result.snapshot;
  };
  const failedPreviewFixture = await setFixture('distribution-preview-failed');
  await page.goto('/studio/articles/' + articleId + '?step=publish');
  const currentDestination = page.locator('.studio-distribution-list').first().locator('li');
  await expect(currentDestination.getByText('Falha na distribuição', { exact: true })).toBeVisible();
  const eventCount = failedPreviewFixture.snapshot!.eventCount;
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: width < 500 ? 844 : 900 });
    await expect(currentDestination.getByRole('button', { name: 'Editar prévia' })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
  await currentDestination.getByRole('button', { name: 'Editar prévia' }).click();
  const hook = currentDestination.getByRole('textbox', { name: 'Abertura' });
  const summary = currentDestination.getByRole('textbox', { name: 'Resumo' });
  await summary.fill('Resumo válido para testar a abertura fora do limite.');
  await hook.fill('Uma abertura com onze palavras para reprovar esta cópia sintética de teste agora');
  await expect(currentDestination.getByText('A abertura deve ter no máximo dez palavras.')).toBeVisible();
  await expect(hook).toHaveAccessibleDescription(/13 \/ 10 palavras na abertura.*no máximo dez palavras/);
  await expect(page.getByRole('button', { name: 'Tentar gerar prévia novamente' })).toBeDisabled();
  await expect(currentDestination.getByRole('button', { name: 'Salvar prévia' })).toBeDisabled();
  expect((await snapshot()).destinations.find(destination => destination.channel_id === 'fixture-x')).toMatchObject({
    status: 'error', error_code: 'INVALID_PREVIEW', preview_version: 0, preview_hash: null, approved_at: null,
    armed_at: null, provider_post_id: null,
  });

  await page.setViewportSize({ width: 390, height: 844 });
  await hook.fill('Abertura manual válida');
  await summary.fill('Resumo manual validado para a cópia exata deste canal.');
  await currentDestination.getByRole('button', { name: 'Salvar prévia' }).click();
  await expect(currentDestination.getByText('Prévia salva. Aprove esta versão para enviar ao Buffer.')).toBeVisible();
  await expect(currentDestination.getByText('Abertura manual válida')).toBeVisible();
  let state = await snapshot();
  expect(state.eventCount).toBe(eventCount);
  expect(state.destinations).toHaveLength(1);
  expect(state.destinations[0]).toMatchObject({ status: 'awaiting_approval', error_code: null,
    preview_version: 1, approved_at: null, armed_at: null, provider_post_id: null });
  const approveEditedPreview = currentDestination.getByRole('button', { name: 'Aprovar envio ao Buffer' });
  await expect(approveEditedPreview).toBeVisible();
  await approveEditedPreview.click();
  await expect(currentDestination.getByText('Pronto para enviar ao Buffer', { exact: true })).toBeVisible();
  await page.setViewportSize({ width: 1440, height: 900 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(1440);
  await page.reload();
  await expect(currentDestination.getByText('Pronto para enviar ao Buffer', { exact: true })).toBeVisible();
  state = await snapshot();
  expect(state.eventCount).toBe(eventCount);
  expect(state.destinations).toHaveLength(1);
  expect(state.destinations[0]).toMatchObject({ status: 'ready', preview_version: 1,
    approved_at: expect.any(String), armed_at: null, provider_post_id: null });
  await page.goto('/studio');
  articleRow = page.locator('.studio-article-list > li').filter({ has: page.locator(`a[href="/studio/articles/${articleId}"]`) });
  await expect(articleRow.getByText('Publicado', { exact: true })).toBeVisible();
});
