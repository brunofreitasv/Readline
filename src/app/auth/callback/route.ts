import { NextResponse, type NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';

export async function GET(request: NextRequest) {
  const code = request.nextUrl.searchParams.get('code');
  if (code) {
    const supabase = await createClient();
    const { data, error } = await supabase.auth.exchangeCodeForSession(code);
    if (!error && data.user) {
      const { data: owner } = await supabase.from('owners').select('user_id').eq('user_id', data.user.id).maybeSingle();
      if (owner) return NextResponse.redirect(new URL('/studio', request.url));
      await supabase.auth.signOut();
      return NextResponse.redirect(new URL('/login?error=unauthorized', request.url));
    }
  }
  return NextResponse.redirect(new URL('/login?error=auth', request.url));
}
