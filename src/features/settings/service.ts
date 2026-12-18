import 'server-only';
import { cache } from 'react';
import { createClient } from '@/lib/supabase/server';
import { defaultSiteIdentity } from '@/features/settings/site-identity';

export const defaultProfile = {
  title_pt: 'Caderno técnico', title_en: 'Technical notebook', bio_pt: '', bio_en: '', github_url: '', linkedin_url: '',
};

export const defaultPublicSiteProfile = {
  ...defaultProfile, ...defaultSiteIdentity, footer_text: null as string | null, theme_line: '',
  profile_source_locale: null as 'pt' | 'en' | null,
  profile_canonical: null as { title: string; bio: string } | null,
  identity_source_locale: null as 'pt' | 'en' | null,
  identity_canonical: null as { slogan: string } | null,
};

export async function getSiteProfile() {
  const client = await createClient();
  const { data, error } = await client.from('site_settings').select('title_pt,title_en,bio_pt,bio_en,github_url,linkedin_url,site_title,browser_title,slogan_pt,slogan_en,profile_source_locale,profile_canonical,identity_source_locale,identity_canonical,footer_text,theme_line').maybeSingle();
  if (error) throw new Error('PROFILE_READ_FAILED');
  return { ...defaultPublicSiteProfile, ...data } as typeof defaultPublicSiteProfile;
}

export async function getMonthlyUsage() {
  const client = await createClient();
  const month = new Date().toISOString().slice(0, 7) + '-01';
  const { data, error } = await client.from('ai_usage_reservations')
    .select('actual_microusd,estimated_microusd').eq('month', month);
  if (error) throw new Error('USAGE_READ_FAILED');
  return (data ?? []).reduce((sum, entry) => sum + (entry.actual_microusd ?? entry.estimated_microusd), 0);
}

export const getPublicSiteProfile = cache(async function getPublicSiteProfile() {
  try {
    return await getSiteProfile();
  } catch {
    return defaultPublicSiteProfile;
  }
});
