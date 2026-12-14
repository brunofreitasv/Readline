'use server';

import { isAuthSessionMissingError } from '@supabase/supabase-js';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';

export async function signOutAction(): Promise<never> {
  const client = await createClient();
  const { error } = await client.auth.signOut({ scope: 'local' });

  // The SDK reports this specific condition when no session exists. Other
  // failures are deliberately visible rather than claiming the session ended.
  if (error && !isAuthSessionMissingError(error)) {
    redirect('/login?error=logout');
  }

  revalidatePath('/studio', 'layout');
  redirect('/login');
}
