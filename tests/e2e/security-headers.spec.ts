import { expect, test, type Page, type Response } from '@playwright/test';

const site = 'http://localhost:3039';
const provider = 'http://127.0.0.1:54389';
const articleMarker = 'Synthetic Studio article marker';

async function expectDocumentNonce(page: Page, response: Response | null) {
  const policy = await response?.headerValue('content-security-policy');
  const nonce = policy?.match(/'nonce-([A-Za-z0-9+/]+={0,2})'/)?.[1];
  expect(nonce).toBeTruthy();
  const html = (await response?.text()) ?? '';
  const scripts = [...html.matchAll(/<script\b([^>]*)>/g)];
  expect(scripts.some(([, attributes]) => attributes.includes('/_next/static/'))).toBe(true);
  expect(scripts.every(([, attributes]) => attributes.match(/\bnonce="([^"]+)"/)?.[1] === nonce)).toBe(true);
  const themeNonces = await page.locator('head script').evaluateAll(nodes =>
    nodes.filter(node => node.textContent?.includes('readline-editorial-theme')).map(node => (node as HTMLScriptElement).nonce));
  expect(themeNonces.length).toBe(1);
  expect(themeNonces[0] === nonce).toBe(true);
  return nonce;
}

async function observeUnexpectedViolations(page: Page, allowInlineProbe = false) {
  const violations: string[] = [];
  await page.exposeBinding('recordCspViolation', (_source, directive: string, inline: boolean) => {
    if (allowInlineProbe && inline && directive === 'script-src-elem') return;
    violations.push(directive);
  });
  await page.addInitScript(() => {
    const notify = Reflect.get(window, 'recordCspViolation');
    document.addEventListener('securitypolicyviolation', event => {
      if (event.disposition === 'enforce') void notify(event.effectiveDirective, event.blockedURI === 'inline');
    });
  });
  page.on('pageerror', () => violations.push('uncaught page error'));
  return violations;
}

test.beforeEach(async ({ context }) => {
  await context.route('**/*', route => [site, provider].includes(new URL(route.request().url()).origin)
    ? route.continue()
    : route.abort());
});

for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  test(`production CSP permits public hydration, assets and persisted theme at ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.emulateMedia({ colorScheme: 'light' });
    const violations = await observeUnexpectedViolations(page);
    const fontResponse = page.waitForResponse(response => response.url() === site + '/fonts/geist.woff2');
    const first = await expectDocumentNonce(page, await page.goto('/pt'));
    expect((await fontResponse).ok()).toBe(true);
    await expect(page.locator('html')).toHaveAttribute('lang', 'pt-BR');
    await page.getByRole('button', { name: 'Ativar tema escuro' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-editorial-theme', 'dark');
    const second = await expectDocumentNonce(page, await page.reload());
    expect(first).not.toEqual(second);
    await expect(page.locator('html')).toHaveAttribute('data-editorial-theme', 'dark');
    await page.getByRole('link', { name: 'EN', exact: true }).click();
    await expect(page).toHaveURL('/en');
    await expect(page.locator('html')).toHaveAttribute('lang', 'en-US');
    await expect(page.getByRole('button', { name: 'Use light theme' })).toBeEnabled();
    expect(violations).toEqual([]);
  });
}

test('browser enforces the document policy against un-nonced inline script', async ({ page }) => {
  const violations = await observeUnexpectedViolations(page, true);
  await page.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', event => {
      if (event.effectiveDirective === 'script-src-elem' && event.blockedURI === 'inline') {
        document.documentElement.dataset.cspProbe = 'blocked';
      }
    });
  });
  // Change only the isolated browser's response body, not the actual policy
  // or app. The injected script must never execute.
  await page.route(site + '/login', async route => {
    const response = await route.fetch({ maxRedirects: 0 });
    const body = (await response.text()).replace('</body>',
      '<script>document.documentElement.dataset.inlineProbe = "ran"</script></body>');
    const headers = response.headers();
    delete headers['content-length'];
    delete headers['content-encoding'];
    await route.fulfill({ response, headers, body });
  });
  await page.goto('/login');
  await expect(page.locator('html')).toHaveAttribute('data-csp-probe', 'blocked');
  await expect(page.locator('html')).not.toHaveAttribute('data-inline-probe', 'ran');
  await expect(page.getByRole('button', { name: /ativar tema/i })).toBeEnabled();
  expect(violations).toEqual([]);
});

test('separate loopback origin cannot frame login', async ({ page }) => {
  const parent = provider + '/__fixture/frame-probe';
  await page.route(parent, route => route.fulfill({
    contentType: 'text/html',
    body: `<!doctype html><title>Frame probe</title><iframe src="${site}/login"></iframe>`,
  }));
  const refusal = page.waitForEvent('console', {
    predicate: event => /frame-ancestors|x-frame-options/i.test(event.text()),
  });
  await page.goto(parent);
  await refusal;
  await expect(page.frameLocator('iframe').getByRole('heading', { name: 'Acesso privado' })).toHaveCount(0);
});

test('simulated Google PKCE and hydrated owner Studio navigation respect CSP', async ({ page }) => {
  const violations = await observeUnexpectedViolations(page);
  const settingsRsc = page.waitForResponse(async response => {
    const url = new URL(response.url());
    return url.origin === site && url.pathname === '/studio/settings'
      && response.ok() && (await response.headerValue('content-type'))?.startsWith('text/x-component') === true;
  });
  await page.goto('/studio');
  await expect(page).toHaveURL('/login');
  await expect(page.getByRole('button', { name: /ativar tema/i })).toBeEnabled();
  await page.getByRole('button', { name: 'Entrar com Google' }).click();
  await expect(page).toHaveURL('/studio');
  await expect(page.getByText(articleMarker)).toBeVisible();
  const settings = page.getByRole('link', { name: 'Configurações', exact: true });
  // An unhydrated anchor can reach the same URL via a full reload. Verify
  // the document survived and the destination did serve an RSC payload.
  await page.evaluate(() => Reflect.set(window, Symbol.for('fixture:studio-document'), true));
  await settings.click();
  await settingsRsc;
  await expect(page).toHaveURL('/studio/settings');
  await expect(settings).toHaveAttribute('aria-current', 'page');
  expect(await page.evaluate(() => Reflect.get(window, Symbol.for('fixture:studio-document')))).toBe(true);
  await expect(page.getByRole('heading', { name: 'Configurações' })).toBeVisible();
  await page.getByRole('button', { name: 'Sair', exact: true }).click();
  await expect(page).toHaveURL('/login');
  expect(violations).toEqual([]);
});

test('simulated non-owner callback cannot open Studio', async ({ page, request }) => {
  const selected = await request.post(provider + '/__fixture/next-sign-in-other', { maxRedirects: 0 });
  expect(selected.status()).toBe(204);
  await page.goto('/login');
  await page.getByRole('button', { name: 'Entrar com Google' }).click();
  await expect(page).toHaveURL('/login?error=unauthorized');
  await expect(page.getByRole('alert')).toContainText('A conta não está autorizada.');
  await page.goto('/studio/settings');
  await expect(page).toHaveURL('/login');
});
