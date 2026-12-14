import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

export async function checkBilingualRestore(db, owner) {
  const guard = readFileSync('scripts/restore-guard.sql', 'utf8');
  const cleanupPath = 'scripts/restore-cleanup.sql';
  const backup = readFileSync('scripts/backup.ps1', 'utf8');
  assert.match(backup, /editorial-archive-tables\.txt/, 'backup must share the verified allowlist');
  const tables = readFileSync('scripts/editorial-archive-tables.txt', 'utf8').trim().split(/\r?\n/);
  assert.deepEqual(tables, [
    'articles', 'article_revisions', 'article_heads', 'publication_approvals', 'publications', 'site_settings',
    'article_pair_reviews', 'content_translation_requests', 'resume_draft', 'resume_release',
    'resume_translation_history', 'settings_drafts', 'settings_translation_history',
  ]);
  await db.query("select set_config('readline.restore_owner', $1, false)", [owner]);
  await db.query("select set_config('readline.restore_format', 'bilingual', false)");
  await db.exec('begin');
  try {
    // A fresh singleton seed may be replaced by COPY, not discarded from a used database.
    await db.exec(guard);
    assert.equal((await db.query('select count(*)::int as n from public.resume_draft')).rows[0].n, 0);
  } finally {
    await db.exec('rollback');
  }
  await db.exec('begin');
  try {
    await db.exec('update public.resume_draft set revision=1');
    await assert.rejects(db.exec(guard), /non-pristine résumé draft/);
  } finally {
    await db.exec('rollback');
  }
  await db.exec('begin');
  try {
    await db.query("select set_config('readline.restore_owner','00000000-0000-4000-8000-000000000009',true)");
    await assert.rejects(db.exec(guard), /archive owner UUID/);
  } finally {
    await db.exec('rollback');
  }
  const pending = '00000000-0000-4000-8000-000000000007';
  const finished = '00000000-0000-4000-8000-000000000008';
  const pendingProfile = '00000000-0000-4000-8000-000000000010';
  await db.exec('begin');
  try {
    await db.exec(guard);
    // Simulate data-only COPY into the empty guarded target with these synthetic rows.
    await db.query(`insert into public.content_translation_requests(id,owner_id,subject,source_locale,source_version,expected_draft_revision,source,result)
      values ($1,$3,'resume','pt',0,0,public.empty_resume()->'pt',null),
             ($2,$3,'identity','en',1,0,'{"slogan":"Original"}','{"slogan":"Tradução"}'),
             ($4,$3,'profile','pt',0,0,'{"title":"Perfil","bio":""}',null)`, [pending, finished, owner, pendingProfile]);
    await db.query('insert into public.resume_draft(active_request_id) values ($1)', [pending]);
    await db.query(`insert into public.settings_drafts(owner_id,section,localized,shared,published_localized,published_shared,source_locale,
      source_version,translation_source_version,active_request_id) values
      ($1,'identity','{"pt":{"slogan":"Público"},"en":{"slogan":"Original"}}','{"site_title":"Fixture","browser_title":"Fixture"}',
        '{"pt":{"slogan":"Público"},"en":{"slogan":"Public"}}','{"site_title":"Fixture","browser_title":"Fixture"}','en',1,null,$2),
      ($1,'profile','{"pt":{"title":"Perfil","bio":""},"en":{"title":"Profile","bio":""}}','{"github_url":"","linkedin_url":""}',
        '{}','{}','pt',0,null,$3)`, [owner, finished, pendingProfile]);
    await db.exec(readFileSync(cleanupPath, 'utf8'));
    assert.deepEqual((await db.query('select active_request_id from public.resume_draft')).rows, [{ active_request_id: null }]);
    assert.deepEqual((await db.query('select result from public.content_translation_requests')).rows, [{ result: { slogan: 'Tradução' } }]);
    assert.deepEqual((await db.query('select active_request_id,source_locale from public.settings_drafts order by section')).rows,
      [{ active_request_id: finished, source_locale: 'en' }, { active_request_id: null, source_locale: 'pt' }]);
    await db.query("select set_config('request.jwt.claim.sub',$1,true)", [owner]);
    await db.exec('set local role authenticated');
    const { rows: [status] } = await db.query("select public.change_settings_draft('identity','status',0) as value");
    assert.deepEqual(status.value.preparedCandidate, { slogan: 'Tradução' }, 'restored candidate is visible through the owner RPC');
    const { rows: [applied] } = await db.query("select public.change_settings_draft('identity','apply_candidate',0,null,null,$1) as value", [finished]);
    assert.deepEqual(applied.value.localized.pt, { slogan: 'Tradução' });
    assert.equal(applied.value.reviewed, false);
    assert.equal(applied.value.isPublished, false);
    await db.exec('reset role');
    assert.equal((await db.query('select count(*)::int as n from public.jobs')).rows[0].n, 0);
  } finally {
    await db.exec('rollback');
  }
  console.log('PASS: restore SQL guards preserve pristine target/owner, retain ready results and clear pending links without jobs');
}
