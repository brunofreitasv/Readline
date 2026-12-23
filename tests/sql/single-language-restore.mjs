import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const guard = readFileSync('scripts/restore-guard.sql','utf8');
const cleanup = readFileSync('scripts/restore-cleanup.sql','utf8');
const canonical = readFileSync('scripts/restore-canonical.sql','utf8');
const cv = summary => ({summary,experience:[],education:[],skills:[]});

// Exercise the same SQL scripts and marker passed by restore.ps1, using
// synthetic COPY-equivalent data in a clean schema. Not a native pg_restore.
export async function checkSingleLanguageRestore(db, owner) {
  const begin = async marker => {
    await db.exec('begin');
    await db.query('insert into public.owners(user_id) values($1)',[owner]);
    await db.query("select set_config('readline.restore_owner',$1,true),set_config('readline.restore_format','published-editions',true),set_config('readline.restore_canonical_resume',$2,true)",[owner,marker]);
  };
  const resume = async () => (await db.query('select source_locale,canonical_content,content,revision from public.resume_draft')).rows[0];
  await begin('false');
  try {
    await db.exec(guard);
    await db.query("insert into public.resume_draft(content,source_locale,revision) values($1,'en',9)",[{pt:cv('Legacy PT'),en:cv('Legacy English original')}]);
    await db.exec(`insert into public.site_settings(singleton,slogan_pt,slogan_en,title_pt,title_en,bio_en)
      values(true,'Engenharia na fronteira.','Custom legacy EN slogan','Caderno técnico','Custom legacy EN profile','Custom legacy EN bio')`);
    await db.query("insert into public.resume_release(content,source_revision,portuguese_revision,source_version,source_locale,published_at,withdrawn_at,canonical_only) values($1,3,1,3,'en','2026-01-01Z','2026-01-02Z',false)",[{pt:cv('Frozen PT'),en:cv('Frozen English')}]);
    const frozen=(await db.query('select to_jsonb(r) value from public.resume_release r')).rows[0].value;
    await db.exec(cleanup);
    await db.exec(canonical);
    assert.deepEqual(await resume(),{source_locale:'en',canonical_content:cv('Legacy English original'),content:{pt:cv('Legacy PT'),en:cv('Legacy English original')},revision:9});
    assert.deepEqual((await db.query('select to_jsonb(r) value from public.resume_release r')).rows[0].value,frozen);
    const settings=(await db.query('select identity_source_locale,identity_canonical,profile_source_locale,profile_canonical from public.site_settings')).rows[0];
    assert.deepEqual(settings,{identity_source_locale:'en',identity_canonical:{slogan:'Custom legacy EN slogan'},profile_source_locale:'en',profile_canonical:{title:'Custom legacy EN profile',bio:'Custom legacy EN bio'}});
    assert.equal((await db.query('select count(*)::int n from public.jobs')).rows[0].n,0);
  } finally {await db.exec('rollback');}
  await begin('true');
  try {
    await db.exec(guard);
    await db.query("insert into public.resume_draft(content,source_locale,canonical_content,revision) values($1,'en',$2,12)",[{pt:cv('Old PT'),en:cv('Old English')},cv('Latest editable CV')]);
    await db.exec("insert into public.site_settings(singleton,identity_source_locale,identity_canonical) values(true,'en','{\"slogan\":\"Saved canonical text\"}')");
    const before=await resume();
    const settings=(await db.query('select to_jsonb(s) value from public.site_settings s')).rows[0].value;
    await db.exec(cleanup);
    await db.exec(canonical);
    assert.deepEqual(await resume(),before);
    assert.deepEqual((await db.query('select to_jsonb(s) value from public.site_settings s')).rows[0].value,settings,'modern untouched profile must stay untouched');
  } finally {await db.exec('rollback');}
  await begin('false');
  try {
    await db.exec(guard);
    await db.exec("insert into public.resume_draft(source_locale) values('pt')");
    await db.exec(cleanup);
    await db.exec(canonical);
    assert.deepEqual(await resume(),{source_locale:'en',canonical_content:cv(''),content:{pt:cv(''),en:cv('')},revision:0});
  } finally {await db.exec('rollback');}
  await begin('true');
  try {
    await db.query('update public.resume_draft set canonical_content=$1 where singleton',[cv('Do not overwrite')]);
    await assert.rejects(db.exec(guard),/non-pristine résumé draft/);
  } finally {await db.exec('rollback');}
  await begin('true');
  try {
    const ownerRole = async () => {
      await db.exec('set local role authenticated');
      await db.query("select set_config('request.jwt.claim.sub',$1,true)",[owner]);
    };
    await db.exec(guard);
    await ownerRole();
    const hash = 'a'.repeat(64);
    const revision = (await db.query("select public.save_article_revision_v2(null,'pt','Restored','restored','Public snapshot',array[]::text[],$1,null,null) id",[hash])).rows[0].id;
    await db.exec('reset role');
    await db.query(`insert into public.publications(article_id,revision_id,locale,title,slug,body,tags,hash)
      select article_id,id,locale,title,slug,body,tags,hash from public.article_revisions where id=$1`,[revision]);
    await db.exec(cleanup);
    await db.exec(canonical);
    for (const table of ['publication_outbox','jobs','buffer_settings','buffer_channels','buffer_destinations']) {
      assert.equal((await db.query(`select count(*)::int n from public.${table}`)).rows[0].n,0,
        `content-only restore cannot populate ${table}`);
    }
    assert.equal((await db.query('select body from public.publications')).rows[0].body,'Public snapshot');
    await ownerRole();
    await db.query("select public.unpublish_article(article_id,'pt') from public.article_revisions where id=$1",[revision]);
    const [{article_id: articleId, lifecycle, requirements}] = (await db.query(
      'select article_id, public.owner_publication_lifecycle(article_id) lifecycle, public.owner_publication_requirements(id) requirements from public.article_revisions where id=$1',
      [revision])).rows;
    await db.exec('set local role service_role');
    const [{effects}] = (await db.query('select public.owner_publication_effects($1,$2,null) effects',[owner,articleId])).rows;
    const [{attestation}] = (await db.query('select public.attest_publication_effects($1,$2,$3,null) attestation',[owner,revision,effects.token])).rows;
    await ownerRole();
    await db.query("select public.approve_and_publish_review_v5($1,$2,$3,null,null,$4,false,$5,$6,$7)",
      [revision,hash,[],lifecycle.lifecycleToken,requirements.token,effects.token,attestation]);
    await db.exec('reset role; savepoint expected_cleanup_failure');
    await assert.rejects(db.exec(cleanup),/Restore must not enqueue publication events/);
  } finally {await db.exec('rollback');}
  await begin('true');
  try {
    // Outbox records intentionally have no mutable foreign-key dependency.
    // Even an otherwise-empty target can have delivery state from another cutoff.
    await db.exec(`insert into public.publication_outbox(event_id,article_id,publication_id,revision_id,publication_version,published_at,slug,snapshot)
      values(gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),17,now(),'older-event','{}')`);
    await db.exec('savepoint before_restore_guard');
    await assert.rejects(db.exec(guard),/Restore needs an empty target: public.publication_outbox/);
    await db.exec('rollback to savepoint before_restore_guard');
    assert.equal((await db.query('select publication_version::int version from public.publication_outbox')).rows[0].version,17);
  } finally {await db.exec('rollback');}
  await begin('true');
  try {
    // Even disabled discovery carries identity/selection from another cutoff.
    await db.query("insert into public.buffer_settings(owner_id,account_id,organization_id) values($1,'account','org')",[owner]);
    await db.exec('savepoint before_restore_guard');
    await assert.rejects(db.exec(guard),/Restore needs an empty target: public.buffer_settings/);
    await db.exec('rollback to savepoint before_restore_guard');
    assert.equal((await db.query('select account_id from public.buffer_settings')).rows[0].account_id,'account');
  } finally {await db.exec('rollback');}
  await begin('true');
  try {
    await db.exec(guard);
    await db.query('insert into public.buffer_settings(owner_id) values($1)',[owner]);
    await assert.rejects(db.exec(cleanup),/Restore must not import Buffer distribution state/);
  } finally {await db.exec('rollback');}
  // Both the exporter and importer construct their allowlists from these manifests.
  const archiveTables = ['editorial-archive-tables','published-edition-archive-tables']
    .flatMap(name => readFileSync(`scripts/${name}.txt`,'utf8').trim().split(/\s+/));
  assert.ok(archiveTables.every(name => !/buffer|publication_outbox|jobs|review_findings|reservations|vault|linkedin|channel/.test(name)));
  console.log('PASS: actual restore SQL scripts preserve old/new canonical CV and settings, frozen withdrawn release, pristine seed, event watermark and Buffer no-replay fence');
}
