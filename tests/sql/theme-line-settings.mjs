import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { PGlite } from '@electric-sql/pglite';

export async function checkThemeLineSettings() {
  const db = new PGlite();
  const owner = '11111111-1111-4111-8111-111111111111';
  const other = '22222222-2222-4222-8222-222222222222';
  const role = (name, id = '') => db.exec(`reset role; set role ${name}; set "request.jwt.claim.sub" = '${id}'`);
  const row = async (sql, params = []) => (await db.query(sql, params)).rows[0]?.value;
  const read = (version = 'v6') => row(`select public.read_settings_section_${version}('identity') as value`);
  const save = (rev, content, shared, version = 'v6') =>
    row(`select public.save_settings_section_${version}('identity',$1,$2,$3) as value`, [rev, content, shared]);
  try {
    await db.exec(`create role anon; create role authenticated; create role service_role bypassrls; create schema auth;
      create function auth.uid() returns uuid language sql stable as $uid$
        select nullif(current_setting('request.jwt.claim.sub', true),'')::uuid $uid$;
      grant usage on schema auth to anon, authenticated, service_role;`);
    for (const file of readdirSync('supabase/migrations').sort().filter(f => f.endsWith('.sql') && f < '0035')) {
      await db.exec(readFileSync('supabase/migrations/' + file, 'utf8'));
    }
    await db.query('insert into public.owners(user_id) values($1)', [owner]);
    await db.exec(`insert into public.site_settings(singleton,site_title,browser_title,footer_text,
      identity_canonical,identity_source_locale,identity_revision)
      values(true,'My blog','My browser','Custom footer','{"slogan":"Existing slogan"}','pt',8)`);
    if (!process.argv.includes('--before-migration')) {
      await db.exec(readFileSync('supabase/migrations/0035_theme_line_settings.sql', 'utf8'));
    }
    await role('authenticated', owner);
    const start = await read();
    assert.equal(start.revision, 8);
    assert.equal(start.shared.theme_line, 'Engenharia de software / Inteligência artificial');
    assert.equal(start.shared.footer_text, 'Custom footer');
    assert.deepEqual(start.content, { slogan: 'Existing slogan' });
    for (const theme_line of ['a'.repeat(161), 'line\nbreak', null]) {
      await assert.rejects(save(8, start.content, { ...start.shared, theme_line }), /INVALID_SETTINGS/);
    }
    const updated = await save(8, start.content, { ...start.shared, theme_line: '  My topic  ' });
    assert.equal(updated.revision, 9);
    assert.equal(updated.shared.theme_line, 'My topic');
    assert.deepEqual(await save(8, start.content, { ...start.shared, theme_line: 'My topic' }), updated);
    await assert.rejects(save(8, start.content, {...start.shared, theme_line: 'stale'}), { code: 'PT409' });
    await db.exec('reset role');
    const archived = await row("select snapshot->'shared'->>'theme_line' as value from public.settings_translation_history where section='identity'");
    assert.equal(archived, start.shared.theme_line);
    await role('authenticated', owner);
    const legacy = await read('v5');
    assert.equal(legacy.shared.theme_line, undefined);
    await save(9, { slogan: 'Older client still works' }, legacy.shared, 'v5');
    assert.equal((await read()).shared.theme_line, 'My topic');
    const hidden = await save(10, { slogan: 'Updated slogan' }, { ...updated.shared, theme_line: '  ' });
    assert.equal(hidden.shared.theme_line, '');
    assert.equal(hidden.shared.footer_text, 'Custom footer');
    await role('anon');
    assert.equal(await row('select theme_line as value from public.site_settings where singleton'), '');
    await assert.rejects(save(11, start.content, start.shared), { code: '42501' });
    await assert.rejects(db.exec("update public.site_settings set theme_line='forbidden'"), { code: '42501' });
    await role('authenticated', other);
    await assert.rejects(read(), /UNAUTHORIZED/);
    await assert.rejects(save(11, start.content, start.shared), /UNAUTHORIZED/);
    await db.exec('reset role; delete from public.site_settings where singleton');
    await role('authenticated', owner);
    assert.equal((await read()).shared.theme_line, '');
    console.log('PASS theme line: seed, empty fresh install, edit/hide, stable slogan/footer, replay, ACL and v5 compatibility');
  } finally { await db.close(); }
}
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await checkThemeLineSettings();
