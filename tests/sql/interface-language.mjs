import assert from 'node:assert/strict';

export async function checkInterfaceLanguage(db) {
  const owner = '10000000-0000-4000-8000-000000000001';
  const other = '10000000-0000-4000-8000-000000000002';
  await db.exec(`insert into public.owners (user_id) values ('${owner}') on conflict do nothing;`);
  const language = async () => (await db.query('select locale from public.site_interface_language')).rows[0].locale;
  const snapshots = async () => (await db.query(`
    select (select jsonb_agg(to_jsonb(s)) from public.site_settings s) as settings,
           (select jsonb_agg(to_jsonb(d)) from public.resume_draft d) as resumes,
           (select jsonb_agg(to_jsonb(r)) from public.resume_release r) as releases
  `)).rows[0];
  const before = await snapshots();
  try {
    await db.exec('set role anon');
    assert.equal(await language(), 'pt');
    await assert.rejects(db.query("select public.set_site_interface_locale('pt','en')"), /permission denied/);
    await db.exec(`reset role; set role authenticated; set "request.jwt.claim.sub" = '${other}'`);
    await assert.rejects(db.query("select public.set_site_interface_locale('pt','en')"), /UNAUTHORIZED/);
    await assert.rejects(db.query("update public.site_interface_language set locale='en'"), /permission denied/);
    await db.exec(`set "request.jwt.claim.sub" = '${owner}'`);
    await assert.rejects(db.query("select public.set_site_interface_locale('pt','fr')"), /INVALID_LOCALE/);
    await assert.rejects(db.query("select public.set_site_interface_locale(null,'en')"), /INVALID_LOCALE/);
    assert.equal((await db.query("select public.set_site_interface_locale('pt','en') as locale")).rows[0].locale, 'en');
    await assert.rejects(db.query("select public.set_site_interface_locale('pt','en')"), /STALE/);
    await db.exec('reset role; set role anon');
    assert.equal(await language(), 'en');
    await db.exec(`reset role; set role authenticated; set "request.jwt.claim.sub" = '${owner}'`);
    assert.equal((await db.query("select public.set_site_interface_locale('en','pt') as locale")).rows[0].locale, 'pt');
  } finally {
    await db.exec('reset role; reset "request.jwt.claim.sub"');
  }
  assert.deepEqual(await snapshots(), before);
}
