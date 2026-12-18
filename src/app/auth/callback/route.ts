import { NextResponse, type NextRequest } from 'next/server';
import { createClient } from '@/lib/supabase/server';
import { validatedAuthOrigin } from '@/lib/supabase/cookie-options';

export async function GET(request: NextRequest) {
  // Behind a reverse proxy Next's request.url can carry the internal listener
  // port. Always use the configured, validated external origin.
  const origin = validatedAuthOrigin(process.env.SITE_URL ?? '');
  const redirect = (pathname: string) => {
    const response = NextResponse.redirect(new URL(pathname, origin));
    response.headers.set('Cache-Control', 'no-store');
    response.headers.set('Referrer-Policy', 'no-referrer');
    return response;
  };
  const code = request.nextUrl.searchParams.get('code');
  if (code) {
    const supabase = await createClient();
    const { data, error } = await supabase.auth.exchangeCodeForSession(code);
    if (!error && data.user) {
      const { data: owner } = await supabase.from('owners').select('user_id').eq('user_id', data.user.id).maybeSingle();
      if (owner) return redirect('/studio');
      await supabase.auth.signOut();
      return redirect('/login?error=unauthorized');
    }
  }
  return redirect('/login?error=auth');
}
