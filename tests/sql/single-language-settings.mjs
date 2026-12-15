import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { PGlite } from '@electric-sql/pglite';

const owner = '11111111-1111-4111-8111-111111111111';
const other = '22222222-2222-4222-8222-222222222222';
const beforeMigration = '0021_single_language_settings.sql';
const migration = '0022_single_language_settings_contract.sql';
const row = async (db, sql, params = []) => (await db.query(sql, params)).rows[0]?.value;
const live = (db) => row(db, 'select to_jsonb(s) as value from public.site_settings s');
const read = (db, section) => row(db, 'select public.read_settings_section_v4($1) as value', [section]);
const save = (db, section, revision, content, shared) => row(db,
  'select public.save_settings_section_v4($1,$2,$3,$4) as value', [section, revision, content, shared]);
const role = (db, name, id = '') => db.exec(`reset role; set role ${name}; set "request.jwt.claim.sub" = '${id}'`);
const load = (file) => readFileSync(`supabase/migrations/${file}`, 'utf8');
const privateProfile = { pt: { title: 'Nome privado', bio: 'Segredo privado' }, en: { title: 'Private title', bio: 'Private body' } };
const privateShared = { github_url: 'https://github.com/private-fixture', linkedin_url: '' };
const publicProfile = { pt: { title: 'Perfil publicado', bio: 'Bio publicada' }, en: { title: 'Published profile', bio: 'Published bio' } };
const identityContent = { slogan: 'Existing English original' };
const identityShared = { site_title: 'Public title', browser_title: 'Public browser title' };
const profileShared = { github_url: 'https://github.com/published-fixture', linkedin_url: '' };

