import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { PGlite } from '@electric-sql/pglite';

const migration = '0023_single_language_resume_contract.sql';
const owner = '10000000-0000-4000-8000-000000000001';
const outsider = '10000000-0000-4000-8000-000000000002';
const cv = (summary) => ({ summary, experience: [], education: [], skills: [] });
const empty = cv('');
const education = [{ qualification: 'Degree', institution: 'Fixture University', start: '', end: '2021-07' }];
const pt = { ...cv('Rascunho privado em português'), education };
const en = cv('Private draft in English');
const release = { pt: { ...cv('Publicação histórica'), education }, en: { ...cv('Historical publication'), education } };
const draftWithMissingStart = { ...pt, experience: [{ role: 'Original role', organization: 'Original org', highlights: [] }] };
const placeholder = { ...empty, experience: [{ role: '', organization: '', start: '', highlights: [] }] };

// Deliberately send individual statements, not one implicit transaction.
export function splitResumeStatements(sql) {
  const statements = [];
  let start = 0;
  const tokens = /--[^\n]*|\/\*[\s\S]*?\*\/|'(?:''|[^'])*'|"(?:""|[^"])*"|\$([A-Za-z_][A-Za-z_0-9]*)?\$[\s\S]*?\$\1\$|;/g;
  for (const token of sql.matchAll(tokens)) {
    if (token[0] !== ';') continue;
    statements.push(sql.slice(start, token.index + 1));
    start = token.index + 1;
  }
  assert.equal(sql.slice(start).trim(), '');
  return statements;
}

