import { expect, test } from '@playwright/test';
import { integrationClient } from '../integration/fixtures';
import { signInStudio } from './studio-session';

test('settings publish a single original, preserve independent buffers and reject stale saves', async ({ page, context, baseURL }) => {
  test.skip(!process.env.TEST_OWNER_EMAIL || !process.env.SUPABASE_SERVICE_ROLE_KEY,
    'Requires disposable loopback Supabase and owner');
  const admin = integrationClient('SUPABASE_SERVICE_ROLE_KEY');
  const snapshot = async () => {
    const { data, error } = await admin.from('site_settings').select('*').maybeSingle();
    if (error) throw error;
    return data;
  };
  const requests = async () => {
    const { data, error } = await admin.from('content_translation_requests').select('id,subject,invalidated_at')
      .in('subject', ['profile', 'identity']).order('id');
    if (error) throw error;
    return data;
  };
  const before = await snapshot();
  const priorRequests = await requests();
  await signInStudio(context, baseURL!, 'owner');
  const stale = await context.newPage();
  try {
    await page.goto('/studio/settings');
    await stale.goto('/studio/settings');
    const staleProfile = stale.getByRole('region', { name: 'Perfil público' });
    await staleProfile.getByLabel('Nome').fill('Texto da sessão antiga');
    const profile = page.getByRole('region', { name: 'Perfil público' });
    const identity = page.getByRole('region', { name: 'Identidade do site' });
    await profile.getByLabel('Idioma do texto').selectOption('en');
    await profile.getByLabel('Nome').fill('Synthetic English profile');
    await profile.getByLabel('Sobre').fill('Independent original');
    await profile.getByLabel('Perfil do GitHub').fill('https://github.com/settings-fixture');
    await expect(profile.getByLabel('Idioma do texto')).toBeDisabled();
    await page.getByRole('tab', { name: 'Identidade do site', exact: true }).click();
    await identity.getByLabel('Idioma do texto').selectOption('pt');
    await identity.getByLabel('Slogan').fill('Slogan de teste');
    await page.getByRole('tab', { name: 'Consumo de IA', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Consumo de IA' })).toBeVisible();
    await page.getByRole('tab', { name: 'Perfil público', exact: true }).click();
    await expect(profile.getByLabel('Nome')).toHaveValue('Synthetic English profile');
    await expect(profile.locator('.studio-button--primary:visible')).toHaveCount(1);
    expect(await snapshot()).toEqual(before);
    await profile.getByRole('button', { name: 'Salvar e publicar' }).click();
    await expect(profile.getByRole('status')).toHaveText('Alterações publicadas.');
    const afterProfile = await snapshot();
    expect(afterProfile).toMatchObject({
      profile_source_locale: 'en', profile_canonical: { title: 'Synthetic English profile', bio: 'Independent original' },
      github_url: 'https://github.com/settings-fixture',
      title_pt: before?.title_pt ?? 'Caderno técnico', title_en: before?.title_en ?? 'Technical notebook',
      slogan_pt: before?.slogan_pt ?? 'Engenharia na fronteira.', identity_canonical: before?.identity_canonical ?? null,
    });
    await staleProfile.getByRole('button', { name: 'Salvar e publicar' }).click();
    await expect(staleProfile.getByRole('alert')).toContainText('Esta seção mudou em outra sessão.');
    await expect(staleProfile.getByLabel('Nome')).toHaveValue('Texto da sessão antiga');
    expect(await snapshot()).toEqual(afterProfile);
    await page.getByRole('tab', { name: 'Identidade do site', exact: true }).click();
    await expect(identity.getByLabel('Slogan')).toHaveValue('Slogan de teste');
    await identity.getByRole('button', { name: 'Salvar e publicar' }).click();
    await expect(identity.getByRole('status')).toHaveText('Alterações publicadas.');
    expect(await snapshot()).toEqual({ ...afterProfile, identity_revision: (afterProfile?.identity_revision ?? 0) + 1,
      identity_canonical: { slogan: 'Slogan de teste' }, identity_source_locale: 'pt' });
    expect(await requests()).toEqual(priorRequests);
  } finally {
    await stale.close();
    // Restore the exact fixture snapshot, including the legacy publication
    // mode. Private recovery records remain in this disposable database.
    const { error } = before ? await admin.from('site_settings').upsert(before)
      : await admin.from('site_settings').delete().eq('singleton', true);
    if (error) throw error;
  }
});