export async function checkSingleLanguageSettings() {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon; create role authenticated; create role service_role bypassrls;
      create schema auth;
      create function auth.uid() returns uuid language sql stable as $uid$
        select nullif(current_setting('request.jwt.claim.sub', true),'')::uuid
      $uid$;
      grant usage on schema auth to anon, authenticated, service_role;
      alter default privileges in schema public grant all on tables to service_role;
    `);
    for (const file of readdirSync('supabase/migrations').sort().filter((file) => file.endsWith('.sql') && file <= beforeMigration)) {
      await db.exec(load(file));
    }
    await db.query('insert into public.owners(user_id) values($1)', [owner]);
    await db.query(`insert into public.site_settings(singleton,title_pt,bio_pt,title_en,bio_en,slogan_pt,slogan_en,
      github_url,site_title,browser_title,identity_source_locale,identity_canonical,identity_revision)
      values(true,$1,$2,$3,$4,'Slogan antigo','Legacy slogan',$5,$6,$7,'en',$8,4)`,
      [publicProfile.pt.title,publicProfile.pt.bio,publicProfile.en.title,publicProfile.en.bio,profileShared.github_url,
        identityShared.site_title,identityShared.browser_title,identityContent]);
    await db.query(`insert into public.settings_drafts(owner_id,section,source_locale,revision,localized,shared,published_localized,published_shared)
      values($1,'profile','en',5,$2,$3,$4,$5)`, [owner,privateProfile,privateShared,publicProfile,profileShared]);
    const originalPublic = await live(db);
    const legacyDraft = await row(db, 'select to_jsonb(d) as value from public.settings_drafts d');
    const old = (locale) => db.query("select public.save_settings_section_v3('profile',0,$1,$2,$3)",
      [locale, privateProfile.en, privateShared]);
    const oldBlocked = () => assert.rejects(old('en'), { code: '42501' });

    // RED mode leaves the database at 0021: the obsolete locale-switch write privilege is still present.
    if (process.argv.includes('--before-migration')) {
      await role(db, 'authenticated', owner);
      await oldBlocked();
      return;
    }

    const tokens = /--[^\n]*|\/\*[\s\S]*?\*\/|'(?:''|[^'])*'|"(?:""|[^"])*"|\$([A-Za-z_][A-Za-z_0-9]*)?\$[\s\S]*?\$\1\$|;/g;
    const sql = load(migration);
    const statements = [];
    let start = 0;
    for (const token of sql.matchAll(tokens)) {
      if (token[0] !== ';') continue;
      statements.push(sql.slice(start, token.index + 1));
      start = token.index + 1;
    }
    assert.equal(sql.slice(start).trim(), '');
    // Force a mid-migration failure before COMMIT and prove all DDL/DML rolled back.
    assert.match(statements.at(-1), /commit;/i);
    for (const statement of statements.slice(0, -1)) await db.exec(statement);
    await assert.rejects(db.exec("select 1/0"), { code: '22012' });
    await db.exec('rollback');
    assert.deepEqual(await live(db), originalPublic);
    assert.equal(await row(db, "select to_regprocedure('public.read_settings_section_v4(text)') as value"), null);
    assert.equal(await row(db, "select has_function_privilege('authenticated','public.save_settings_section_v3(text,integer,text,jsonb,jsonb)','execute') as value"), true);

    // A real schema placeholder is not original PT text. The migration
    // must use customized published EN instead of the private EN draft.
    await db.exec("update public.site_settings set title_pt=default,bio_pt=default");
    for (const statement of statements) await db.exec(statement);
    assert.equal((await live(db)).profile_source_locale, 'en');
    assert.deepEqual((await live(db)).profile_canonical, publicProfile.en);
    assert.deepEqual((await live(db)).identity_canonical, identityContent,
      'previously canonical identity wins over divergent old PT/EN fields');

    // Model privileged restore of old rows using real defaults. An EN-only
    // bio is meaningful even when the title is still the stock EN title.
    await db.exec(`update public.site_settings set profile_canonical=null,profile_source_locale=null,
      title_en=default,bio_en='Edited English bio',
      identity_source_locale=null,identity_canonical=null,slogan_pt=default,slogan_en='Edited English slogan';
      select public.promote_legacy_settings_v4()`);
    const customizedEn = await live(db);
    assert.equal(customizedEn.profile_source_locale, 'en');
    assert.deepEqual(customizedEn.profile_canonical, { title: 'Technical notebook', bio: 'Edited English bio' });
    assert.equal(customizedEn.identity_source_locale, 'en');
    assert.deepEqual(customizedEn.identity_canonical, { slogan: 'Edited English slogan' });

    // When neither side was customized, prefer the Portuguese stock text.
    await db.exec(`update public.site_settings set profile_canonical=null,profile_source_locale=null,
      bio_en=default,identity_source_locale=null,identity_canonical=null,slogan_en=default;
      select public.promote_legacy_settings_v4()`);
    const defaults = await live(db);
    assert.equal(defaults.profile_source_locale, 'pt');
    assert.deepEqual(defaults.profile_canonical, { title: 'Caderno técnico', bio: '' });
    assert.equal(defaults.identity_source_locale, 'pt');
    assert.deepEqual(defaults.identity_canonical, { slogan: 'Engenharia na fronteira.' });

    // Whitespace and stock titles do not mask a customized EN title.
    await db.query(`update public.site_settings set title_pt=$1,title_en=$2,profile_canonical=null,profile_source_locale=null`,
      [' \t ',publicProfile.en.title]);
    await db.exec('select public.promote_legacy_settings_v4()');
    assert.equal((await live(db)).profile_source_locale, 'en');
    assert.deepEqual((await live(db)).profile_canonical, { title: publicProfile.en.title, bio: '' });

    // Meaningful PT takes precedence even with divergent, customized EN;
    // preserve an already canonical EN identity without republishing it.
    await db.query(`update public.site_settings set title_pt=$1,bio_pt=$2,title_en=$3,bio_en=$4,
      profile_canonical=null,profile_source_locale=null,slogan_pt=$5,slogan_en=$6,
      identity_canonical=$7,identity_source_locale='en'`,
      [publicProfile.pt.title,publicProfile.pt.bio,publicProfile.en.title,publicProfile.en.bio,
        originalPublic.slogan_pt,originalPublic.slogan_en,identityContent]);
    await db.exec('select public.promote_legacy_settings_v4()');
    const migrated = await live(db);
    assert.deepEqual(migrated, { ...originalPublic, profile_canonical: publicProfile.pt, profile_source_locale: 'pt' });
    assert.deepEqual(await row(db, 'select to_jsonb(d) as value from public.settings_drafts d'), legacyDraft);

    await role(db, 'anon');
    assert.deepEqual(await live(db), migrated);
    await assert.rejects(read(db, 'profile'), { code: '42501' });
    await assert.rejects(db.query("select public.read_settings_recovery_v4('profile')"), { code: '42501' });
    await role(db, 'authenticated', other);
    await assert.rejects(read(db, 'profile'), /UNAUTHORIZED/);
    await assert.rejects(save(db, 'profile', 0, publicProfile.pt, profileShared), /UNAUTHORIZED/);
    await assert.rejects(db.query("select public.read_settings_recovery_v4('profile')"), /UNAUTHORIZED/);
    await role(db, 'authenticated', owner);
    await oldBlocked();
    await assert.rejects(db.query("select public.change_settings_draft('profile','promote',5,null,'en')"), { code: '42501' });
    const profile = await read(db, 'profile');
    const identity = await read(db, 'identity');
    assert.deepEqual(profile, { section: 'profile', revision: 0, sourceLocale: 'pt', isPublished: true, content: publicProfile.pt, shared: profileShared });
    assert.deepEqual(identity, { section: 'identity', revision: 4, sourceLocale: 'en', isPublished: true, content: identityContent, shared: identityShared });
    assert.deepEqual((await row(db, "select public.read_settings_recovery_v4('profile') as value")).legacyDraft.localized, privateProfile);

    const content = { title: 'Novo perfil', bio: 'Novo texto' };
    const request = { ...content, title: '  Novo perfil  ' };
    await assert.rejects(save(db, 'profile', 0, { ...request, sourceLocale: 'en' }, profileShared), /INVALID_SETTINGS/);
    await assert.rejects(db.query("select public.save_settings_section_v4('profile',0,'en','{}','{}')"), { code: '42883' });
    const result = await save(db, 'profile', 0, request, profileShared);
    assert.deepEqual(result, { ...profile, revision: 1, content });
    assert.deepEqual(await read(db, 'identity'), identity);
    const recovery = () => row(db, "select public.read_settings_recovery_v4('profile') as value");
    const archive = await recovery();
    assert.deepEqual(archive.legacyPublished, publicProfile);
    assert.deepEqual(archive.history[0].snapshot, { sourceLocale: 'pt', content: publicProfile.pt, shared: profileShared });
    assert.deepEqual(await save(db, 'profile', 0, request, profileShared), result);
    assert.deepEqual(await recovery(), archive);
    await assert.rejects(save(db, 'profile', 0, {...content, bio: 'Another session'}, profileShared), { code: 'PT409' });
    const updatedIdentity = await save(db, 'identity', 4, { slogan: 'New English original' }, identityShared);
    assert.equal(updatedIdentity.revision, 5);
    assert.equal(updatedIdentity.sourceLocale, 'en');
    assert.deepEqual(await read(db, 'profile'), result);
    assert.equal((await live(db)).title_en, originalPublic.title_en);
    assert.equal((await live(db)).slogan_en, originalPublic.slogan_en);
    console.log('pass: Settings v4 statement-wise upgrade, rollback, canonical promotion, private recovery, CAS and ACLs');
  } finally { await db.close(); }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await checkSingleLanguageSettings();
