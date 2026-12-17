import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { PGlite } from '@electric-sql/pglite';

export async function checkFooterSettings() {
  const db = new PGlite();
  const owner = '11111111-1111-4111-8111-111111111111';
  const other = '22222222-2222-4222-8222-222222222222';
  const role = (name, id = '') => db.exec(`reset role; set role ${name}; set "request.jwt.claim.sub" = '${id}'`);
  const row = async (sql, params = []) => (await db.query(sql, params)).rows[0]?.value;
  const read = () => row("select public.read_settings_section_v5('identity') as value");
  const save = (rev, content, shared) => row("select public.save_settings_section_v5('identity',$1,$2,$3) as value", [rev, content, shared]);
  try {
    await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
      create schema auth;
      create function auth.uid() returns uuid language sql stable as $uid$
        select nullif(current_setting('request.jwt.claim.sub', true),'')::uuid
      $uid$;
      grant usage on schema auth to anon, authenticated, service_role;
      alter default privileges in schema public grant all on tables to service_role;`);
    for (const file of readdirSync('supabase/migrations').sort().filter(f => f.endsWith('.sql') && f < '0030')) {
      await db.exec(readFileSync('supabase/migrations/' + file, 'utf8'));
    }
    await db.query('insert into public.owners(user_id) values($1)', [owner]);
    await db.exec(`insert into public.site_settings(singleton,site_title,browser_title,profile_canonical,profile_source_locale,
      identity_canonical,identity_source_locale,identity_revision)
      values(true,'My blog','My browser','{"title":"Bruno Freitas","bio":"About"}','pt','{"slogan":"Existing slogan"}','pt',8)`);
    const before = await row('select to_jsonb(s) as value from public.site_settings s');
    if (!process.argv.includes('--before-migration')) {
      await db.exec(readFileSync('supabase/migrations/0030_configurable_footer.sql','utf8'));
    }
    // Upgrading must not rewrite the existing identity/profile or revision.
    await role('authenticated', owner);
    const start = await read();
    assert.equal(start.shared.footer_text, 'Escrito por Bruno Freitas.');
    assert.equal(start.revision, 8);
    assert.deepEqual(start.content, before.identity_canonical);
    assert.deepEqual((await row("select public.read_settings_section_v4('identity') as value")).shared,
      { site_title: 'My blog', browser_title: 'My browser' });
    for (const footer_text of ['a'.repeat(161), 'line\nbreak', null]) {
      await assert.rejects(save(8, start.content, { ...start.shared, footer_text }), /INVALID_SETTINGS/);
    }
    const updated = await save(8, start.content, { ...start.shared, footer_text: '  Custom credit  ' });
    assert.equal(updated.revision, 9);
    assert.equal(updated.shared.footer_text, 'Custom credit');
    assert.deepEqual(await save(8, start.content, { ...start.shared, footer_text:'Custom credit' }), updated);
    assert.deepEqual(await save(9, updated.content, updated.shared), updated);
    await assert.rejects(save(8, start.content, { ...start.shared, footer_text:'stale' }), { code: 'PT409' });
    const combined = await save(9, {slogan:'New slogan'}, { ...updated.shared, footer_text:'' });
    assert.equal(combined.revision, 10);
    assert.equal(combined.shared.footer_text, '');
    assert.deepEqual(combined.content, {slogan:'New slogan'});
    // An old app can still save the slogan without overwriting the footer.
    await row("select public.save_settings_section_v4('identity',10,$1,$2) as value", [{slogan:'Old client'}, {site_title:'My blog',browser_title:'My browser'}]);
    assert.equal((await read()).shared.footer_text, '');
    assert.equal((await read()).revision, 11);
    await role('anon');
    assert.equal(await row('select footer_text as value from public.site_settings where singleton'), '');
    await assert.rejects(read(), {code:'42501'});
    await assert.rejects(save(11, start.content, start.shared), {code:'42501'});
    await assert.rejects(db.exec("update public.site_settings set footer_text='unauthorized'"), {code:'42501'});
    await role('authenticated', other);
    await assert.rejects(read(), /UNAUTHORIZED/);
    await assert.rejects(save(11, start.content, start.shared), /UNAUTHORIZED/);
    await role('service_role');
    await assert.rejects(read(), {code:'42501'});
    await role('authenticated', owner);
    assert.deepEqual(await row('select profile_canonical as value from public.site_settings where singleton'),before.profile_canonical);
    assert.equal(await row('select profile_revision as value from public.site_settings where singleton'),before.profile_revision);
    await db.exec('reset role; delete from public.site_settings where singleton');
    await role('authenticated', owner);
    const fresh = await read();
    assert.equal(fresh.shared.footer_text, 'Escrito por readline.');
    assert.equal(fresh.isPublished, false);
    const publishedFresh = await save(fresh.revision, fresh.content, {...fresh.shared, footer_text:''});
    assert.equal(publishedFresh.shared.footer_text, '');
    assert.equal(publishedFresh.isPublished, true);
    console.log('PASS configurable footer: upgrade, custom and empty save, CAS, legacy compatibility, public read and owner ACLs');
  } finally { await db.close(); }
}
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await checkFooterSettings();
