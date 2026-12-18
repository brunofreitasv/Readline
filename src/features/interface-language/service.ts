import 'server-only';
import { cache } from 'react';
import { createClient } from '@/lib/supabase/server';
import { isInterfaceLocale, type InterfaceLocale } from './locale';

export const readInterfaceLocale = cache(async (): Promise<InterfaceLocale | null> => {
  try {
    const client = await createClient();
    const { data, error } = await client.from('site_interface_language').select('locale').maybeSingle();
    return !error && isInterfaceLocale(data?.locale) ? data.locale : null;
  } catch {
    return null;
  }
});

export async function getInterfaceLocale(): Promise<InterfaceLocale> {
  return (await readInterfaceLocale()) ?? 'pt';
}
