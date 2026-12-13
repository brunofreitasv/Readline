import Link from 'next/link';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { requireOwner } from '@/features/auth/owner';
import { readAiConfig } from '@/features/ai/budget';
import { getMonthlyUsage, getSiteProfile } from '@/features/settings/service';
import { createClient } from '@/lib/supabase/server';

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

const usd = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'USD', maximumFractionDigits: 4 });

export default async function SettingsPage() {
  await requireOwner();
  const [profile, monthlyUsage] = await Promise.all([getSiteProfile(), getMonthlyUsage()]);
  const config = readAiConfig();
  return <main className="shell studio-main" id="studio-content" tabIndex={-1}>
    <Link href="/studio">Estúdio</Link>
    <h1>Configurações</h1>
    <form action={saveProfile}>
      <label>Nome em português <input name="title_pt" defaultValue={profile.title_pt} maxLength={100} required /></label>
      <label>Nome em inglês <input name="title_en" defaultValue={profile.title_en} maxLength={100} required /></label>
      <label>Sobre em português <textarea name="bio_pt" defaultValue={profile.bio_pt} maxLength={3000} /></label>
      <label>Sobre em inglês <textarea name="bio_en" defaultValue={profile.bio_en} maxLength={3000} /></label>
      <label>Perfil do GitHub <input name="github_url" type="url" defaultValue={profile.github_url}
        placeholder="https://github.com/seu-perfil" maxLength={200} pattern="https://github\.com/[a-zA-Z0-9\-]+/?" /></label>
      <label>Perfil do LinkedIn <input name="linkedin_url" type="url" defaultValue={profile.linkedin_url}
        placeholder="https://www.linkedin.com/in/seu-perfil" maxLength={200} pattern="https://(www\.)?linkedin\.com/in/[a-zA-Z0-9_%.\-]+/?" /></label>
      <button>Salvar perfil público</button>
    </form>
    <section>
      <h2>Consumo de IA</h2>
      <p>Este mês, em UTC, incluindo reservas pendentes: {usd.format(monthlyUsage / 1_000_000)}.</p>
      <p>{config ? `${config.model} · limite estimado ${usd.format(Number(config.monthly) / 1_000_000)}` : 'IA desativada'}</p>
      <Link href="/studio/metrics">Ver métricas do estúdio</Link>
    </section>
  </main>;
}
