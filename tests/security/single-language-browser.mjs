import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { chromium, expect } from '@playwright/test';
import { appOrigin, mockOrigin, articleId, runWithFixtureApp } from './mock-auth.mjs';

// Real Chromium and compiled app backed by real PGlite SQL for CV/Settings.
// Provider auth and PostgREST transport are synthetic; no hosted writes.
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
const output = process.env.READLINE_SCREENSHOT_DIR;
if (output) await mkdir(output, { recursive: true });
await runWithFixtureApp(async (app) => {
  for (let i = 0; i < 120; i++) {
    if ((await fetch(appOrigin + '/login').catch(() => null))?.ok) break;
    if (i === 119) throw new Error('Fixture app did not start');
    await setTimeout(250);
  }
  const browser = await chromium.launch({ ...(executablePath ? { executablePath } : {}), args: ['--no-sandbox'] });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  const publicContext = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: 'light' });
  const allow = new Set([appOrigin, mockOrigin]);
  for (const c of [context, publicContext]) await c.route('**/*', route => allow.has(new URL(route.request().url()).origin) ? route.continue() : route.abort());
  try {
    const page = await context.newPage();
    const visitor = await publicContext.newPage();
    const errors = [];
    for (const p of [page, visitor]) {
      p.on('pageerror', error => errors.push(error.message));
      p.on('console', msg => { if (msg.type() === 'error' && /content security policy/i.test(msg.text())) errors.push(msg.text()); });
    }
    const screenshot = async (p, filename) => {
      if (output) await p.screenshot({ path: join(output, filename), fullPage: true });
    };
    const noSwitch = async (p) => {
      await expect(p.locator('.language-switcher')).toHaveCount(0);
      await expect(p.getByRole('navigation', { name: 'Idioma', exact: true })).toHaveCount(0);
    };
    const noOverflow = async (p, width) => assert.ok(await p.evaluate(() => document.documentElement.scrollWidth) <= width);
    await visitor.goto(appOrigin + '/en');
    await expect(visitor).toHaveURL(appOrigin + '/pt');
    await noSwitch(visitor);
    await expect(visitor.getByRole('heading', { level: 1 })).toHaveText('Slogan público PT');
    await screenshot(visitor, 'public-home-desktop.png');

    await page.goto(appOrigin + '/login');
    await page.getByRole('button', { name: 'Entrar com Google' }).click();
    await expect(page).toHaveURL(appOrigin + '/studio');
    await page.goto(appOrigin + '/studio/settings');
    await expect(page.getByText('Histórico somente para consulta', { exact: true })).toHaveCount(0);
    await expect(page.locator('main pre')).toHaveCount(0);
    const profile = page.getByRole('region', { name: 'Perfil público' });
    await expect(profile.getByRole('textbox', { name: 'Nome' })).toHaveValue('Perfil público de teste');
    await expect(profile.getByRole('combobox')).toHaveCount(0);
    const newBio = 'Uma única bio salva no estúdio.';
    await profile.getByRole('textbox', { name: 'Sobre' }).fill(newBio);
    const identityTab = page.getByRole('tab', { name: 'Identidade do site' });
    const profileTab = page.getByRole('tab', { name: 'Perfil público' });
    await identityTab.click();
    const identity = page.getByRole('region', { name: 'Identidade do site' });
    await expect(identity.getByRole('combobox')).toHaveCount(0);
    await expect(identity.getByRole('textbox', { name: 'Slogan' })).toHaveValue('Slogan público PT');
    await profileTab.click();
    await expect(profile.getByRole('textbox', { name: 'Sobre' })).toHaveValue(newBio);
    await profile.getByRole('button', { name: 'Salvar e publicar' }).click();
    await expect(profile.getByRole('status')).toHaveText('Alterações publicadas.');
    await page.reload();
    await expect(profile.getByRole('textbox', { name: 'Sobre' })).toHaveValue(newBio);
    await visitor.goto(appOrigin + '/en/about');
    await expect(visitor).toHaveURL(appOrigin + '/pt/about');
    await expect(visitor.getByText(newBio, { exact: true })).toBeVisible();
    await expect(visitor.getByText('Legacy EN bio', { exact: true })).toHaveCount(0);
    await noSwitch(visitor);
    await screenshot(page, 'settings-profile-desktop.png');

    await identityTab.click();
    const slogan = 'Um único slogan publicado.';
    const footer = identity.getByRole('textbox', { name: /Texto do rodapé/ });
    const footerText = 'Rodapé personalizado.';
    await footer.fill(footerText);
    await identity.getByRole('textbox', { name: 'Slogan' }).fill(slogan);
    await identity.getByRole('button', { name: 'Salvar e publicar' }).click();
    await expect(identity.getByRole('status')).toHaveText('Alterações publicadas.');
    await visitor.goto(appOrigin + '/en');
    await expect(visitor).toHaveURL(appOrigin + '/pt');
    await expect(visitor.getByRole('heading', { level: 1 })).toHaveText(slogan);
    await visitor.reload();
    await expect(visitor.getByRole('heading', { level: 1 })).toHaveText(slogan);
    await expect(visitor.getByText(footerText, { exact: true })).toBeVisible();
    await footer.fill('');
    await identity.getByRole('button', { name: 'Salvar e publicar' }).click();
    await expect(identity.getByRole('status')).toHaveText('Alterações publicadas.');
    await visitor.reload();
    await expect(visitor.getByText(footerText, { exact: true })).toHaveCount(0);
    await expect(visitor.locator('footer p')).toHaveCount(0);
    await expect(visitor.getByRole('navigation', { name: 'Rodapé' }).getByText('Currículo')).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole('button', { name: 'Ativar tema escuro' }).click();
    await expect(page.locator('html')).toHaveAttribute('data-editorial-theme', 'dark');
    await noOverflow(page, 390);
    await screenshot(page, 'settings-identity-mobile-dark.png');

    await page.goto(appOrigin + '/studio/resume');
    await expect(page.getByText('Conteúdo anterior (privado)', { exact: true })).toHaveCount(0);
    await expect(page.getByText('Traduções antigas do currículo (privado)', { exact: true })).toHaveCount(0);
    const cv = page.getByRole('textbox', { name: 'Resumo profissional' });
    await expect(cv).toHaveValue('Original English CV');
    await expect(page.getByRole('combobox')).toHaveCount(0);
    await expect(page.getByRole('group', { name: 'Conteúdo', exact: true })).toHaveCount(1);
    await expect(cv).toHaveAttribute('lang', 'en-US');
    await expect(page.getByText(/Original · Inglês/)).toHaveCount(0);
    const summary = 'One canonical English résumé.';
    await cv.fill(summary);
    await page.getByRole('button', { name: 'Salvar rascunho' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Rascunho salvo.' })).toBeVisible();
    await visitor.goto(appOrigin + '/en/resume');
    await expect(visitor).toHaveURL(appOrigin + '/pt/resume');
    await expect(visitor.getByText(summary, { exact: true })).toHaveCount(0);
    await page.reload();
    await expect(cv).toHaveValue(summary);
    await page.getByRole('button', { name: 'Publicar currículo' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Currículo publicado.' })).toBeVisible();
    await visitor.reload();
    await expect(visitor.getByText(summary, { exact: true })).toBeVisible();
    await expect(visitor.getByText('Currículo antigo PT', { exact: true })).toHaveCount(0);
    await noSwitch(visitor);
    await noOverflow(page, 390);
    await screenshot(page, 'studio-resume-mobile-dark.png');
    await screenshot(visitor, 'public-resume-desktop.png');
    await cv.fill('Private draft revision only.');
    await page.getByRole('button', { name: 'Salvar rascunho' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Rascunho salvo.' })).toBeVisible();
    await visitor.reload();
    await expect(visitor.getByText(summary, { exact: true })).toBeVisible();
    await expect(visitor.getByText('Private draft revision only.', { exact: true })).toHaveCount(0);

    // Public archive, native original routes, and article editor with no
    // translation workflow. Archive sample rows use the static API fixture.
    await visitor.goto(appOrigin + '/en/blog');
    await expect(visitor).toHaveURL(appOrigin + '/pt/blog');
    await expect(visitor.locator('a[href="/en/articles/english-original"]')).toHaveCount(1);
    await visitor.locator('a[href="/en/articles/english-original"]').click();
    await expect(visitor.locator('article[lang="en-US"]')).toBeVisible();
    await noSwitch(visitor);
    await visitor.setViewportSize({ width: 390, height: 844 });
    await noOverflow(visitor, 390);
    await screenshot(visitor, 'public-article-mobile.png');
    await page.goto(appOrigin + '/studio/articles/' + articleId);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.getByRole('combobox')).toHaveCount(0);
    await expect(page.getByRole('button', { name: /traduzir|gerar tradução/i })).toHaveCount(0);
    await expect(page.getByText('Tradução em fila.', { exact: true })).toHaveCount(0);
    await noOverflow(page, 390);
    await screenshot(page, 'studio-article-mobile-dark.png');

    assert.deepEqual(errors, [], 'no runtime hydration or CSP errors');
    const writes = app.fixture.events().filter(e => e.operation === 'write');
    assert.ok(writes.filter(e => e.path.endsWith('save_settings_section_v4')).length >= 1);
    assert.ok(writes.filter(e => e.path.endsWith('save_settings_section_v5')).length >= 2);
    assert.ok(writes.filter(e => e.path.endsWith('change_resume_v4')).length >= 3);
    console.log('PASS: hydrated Chromium, real migrated Settings/CV RPC saves, hard reload, visible public result, private draft/published separation, unified navigation, article editor, desktop/mobile, light/dark');
  } finally {
    await Promise.all([context.close(), publicContext.close()]);
    await browser.close();
  }
}, { editorial: true });
