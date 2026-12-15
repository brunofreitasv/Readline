import { expect, test, type Locator } from '@playwright/test';
import { integrationClient, requireIdleIntegrationQueue } from '../integration/fixtures';
import { signInStudio } from './studio-session';

test('separately prepares English profile and Portuguese identity without modifying the site until each pair is approved', async ({ page, context, baseURL }) => {
  test.skip(!process.env.TEST_OWNER_EMAIL || !process.env.SUPABASE_SERVICE_ROLE_KEY,
    'Requires disposable loopback Supabase and owner; worker scheduler must be disabled');
  const admin = integrationClient('SUPABASE_SERVICE_ROLE_KEY');
  await requireIdleIntegrationQueue(admin);
  await signInStudio(context, baseURL!, 'owner');
  const snapshot = async () => {
    const { data, error } = await admin.from('site_settings').select('*').maybeSingle();
    if (error) throw error;
    return data;
  };
  const requests = async () => {
    const { data, error } = await admin.from('content_translation_requests').select('id,subject,source_locale,source')
      .in('subject', ['profile', 'identity']).order('id');
    if (error) throw error;
    return data;
  };
  const select = async (section: Locator, view: 'Editar original' | 'Tradução e revisão' = 'Editar original') => {
    await page.getByRole('tab', { name: section === profile ? 'Perfil público' : 'Identidade do site', exact: true }).click();
    await section.getByRole('tab', { name: view, exact: true }).click();
  };
  const options = async (section: Locator) => {
    const more = section.locator('details').filter({ hasText: 'Mais opções' }).first();
    if (await more.getAttribute('open') === null) await more.locator('summary').click();
  };
  async function original(section: Locator, language: 'Português' | 'Inglês') {
    await select(section);
    if (await section.getByRole('group', { name: `Original · ${language}` }).count()) return;
    await options(section);
    await section.getByRole('button', { name: `Tornar ${language.toLowerCase()} o original` }).click();
    await section.getByRole('button', { name: 'Confirmar idioma original' }).click();
    await expect(section.getByRole('group', { name: `Original · ${language}` })).toBeVisible();
  }
  async function saveDraft(section: Locator) {
    await section.getByRole('button', { name: 'Salvar rascunho' }).click();
    await expect(section.getByRole('status').filter({ hasText: 'Rascunho salvo.' })).toBeVisible();
  }
  async function publish(section: Locator) {
    await select(section, 'Tradução e revisão');
    await section.getByRole('button', { name: 'Confirmar revisão das duas versões' }).click();
    await section.getByRole('button', { name: 'Publicar nos dois idiomas' }).click();
    await section.getByRole('button', { name: 'Confirmar publicação' }).click();
    await expect(section.getByRole('status')).toHaveText('Publicado nos dois idiomas.');
  }
  const prepare = async (section: Locator) => {
    await select(section);
    await section.getByRole('button', { name: 'Preparar publicação' }).click();
    await section.getByRole('button', { name: 'Confirmar preparação' }).click();
    await expect(section.getByText('Tradução em fila.')).toBeVisible();
  };
  const finish = async (id: string, result: object) => {
    const { data: job, error } = await admin.rpc('claim_job');
    if (error) throw error;
    expect(job.content_request_id).toBe(id);
    const { error: finishError } = await admin.rpc('finish_content_translation_job', {
      p_job_id: job.id, p_lease_token: job.lease_token, p_result: result,
    });
    if (finishError) throw finishError;
  };
  await page.goto('/studio/settings');
  const profile = page.getByRole('region', { name: 'Perfil público' });
  const identity = page.getByRole('region', { name: 'Identidade do site' });
  const before = await snapshot();
  const prior = await requests();
  const priorIds = new Set(prior.map((row) => row.id));
  const newRequests = async () => (await requests()).filter((row) => !priorIds.has(row.id));
  const profilePtFirst = await profile.getByRole('group', { name: 'Original · Português' }).count() > 0;
  await select(identity);
  const identityPtFirst = await identity.getByRole('group', { name: 'Original · Português' }).count() > 0;
  try {
    await select(profile);
    await profile.getByLabel('Perfil do GitHub').fill('https://github.com/settings-fixture');
    await options(profile);
    await profile.getByRole('button', { name: 'Publicar somente campos compartilhados' }).click();
    await expect(profile.getByRole('status')).toHaveText('Campos compartilhados publicados.');
    expect(await newRequests()).toEqual([]);
    const sharedOnly = await snapshot();
    expect(sharedOnly?.github_url).toBe('https://github.com/settings-fixture');
    await original(profile, 'Inglês');
    await original(identity, 'Português');
    await select(profile);
    const title = profile.getByRole('group', { name: 'Original · Inglês' }).getByLabel('Nome');
    await title.fill('Synthetic English profile');
    await select(identity);
    await select(profile);
    await expect(title).toHaveValue('Synthetic English profile');
    await expect(profile.locator('.studio-button--primary:visible')).toHaveCount(1);
    await expect(profile.getByRole('button', { name: 'Publicar nos dois idiomas' })).toBeHidden();
    await saveDraft(profile);
    await select(identity);
    await identity.getByRole('group', { name: 'Original · Português' }).getByLabel('Slogan').fill('Slogan de teste');
    await saveDraft(identity);
    expect(await newRequests()).toEqual([]);
    expect(await snapshot()).toEqual(sharedOnly);
    await prepare(profile);
    await page.reload();
    await expect(profile.getByText('Tradução em fila.')).toBeVisible();
    const [profileRequest] = await newRequests();
    expect(profileRequest).toMatchObject({ subject: 'profile', source_locale: 'en',
      source: { title: 'Synthetic English profile', bio: before?.bio_en ?? '' } });
    await title.fill('Unsaved tab edit');
    await finish(profileRequest.id, { title: 'Perfil sintético', bio: before?.bio_en ? 'Biografia de teste' : '' });
    await select(identity);
    await select(profile, 'Tradução e revisão');
    await expect(profile.getByText('Prévia da tradução preparada')).toBeVisible({ timeout: 15_000 });
    await expect(profile.getByRole('button', { name: 'Usar tradução preparada' })).toBeHidden();
    await select(profile);
    await expect(title).toHaveValue('Unsaved tab edit');
    await title.fill('Synthetic English profile');
    await select(profile, 'Tradução e revisão');
    await expect(profile.getByRole('button', { name: 'Confirmar revisão das duas versões' })).toBeHidden();
    await profile.getByRole('button', { name: 'Usar tradução preparada' }).click();
    expect(await snapshot()).toEqual(sharedOnly);
    await publish(profile);
    const profileLive = await snapshot();
    expect(profileLive).toMatchObject({ title_en: 'Synthetic English profile', title_pt: 'Perfil sintético',
      slogan_pt: sharedOnly?.slogan_pt, slogan_en: sharedOnly?.slogan_en, site_title: sharedOnly?.site_title });
    await prepare(identity);
    const identityRequest = (await newRequests()).find((row) => row.subject === 'identity')!;
    expect(identityRequest).toMatchObject({ source_locale: 'pt', source: { slogan: 'Slogan de teste' } });
    await finish(identityRequest.id, { slogan: 'Synthetic tagline' });
    await identity.getByRole('button', { name: 'Usar tradução preparada' }).click({ timeout: 15_000 });
    expect(await snapshot()).toEqual(profileLive);
    await publish(identity);
    expect(await snapshot()).toEqual({ ...profileLive, slogan_pt: 'Slogan de teste', slogan_en: 'Synthetic tagline' });
    await page.goto('/en');
    await expect(page.getByRole('heading', { name: 'Synthetic tagline' })).toBeVisible();
  } finally {
    // Restore the pre-test release through the same gated interface. Test-only
    // revisions/history remain private in the documented disposable fixture.
    await page.goto('/studio/settings');
    await original(profile, profilePtFirst ? 'Português' : 'Inglês');
    await original(identity, identityPtFirst ? 'Português' : 'Inglês');
    const restoreProfile = async (loc: Locator, pt: boolean) => {
      await loc.getByLabel('Nome').fill(pt ? (before?.title_pt ?? 'Caderno técnico') : (before?.title_en ?? 'Technical notebook'));
      await loc.getByLabel('Sobre').fill(pt ? (before?.bio_pt ?? '') : (before?.bio_en ?? ''));
    };
    const oldSlogan = (pt: boolean) => pt ? (before?.slogan_pt ?? 'Engenharia na fronteira.')
      : (before?.slogan_en ?? 'Engineering at the frontier.');
    for (const [section, pt, restore] of [[profile, profilePtFirst, restoreProfile],
      [identity, identityPtFirst, async (loc: Locator, isPt: boolean) => { await loc.getByLabel('Slogan').fill(oldSlogan(isPt)); }],
    ] as const) {
      await select(section);
      await restore(section.getByRole('group', { name: `Original · ${pt ? 'Português' : 'Inglês'}` }), pt);
      if (section === profile) await profile.getByLabel('Perfil do GitHub').fill(before?.github_url ?? '');
      const save = section.getByRole('button', { name: 'Salvar rascunho' });
      if (await save.isVisible() && await save.isEnabled()) await saveDraft(section);
      await select(section, 'Tradução e revisão');
      await section.getByRole('button', { name: 'Editar tradução manualmente' }).click();
      await select(section);
      await restore(section.getByRole('group', { name: `Tradução · ${pt ? 'Inglês' : 'Português'}` }), !pt);
      await section.getByRole('button', { name: 'Salvar tradução manual' }).click();
      await expect(section.getByRole('status')).toHaveText('Tradução salva para revisão.');
      if (await section.getByRole('button', { name: 'Confirmar revisão das duas versões' }).isVisible()) await publish(section);
    }
  }
});
