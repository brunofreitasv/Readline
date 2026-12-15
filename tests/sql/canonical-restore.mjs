import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const guard = readFileSync('scripts/restore-guard.sql', 'utf8');
const cleanup = readFileSync('scripts/restore-cleanup.sql', 'utf8');

export async function checkCanonicalRestore(db, { owner, other }) {
  const article = '10000000-0000-4000-8000-000000000001';
  const original = '10000000-0000-4000-8000-000000000002';
  const edition = '10000000-0000-4000-8000-000000000003';
  const date = '2026-01-01T00:00:00Z';
  const archived = { locale: 'en', slug: 'old-live-url', title: 'Old exact title', body: '\n Exact old public body \n', tags: ['legacy'], published_at: date };
  const rows = async (query, args) => (await db.query(query, args)).rows;
  for (const kind of ['legacy-pair', 'canonical-live', 'canonical-withdrawn', 'pristine-pre-0020']) {
    await db.exec('begin');
    try {
      await db.query('insert into public.owners(user_id) values ($1)', [owner]);
      await db.query("select set_config('readline.restore_owner',$1,true),set_config('readline.restore_format',$2,true)", [
        owner, kind === 'pristine-pre-0020' ? 'bilingual' : 'published-editions',
      ]);
      await db.exec(guard);
      if (kind === 'pristine-pre-0020') {
        await db.exec("insert into public.resume_draft(source_locale) values('pt')");
        await db.exec(cleanup);
        assert.deepEqual(await rows("select source_locale,content=public.empty_resume() as empty,revision from public.resume_draft"),
          [{ source_locale: 'en', empty: true, revision: 0 }]);
        continue;
      }
      const withdrawn = kind === 'canonical-withdrawn';
      // Simulate data-only COPY, including content that deliberately differs from the draft.
      await db.query('insert into public.articles(id,owner_id) values ($1,$2)', [article, owner]);
      await db.query(`insert into public.article_revisions(id,article_id,locale,slug,title,body,hash,source_revision_id)
        values ($1,$2,'pt','draft-pt','Private Draft','Private content',$3,null)`, [original, article, 'a'.repeat(64)]);
      await db.query(`insert into public.article_revisions(id,article_id,locale,slug,title,body,hash,source_revision_id)
        values ($1,$3,'en','draft-en','Old English draft','Private content',$4,$2)`, [edition, original, article, 'b'.repeat(64)]);
      await db.query(`insert into public.publications(id,revision_id,article_id,locale,slug,title,body,tags,hash,source_revision_id,
        published_at,withdrawn_at,edition_kind,translation_source_published_at)
        values ($1,$1,$3,'pt','original-live','Live original','Published Markdown',array['one'],$4,null,$6,null,'legacy',null),
          ($2,$2,$3,'en','current-edition','English live snapshot','Published translation',array['one'],$5,$1,$6,$7,
           'ai_translation',$6)`,
        [original, edition, article, 'a'.repeat(64), 'b'.repeat(64), date, withdrawn ? date : null]);
      await db.query('insert into public.article_edition_archive(article_id,snapshot) values ($1,$2)', [article, archived]);
      const cv = (summary) => ({ summary, experience: [], education: [], skills: [] });
      const canonical = kind !== 'legacy-pair';
      const release = canonical ? { en: cv('Canonical résumé') } : { pt: cv('Legado'), en: cv('Legacy CV') };
      await db.query(`insert into public.resume_release(singleton,content,source_revision,portuguese_revision,source_version,source_locale,
        published_at,withdrawn_at,canonical_only) values(true,$1,4,1,3,$2,$3,$4,$5)`, [
        release, canonical ? 'en' : 'pt', date, withdrawn ? date : null, canonical,
      ]);
      await db.query(`insert into public.resume_draft(content,source_locale) values($1,'pt')`, [
        { pt: cv('Private substantive PT draft'), en: cv('Private alternate draft') },
      ]);
      await db.query(`insert into public.site_settings(singleton,title_pt,title_en,identity_source_locale,identity_canonical)
        values(true,'Perfil antigo','Legacy profile','en','{"slogan":"Exact canonical slogan"}')`);
      await db.query(`insert into public.content_translation_requests(owner_id,subject,source_locale,source_version,expected_draft_revision,source,result)
        values($1,'resume','pt',0,0,$2,null),($1,'profile','pt',0,0,'{"title":"Perfil","bio":""}', '{"title":"Profile","bio":"Recovered"}')`,
        [owner, cv('Private substantive PT draft')]);
      const snapshotQueries = [
        'select to_jsonb(p) as snapshot from public.publications p order by locale',
        'select to_jsonb(r) as snapshot from public.resume_release r',
        'select to_jsonb(d) as snapshot from public.resume_draft d',
        'select to_jsonb(s) as snapshot from public.site_settings s',
        'select snapshot from public.article_edition_archive',
      ];
      const before = [];
      for (const query of snapshotQueries) before.push(await rows(query));
      await db.exec(cleanup);
      for (const [index, query] of snapshotQueries.entries()) assert.deepEqual(await rows(query), before[index]);
      assert.deepEqual(await rows('select subject,result,invalidated_at is not null as retired from public.content_translation_requests'),
        [{ subject: 'profile', result: { title: 'Profile', bio: 'Recovered' }, retired: true }]);
      assert.deepEqual(await rows('select id from public.jobs'), []);
      await db.exec("set local role anon; set local \"request.jwt.claim.sub\" = ''");
      assert.deepEqual(await rows('select slug from public.publications order by locale'),
        withdrawn ? [{ slug: 'original-live' }] : [{ slug: 'current-edition' }, { slug: 'original-live' }]);
      assert.deepEqual(await rows('select content from public.resume_release'), withdrawn ? [] : [{ content: release }]);
      for (const table of ['article_edition_archive', 'content_translation_requests']) {
        await db.exec('savepoint private_read');
        await assert.rejects(db.query(`select * from public.${table}`), { code: '42501' });
        await db.exec('rollback to savepoint private_read');
      }
      await db.query("select set_config('request.jwt.claim.sub',$1,true)", [other]);
      await db.exec('set local role authenticated');
      assert.deepEqual(await rows('select snapshot from public.article_edition_archive'), []);
      assert.deepEqual(await rows('select result from public.content_translation_requests'), []);
      await db.query("select set_config('request.jwt.claim.sub',$1,true)", [owner]);
      assert.deepEqual(await rows('select snapshot from public.article_edition_archive'), [{ snapshot: archived }]);
    } finally {
      await db.exec('rollback');
    }
  }
  console.log('PASS: latest portable restore preserves exact public/withdrawn/private snapshots, ACLs and the PT seed upgrade');
}
