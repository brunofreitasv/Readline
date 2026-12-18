import { expect, test } from '@playwright/test';

test('the owner can edit or hide the home topic line independently of the interface language', async ({ page, context, browser }) => {
  test.skip(process.env.READLINE_EDITORIAL_ARTICLE !== '1', 'Requires the migrated loopback fixture');
  const allowed = ['http://localhost:3039', 'http://127.0.0.1:54389'];
  await context.route('**/*', route => allowed.includes(new URL(route.request().url()).origin) ? route.continue() : route.abort());
  const visitor = await browser.newContext();
  await visitor.route('**/*', route => allowed.includes(new URL(route.request().url()).origin) ? route.continue() : route.abort());
  try {
    const home = await visitor.newPage();
    await page.goto('/login');
    await page.getByRole('button', { name: 'Entrar com Google' }).click();
    await expect(page).toHaveURL('/studio');
    await page.getByRole('link', { name: 'Configurações', exact: true }).click();
    await page.getByRole('tab', { name: 'Identidade do site' }).click();
    const identity = page.getByRole('region', { name: 'Identidade do site' });
    const line = identity.getByRole('textbox', { name: /Linha temática/ });
    const previous = await line.inputValue();
    const custom = 'Engenharia e IA experimental';
    await line.fill(custom);
    await identity.getByRole('button', { name: 'Salvar e publicar' }).click();
    await expect(identity.getByRole('status')).toHaveText('Alterações publicadas.');
    await home.goto('http://localhost:3039/pt');
    const topic = home.locator('.portfolio-hero .portfolio-label');
    await expect(topic).toHaveText(custom);
    await expect(home.getByRole('heading', { level: 1 })).toHaveText('Slogan público PT');

    await page.getByRole('tab', { name: 'Idioma da interface' }).click();
    await page.getByRole('combobox', { name: 'Idioma da interface' }).selectOption('en');
    await page.getByRole('button', { name: 'Salvar idioma' }).click();
    await expect(page.locator('html')).toHaveAttribute('lang', 'en-US');
    await home.reload();
    await expect(home.locator('html')).toHaveAttribute('lang', 'en-US');
    await expect(topic).toHaveText(custom);
    await expect(topic).toHaveAttribute('lang', 'pt-BR');

    await page.getByRole('tab', { name: 'Site identity' }).click();
    const englishIdentity = page.getByRole('region', { name: 'Site identity' });
    const englishLine = englishIdentity.getByRole('textbox', { name: /Topic line/ });
    await expect(englishLine).toHaveValue(custom);
    await englishLine.fill('');
    await englishIdentity.getByRole('button', { name: 'Save and publish' }).click();
    await expect(englishIdentity.getByRole('status')).toHaveText('Changes published.');
    await home.reload();
    await expect(topic).toHaveCount(0);
    await expect(home.getByRole('heading', { level: 1 })).toHaveText('Slogan público PT');
    if (previous) {
      await englishLine.fill(previous);
      await englishIdentity.getByRole('button', { name: 'Save and publish' }).click();
      await expect(englishIdentity.getByRole('status')).toHaveText('Changes published.');
    }
  } finally {
    const html = page.locator('html');
    if (await html.getAttribute('lang') === 'en-US') {
      await page.getByRole('tab', { name: 'Interface language' }).click();
      await page.getByRole('combobox', { name: 'Interface language' }).selectOption('pt');
      await page.getByRole('button', { name: 'Save language' }).click();
      await expect(html).toHaveAttribute('lang', 'pt-BR');
    }
    await visitor.close();
  }
});
