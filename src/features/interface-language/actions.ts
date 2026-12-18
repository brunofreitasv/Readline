'use server';

import { revalidatePath } from 'next/cache';
import { requireOwner } from '@/features/auth/owner';
import { isSameOriginRequest } from '@/lib/security/same-origin';
import { createClient } from '@/lib/supabase/server';
import { isInterfaceLocale, type InterfaceLocale } from './locale';

type SaveResult = { ok: true; locale: InterfaceLocale }
  | { ok: false; code: 'UNAUTHORIZED' | 'INVALID' | 'STALE' | 'FAILED' };

export async function saveInterfaceLocale(expected: unknown, next: unknown): Promise<SaveResult> {
  if (!(await isSameOriginRequest())) return { ok: false, code: 'UNAUTHORIZED' };
  if (!isInterfaceLocale(expected) || !isInterfaceLocale(next)) return { ok: false, code: 'INVALID' };
  await requireOwner();
  try {
    const client = await createClient();
    const { data, error } = await client.rpc('set_site_interface_locale', { p_expected: expected, p_locale: next });
    if (error?.code === 'PT409') return { ok: false, code: 'STALE' };
    if (error || data !== next) return { ok: false, code: 'FAILED' };
    revalidatePath('/', 'layout');
    return { ok: true, locale: next };
  } catch {
    return { ok: false, code: 'FAILED' };
  }
}
