import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { PGlite } from '@electric-sql/pglite';

export async function checkUnifiedPublicArchive(db) {
  const owner = randomUUID();
  const hash = 'd'.repeat(64);
  await db.exec('reset role');
  await db.query('insert into public.owners(user_id) values ($1)', [owner]);
  const article = async (source) => (await db.query('insert into public.articles(owner_id,source_locale) values($1,$2) returning id', [owner,source])).rows[0].id;
  const row = async (id, locale, slug, tags, source = null, { draft = false, withdrawn = false, edition = 'legacy' } = {}) => {
    const columns = 'article_id,locale,slug,title,body,tags,hash,source_revision_id';
    const values = [id,locale,slug,'Needle ' + slug,'Public excerpt',tags,hash,source];
    const revision = (await db.query(`insert into public.article_revisions(${columns}) values($1,$2,$3,$4,$5,$6,$7,$8) returning id`, values)).rows[0].id;
    if (!draft) await db.query(`insert into public.publications(${columns},revision_id,edition_kind,withdrawn_at,published_at,translation_source_published_at)
      values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'2026-01-01Z',case when $10='ai_translation' then '2026-01-01Z'::timestamptz else null end)`, [...values,revision,edition,withdrawn ? '2026-01-02Z' : null]);
    return revision;
  };
  const promoted = await article('en');
  const pt = await row(promoted,'pt','arquivo-pt',['SQL','C++']);
  await row(promoted,'en','historical-en',['projeto'],pt);
  await row(await article('pt'),'en','archive-en',['SQL']);
  await row(await article('pt'),'pt','archive-other-pt',['C++','SQL']);
  await row(await article('en'),'en','en-project',['Project']);
  await row(await article('pt'),'pt','draft-secret',[],null,{ draft:true });
  await row(await article('en'),'en','withdrawn-secret',[],null,{ withdrawn:true });
  const ambiguous = await article('pt');
  await row(ambiguous,'pt','ambiguous-pt',['SQL']);
  await row(ambiguous,'en','ambiguous-en',[]);
  const orphan = await article('pt');
  const hiddenOriginal = await row(orphan,'pt','withdrawn-original',[],null,{ withdrawn:true });
  await row(orphan,'en','live-historical-edition',['SQL'],hiddenOriginal,{ edition:'ai_translation' });

  const archive = async (kind, query = '', tag = '', offset = 0, limit = 24) => (await db.query(
    'select public.read_unified_public_archive($1,$2,$3,$4,$5,true) value', [kind,query,tag,offset,limit])).rows[0].value;
  const audit = () => db.query('select * from public.audit_unified_public_archive() where article_id=$1', [ambiguous]);
  try {
    for (const role of ['anon','authenticated']) {
      await db.exec(`reset role; set role ${role}; set "request.jwt.claim.sub" = ''`);
      const all = await archive('all','needle');
      assert.deepEqual(all.items.map(({slug,locale}) => [slug,locale]).sort(), [['archive-en','en'],['archive-other-pt','pt'],['arquivo-pt','pt'],['en-project','en']]);
      assert.ok(all.items.every((item) => item.summary === 'Public excerpt' && !('body' in item) && !('article_id' in item)));
      const filtered = await archive('blog','NEEDLE','SQL');
      assert.deepEqual(filtered.items.map(({slug}) => slug).sort(), ['archive-en','archive-other-pt']);
      assert.deepEqual(filtered.topics, ['C++','SQL']);
      const a = await archive('blog','','SQL',0,1);
      const b = await archive('blog','','SQL',1,1);
      assert.equal(a.hasMore,true);
      assert.equal(b.hasMore,false);
      assert.deepEqual([a.items[0].id,b.items[0].id], filtered.items.map(({id}) => id));
      assert.equal((await archive('blog','%')).items.length,0);
      const projects = await archive('projects');
      assert.deepEqual(projects.items.map(({slug}) => slug).sort(), ['arquivo-pt','en-project']);
      assert.deepEqual(projects.topics, ['C++','Project','SQL']);
      assert.deepEqual((await archive('projects','','projeto')).items, [], 'historical tags classify the article but do not filter it');
      assert.deepEqual((await archive('projects','historical')).items, [], 'historical text is not searchable');
      assert.deepEqual((await db.query('select slug from public.publications where article_id=$1 and withdrawn_at is null order by slug',[promoted])).rows.map(({slug}) => slug), ['arquivo-pt','historical-en']);
      await assert.rejects(audit(),{code:'42501'});
    }
    await db.exec('reset role; set role service_role');
    const issues = (await audit()).rows;
    assert.equal(issues.length,1);
    assert.deepEqual(issues[0].locales,['en','pt']);
  } finally {
    await db.exec('reset role');
    await db.query('delete from public.owners where user_id=$1', [owner]);
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create role service_role bypassrls;
      create schema auth;
      create function auth.uid() returns uuid language sql stable as $$
        select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid
      $$;
      grant usage on schema auth to anon,authenticated,service_role;
      alter default privileges in schema public grant all on tables to service_role;
    `);
    for (const file of readdirSync('supabase/migrations').filter((name) => name.endsWith('.sql')).sort()) {
      await db.exec(readFileSync('supabase/migrations/' + file,'utf8'));
    }
    await checkUnifiedPublicArchive(db);
    console.log('Unified public archive: both public roles, deterministic filters/pages, frozen provenance, direct legacy URL, service-only ambiguity audit');
  } finally {
    await db.close();
  }
}
