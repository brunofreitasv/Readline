import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { requireOwner } from '@/features/auth/owner';
import { readAiConfig } from '@/features/ai/budget';
import { getMonthlyUsage, getSiteProfile } from '@/features/settings/service';
import { createClient } from '@/lib/supabase/server';
import { siteIdentityInput } from '@/features/settings/site-identity';
import { SiteIdentityForm, type SiteIdentityFormState } from '@/features/settings/site-identity-form';

const profileInput = z.object({
  title_pt: z.string().trim().min(1).max(100),
  title_en: z.string().trim().min(1).max(100),
  bio_pt: z.string().trim().max(3000),
  bio_en: z.string().trim().max(3000),
  github_url: z.string().trim().max(200).regex(/^(?:https:\/\/github\.com\/[A-Za-z\d-]+\/?|)$/),
  linkedin_url: z.string().trim().max(200).regex(/^(?:https:\/\/(?:www\.)?linkedin\.com\/in\/[A-Za-z\d_%.-]+\/?|)$/),
});

async function saveProfile(form: FormData) {
  'use server';
  await requireOwner();
  const profile = profileInput.parse(Object.fromEntries(form));
  const client = await createClient();
  const { error } = await client.from('site_settings').upsert({ singleton: true, ...profile });
  if (error) throw new Error('PROFILE_SAVE_FAILED');
  revalidatePath('/studio/settings');
}

export async function saveSiteIdentity(previous: SiteIdentityFormState, form: FormData): Promise<SiteIdentityFormState> {
  'use server';
  await requireOwner();
  const values = {
    site_title: form.get('site_title'), browser_title: form.get('browser_title'),
    slogan_pt: form.get('slogan_pt'), slogan_en: form.get('slogan_en'),
  };
  const parsed = siteIdentityInput.safeParse(values);
  if (!parsed.success) return { status: 'invalid', values: previous.values, message: 'Confira os campos e tente novamente.' };
  const client = await createClient();
  const { error } = await client.from('site_settings').upsert({ singleton: true, ...parsed.data });
  if (error) return { status: 'error', values: parsed.data, message: 'Não foi possível salvar a identidade do site.' };
  revalidatePath('/', 'layout');
  return { status: 'saved', values: parsed.data, message: 'Identidade do site salva.' };
}

const usd = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'USD', maximumFractionDigits: 4 });

export default async function SettingsPage() {
  await requireOwner();
  const [profile, monthlyUsage] = await Promise.all([getSiteProfile(), getMonthlyUsage()]);
  const config = readAiConfig();
  return <main className="studio-main studio-flow" id="studio-content" tabIndex={-1}>
    <h1>Configurações</h1>
    <form className="studio-panel" action={saveProfile} aria-labelledby="settings-profile">
      <h2 id="settings-profile">Perfil público</h2>
      <div className="studio-form-columns">
        <fieldset className="studio-fieldset studio-inset">
          <legend>Perfil em português</legend>
          <label className="studio-field">Nome em português <input className="studio-control" name="title_pt" lang="pt-BR"
            defaultValue={profile.title_pt} maxLength={100} required /></label>
          <label className="studio-field">Sobre em português <textarea className="studio-control" name="bio_pt" lang="pt-BR"
            defaultValue={profile.bio_pt} maxLength={3000} rows={4} /></label>
        </fieldset>
        <fieldset className="studio-fieldset studio-inset">
          <legend>Perfil em inglês</legend>
          <label className="studio-field">Nome em inglês <input className="studio-control" name="title_en" lang="en-US"
            defaultValue={profile.title_en} maxLength={100} required /></label>
          <label className="studio-field">Sobre em inglês <textarea className="studio-control" name="bio_en" lang="en-US"
            defaultValue={profile.bio_en} maxLength={3000} rows={4} /></label>
        </fieldset>
      </div>
      <fieldset className="studio-fieldset studio-inset">
        <legend>Links públicos</legend>
        <div className="studio-form-columns">
          <label className="studio-field">Perfil do GitHub <input className="studio-control" name="github_url" type="url" defaultValue={profile.github_url}
            placeholder="https://github.com/seu-perfil" maxLength={200} pattern="https://github\.com/[a-zA-Z0-9\-]+/?" /></label>
          <label className="studio-field">Perfil do LinkedIn <input className="studio-control" name="linkedin_url" type="url" defaultValue={profile.linkedin_url}
            placeholder="https://www.linkedin.com/in/seu-perfil" maxLength={200} pattern="https://(www\.)?linkedin\.com/in/[a-zA-Z0-9_%.\-]+/?" /></label>
        </div>
      </fieldset>
      <div className="studio-actions">
        <button className="studio-button studio-button--primary">Salvar perfil público</button>
      </div>
    </form>
    <SiteIdentityForm identity={profile} action={saveSiteIdentity} />
    <section className="studio-panel" aria-labelledby="settings-ai">
      <h2 id="settings-ai">Consumo de IA</h2>
      <p>Este mês, em UTC, incluindo reservas pendentes: {usd.format(monthlyUsage / 1_000_000)}.</p>
      <p className="studio-meta">{config ? `${config.model} · limite estimado ${usd.format(Number(config.monthly) / 1_000_000)}` : 'IA desativada'}</p>
    </section>
  </main>;
}
