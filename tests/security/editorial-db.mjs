import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

// The HTTP adapter intentionally implements only the exact endpoints needed
// for this browser contract. Mutations use the actual migrated SQL, not a JS
// reimplementation of the editor. This is not real PostgREST/Auth.
export async function startEditorialDb(ownerId, otherId) {
  const db = new PGlite();
  const migrations = readdirSync('supabase/migrations').filter((file) => file.endsWith('.sql')).sort();
  try {
    await db.exec(`
      create role anon; create role authenticated; create role service_role bypassrls;
      create schema auth;
      create function auth.uid() returns uuid language sql stable as $uid$
        select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
      $uid$;
      grant usage on schema auth to anon, authenticated, service_role;
      alter default privileges in schema public grant all on tables to service_role;
    `);
    for (const file of migrations) {
      if (file.startsWith('0022_')) {
        await db.query('insert into public.owners(user_id) values($1)', [ownerId]);
        await db.exec(`
          insert into public.site_settings(singleton,title_pt,title_en,bio_pt,bio_en,slogan_pt,slogan_en)
          values(true,'Perfil público de teste','Legacy English title','Bio publicada PT','Legacy EN bio','Slogan público PT','Old slogan EN');
          update public.resume_draft set content=jsonb_build_object(
            'pt',jsonb_build_object('summary','Currículo antigo PT','experience','[]'::jsonb,'education','[]'::jsonb,'skills','[]'::jsonb),
            'en',jsonb_build_object('summary','Original English CV','experience','[]'::jsonb,'education','[]'::jsonb,'skills','[]'::jsonb)
          ), source_locale='en' where singleton;
        `);
      }
      await db.exec(readFileSync('supabase/migrations/' + file, 'utf8'));
    }
    return {
      close: () => db.close(),
      async query(role, sql, params = []) {
        if (!['owner', 'other', 'anonymous'].includes(role)) throw new Error('Invalid editorial fixture role');
        return db.transaction(async (tx) => {
          await tx.exec(role === 'anonymous' ? 'set local role anon' : 'set local role authenticated');
          await tx.query("select set_config('request.jwt.claim.sub',$1,true)", [
            role === 'owner' ? ownerId : role === 'other' ? otherId : '',
          ]);
          return (await tx.query(sql, params)).rows;
        });
      },
    };
  } catch (error) {
    await db.close();
    throw error;
  }
}

export async function editorialEndpoint(db, role, method, path, args) {
  if (method === 'GET' && path === '/rest/v1/site_settings') {
    return db.query(role, 'select * from public.site_settings where singleton');
  }
  if (method === 'GET' && path === '/rest/v1/resume_release') {
    return db.query(role, 'select content,source_locale,canonical_only,published_at from public.resume_release where singleton and withdrawn_at is null');
  }
  if (method !== 'POST') return undefined;
  const contracts = {
    '/rest/v1/rpc/read_settings_section_v4': ['select public.read_settings_section_v4($1) as value', [args?.p_section]],
    '/rest/v1/rpc/read_settings_recovery_v4': ['select public.read_settings_recovery_v4($1) as value', [args?.p_section]],
    '/rest/v1/rpc/save_settings_section_v4': ['select public.save_settings_section_v4($1,$2,$3,$4) as value',
      [args?.p_section, args?.p_expected_revision, args?.p_content, args?.p_shared]],
    '/rest/v1/rpc/change_resume_v4': ['select public.change_resume_v4($1,$2,$3,$4) as value',
      [args?.p_action, args?.p_revision, args?.p_content, args?.p_release_published_at]],
  };
  const contract = contracts[path];
  if (!contract) return undefined;
  const [sql, parameters] = contract;
  const [row] = await db.query(role, sql, parameters.map((value) => value ?? null));
  return row.value;
}
