import 'server-only';

import { redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';

export type Owner = { id: string };
export class AuthorizationError extends Error {
  readonly code = 'UNAUTHORIZED';
  constructor() { super('UNAUTHORIZED'); }
}

export async function assertOwner(userId: string | null): Promise<Owner> {
  if (!userId) throw new AuthorizationError();
  const supabase = await createClient();
  const { data, error } = await supabase.from('owners').select('user_id').eq('user_id', userId).maybeSingle();
  if (error || !data || data.user_id !== userId) throw new AuthorizationError();
  return { id: data.user_id };
}

export async function requireOwner(): Promise<Owner> {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect('/login');
  try {
    return await assertOwner(user.id);
  } catch {
    redirect('/login?error=unauthorized');
  }
}