export async function checkSingleLanguageResume() {
  for (const fixture of [
    { name: 'recorded meaningful language', source: 'pt', drafts: { pt, en }, locale: 'pt', content: pt, hasRelease: true },
    { name: 'legacy v1 optional start date preserves recorded language', source: 'pt',
      drafts: { pt: draftWithMissingStart, en }, locale: 'pt',
      content: { ...draftWithMissingStart, experience: [{ ...draftWithMissingStart.experience[0], start: '' }] } },
    { name: 'blank scaffold does not displace alternate', source: 'en', drafts: { pt, en: placeholder }, locale: 'pt', content: pt },
    { name: 'empty CV defaults to EN', source: 'pt', drafts: { pt: placeholder, en: empty }, locale: 'en', content: empty },
    { name: 'fresh database needs no provisioned owner', locale: 'en', content: empty },
  ]) {
    const db = new PGlite();
    try {
      const value = async (sql, params = []) => (await db.query(sql, params)).rows[0]?.value;
      const auth = (user = owner) => db.exec(`reset role; set role authenticated; set "request.jwt.claim.sub" = '${user}'`);
      const op = (action, revision = null, content = null, token = null) => value(
        'select public.change_resume_v4($1,$2,$3,$4) as value', [action, revision, content, token]);
      await db.exec(`
        create role anon; create role authenticated; create role service_role bypassrls;
        create schema auth;
        create function auth.uid() returns uuid language sql stable
          as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
        grant usage on schema auth to anon, authenticated, service_role;
        alter default privileges in schema public grant all on tables to service_role;
      `);
      for (const file of readdirSync('supabase/migrations').filter((name) => /^00(?:0[1-9]|1[0-9]|2[01])_.*\.sql$/.test(name)).sort()) {
        await db.exec(readFileSync('supabase/migrations/' + file, 'utf8'));
      }
      if (fixture.drafts) {
        await db.query('insert into public.owners(user_id) values ($1)', [owner]);
        await db.query('update public.resume_draft set content=$1,source_locale=$2,revision=7', [fixture.drafts, fixture.source]);
      }
      if (fixture.hasRelease) {
        await db.query(`insert into public.resume_release(content,source_revision,portuguese_revision,published_at,source_locale)
          values($1,7,1,'2026-12-01T00:00:00Z','pt')`, [release]);
      }
      const before = await value('select to_jsonb(r) as value from public.resume_release r');
      const legacy = await value('select content as value from public.resume_draft');
      const sql = readdirSync('supabase/migrations').includes(migration) ? readFileSync('supabase/migrations/' + migration, 'utf8') : '';
      if (sql) {
        const statements = splitResumeStatements(sql);
        if (fixture.hasRelease) {
          // Inject a failure after every schema/data/RPC mutation but before commit.
          for (const statement of statements.slice(0, -1)) await db.exec(statement);
          await assert.rejects(db.exec('select 1/0'), /division by zero/);
          await db.exec('rollback');
          assert.equal(await value("select to_jsonb(d) ? 'canonical_content' as value from public.resume_draft d"), false);
          assert.equal(await value("select has_function_privilege('authenticated','public.change_resume_v3(text,integer,jsonb,text,timestamptz)','EXECUTE') as value"), true);
          assert.deepEqual(await value('select content as value from public.resume_draft'), legacy);
        }
        for (const statement of statements) await db.exec(statement);
      }
      assert.deepEqual(await value('select to_jsonb(r) as value from public.resume_release r'), before, fixture.name);
      assert.deepEqual(await value('select content as value from public.resume_draft'), legacy, fixture.name);
      if (!fixture.drafts) await db.query('insert into public.owners(user_id) values ($1)', [owner]);
      await auth(outsider);
      await assert.rejects(op('status'), /UNAUTHORIZED/);
      await db.exec('reset role; set role anon');
      await assert.rejects(op('status'), /permission denied/);
      await auth();
      assert.equal(await value("select has_function_privilege('authenticated','public.initialize_canonical_resume_draft()','EXECUTE') as value"), false);
      await assert.rejects(db.query("select public.change_resume_v3('status')"), /permission denied/);
      await assert.rejects(db.query("select public.change_resume_v3('choose_language',7,null,'en')"), /permission denied/);
      await assert.rejects(db.query("select public.change_resume_v3('save',7,$1,'pt')", [pt]), /permission denied/);
      const status = await op('status');
      assert.equal(status.sourceLocale, fixture.locale, fixture.name);
      assert.deepEqual(status.content, fixture.content, fixture.name);
      assert.ok(!Object.hasOwn(status, 'alternate'));
      assert.deepEqual(status.legacyDrafts, legacy, fixture.name);
      await assert.rejects(op('choose_language', status.revision), /INVALID_ACTION/);

      if (fixture.hasRelease) {
        const edit = { ...status.content, summary: 'Edited original' };
        const saved = await op('save', status.revision, edit);
        assert.deepEqual(saved.legacyDrafts, legacy);
        assert.deepEqual(saved.release.content, release, 'draft save must not publish');
        await assert.rejects(op('save', status.revision, pt), /STALE/);
        await assert.rejects(op('save', saved.revision, { pt, en }), /INVALID_RESUME/);
        await assert.rejects(op('discard', status.revision), /STALE/);
        await assert.rejects(op('publish', status.revision), /STALE/);
        const published = await op('publish', saved.revision);
        assert.deepEqual(published.release.content, { pt: edit });
        assert.equal(published.release.canonicalOnly, true);
        assert.deepEqual(published.history.map(({ content }) => content.summary).sort(),
          Object.values(release).map(({ summary }) => summary).sort());
        assert.deepEqual((await op('publish', saved.revision)).release, published.release);
        await assert.rejects(op('withdraw', status.release.revision, null, status.release.publishedAt), /STALE/);
        await assert.rejects(op('withdraw', published.release.revision, null, status.release.publishedAt), /STALE/);
        const discarded = await op('discard', saved.revision);
        assert.deepEqual(discarded.content, empty);
        assert.ok(discarded.history.some((item) => item.content.summary === edit.summary));
        assert.deepEqual(discarded.release, published.release);
        await op('withdraw', published.release.revision, null, published.release.publishedAt);
        await db.exec('reset role; set role anon');
        assert.equal(await value('select content as value from public.resume_release'), undefined);
        await assert.rejects(db.query('select * from public.resume_draft'), /permission denied/);
      }
      console.log(`pass: single-language CV (${fixture.name})`);
    } finally {
      await db.close();
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await checkSingleLanguageResume();
