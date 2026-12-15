import { checkBilingualRestore } from './bilingual-restore.mjs';
import { checkLegacySettingsTranslation, checkSettingsTranslation } from "./settings-translation.mjs";
import { checkLegacyResumeTranslation, checkResumeTranslation } from './resume-translation.mjs';
import assert from 'node:assert/strict';
import { checkContentTranslationJobs } from './content-translation-jobs.mjs';
import { checkArticlePreparation } from './article-preparation.mjs';
import { checkArticleDirection, checkLegacyDirectionUpgrade } from './article-direction.mjs';
import { assertLegacyBilingualPreserved, seedLegacyBilingual } from './bilingual-legacy-fixture.mjs';
import { checkProfessionalBlog } from './professional-blog.mjs';
import { checkRoleBoundaries } from './role-boundaries.mjs';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
async function initializeDb(db) {
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role bypassrls;
    create schema auth;
    create function auth.uid() returns uuid language sql stable as $uid$
      select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
    $uid$;
    grant usage on schema auth to anon, authenticated, service_role;
    alter default privileges in schema public grant all on tables to service_role;
  `);
}

const migrations = readdirSync('supabase/migrations').filter((name) => name.endsWith('.sql')).sort();
async function applyMigrations(db, files) {
  for (const file of files) {
    try { await db.exec(readFileSync('supabase/migrations/' + file, 'utf8')); }
    catch (error) { throw new Error(file + ': ' + error.message, { cause: error }); }
  }
}

const checkpoint = migrations.indexOf('0012_site_identity.sql') + 1;
assert.deepEqual(migrations.slice(0, checkpoint).map((name) => Number(name.slice(0, 4))),
  Array.from({ length: 12 }, (_, index) => index + 1));
for (const reviewedDraft of [false, true]) {
  // The legacy draft table is a singleton. Check both states in separate upgrade databases.
  const legacyDb = new PGlite();
  try {
    await initializeDb(legacyDb);
    await applyMigrations(legacyDb, migrations.slice(0, checkpoint));
    const fixture = await seedLegacyBilingual(legacyDb, { reviewedDraft });
    await applyMigrations(legacyDb, migrations.slice(checkpoint));
    await assertLegacyBilingualPreserved(legacyDb, fixture);
    await checkLegacyDirectionUpgrade(legacyDb, fixture);
    await checkLegacyResumeTranslation(legacyDb, fixture, reviewedDraft);
    await checkLegacySettingsTranslation(legacyDb, fixture);
    console.log(`pass: legacy bilingual checkpoint + ${migrations.length - checkpoint} upgrade migrations (${reviewedDraft ? 'reviewed' : 'unreviewed'} résumé draft)`);
  } finally {
    await legacyDb.close();
  }
}

const db = new PGlite();
await initializeDb(db);
await applyMigrations(db, migrations);
const owner = '00000000-0000-4000-8000-000000000001';
const other = '00000000-0000-4000-8000-000000000002';
const hash = 'a'.repeat(64);
await db.query('insert into public.owners(user_id) values ($1)', [owner]);
await checkBilingualRestore(db, owner);
await db.exec(`set role authenticated; set "request.jwt.claim.sub" = '${owner}'`);
const saved = await db.query("select public.save_article_revision_v2(null,'pt','Título','titulo','Texto',array[]::text[],$1,null,null) as id", [hash]);
const id = saved.rows[0].id;
const article = (await db.query('select article_id from public.article_revisions where id=$1', [id])).rows[0].article_id;
await db.exec("set role anon; set \"request.jwt.claim.sub\" = ''");
assert.equal((await db.query('select id from public.publications')).rows.length, 0);
await assert.rejects(db.query('select id from public.article_revisions'), /permission denied/);
await db.exec(`set role authenticated; set "request.jwt.claim.sub" = '${other}'`);
assert.equal((await db.query('select id from public.article_revisions')).rows.length, 0);
await assert.rejects(db.query('select public.approve_and_publish($1,$2)', [id, hash]), /UNAUTHORIZED/);
await db.exec(`set role authenticated; set "request.jwt.claim.sub" = '${owner}'`);
const translationJob = (await db.query("select public.prepare_article_translation($1,null)->'job' as job", [id])).rows[0].job;
await db.exec('set role service_role');
const translationLease = (await db.query('select public.claim_job() as job')).rows[0].job;
assert.equal(translationLease.id, translationJob.id);
const enHash = 'b'.repeat(64);
await db.query("select public.finish_translation_job($1,$2,'English version','titulo','English copy',array[]::text[],$3)", [translationJob.id, translationLease.lease_token, enHash]);
const enRevision = (await db.query("select id, source_pt_revision_id, source_revision_id from public.article_revisions where locale='en'")).rows[0];
assert.equal(enRevision.source_pt_revision_id, id);
assert.equal(enRevision.source_revision_id, id);
await db.exec("set role anon; set \"request.jwt.claim.sub\" = ''");
assert.deepEqual((await db.query('select locale from public.publications')).rows, []);
await db.exec(`set role authenticated; set "request.jwt.claim.sub" = '${owner}'`);
await assert.rejects(db.query('select public.confirm_article_pair($1,$2,$3,$4)', [id,enRevision.id,hash,enHash]),
  (error) => ['42501', '42883'].includes(error.code), 'owner cannot directly confirm a pair through the legacy signature');
await assert.rejects(db.query('select public.confirm_article_pair($1,$2,$3,$4,$5)', [owner,id,enRevision.id,hash,enHash]), { code: '42501' });
await assert.rejects(db.query('select public.approve_and_publish($1,$2)', [id,hash]), /REVIEW_REQUIRED/);
await db.exec("set role service_role; set \"request.jwt.claim.sub\" = ''");
await assert.rejects(db.query('select public.confirm_article_pair($1,$2,$3,$4,$5)', [other,id,enRevision.id,hash,enHash]), /UNAUTHORIZED/);
await db.query('select public.confirm_article_pair($1,$2,$3,$4,$5)', [owner,id,enRevision.id,hash,enHash]);
await db.exec(`set role authenticated; set "request.jwt.claim.sub" = '${owner}'`);
const first = await db.query('select public.approve_and_publish($1,$2) as id', [id, hash]);
const second = await db.query('select public.approve_and_publish($1,$2) as id', [id, hash]);
assert.deepEqual(first.rows, second.rows);
await db.exec("set role anon; set \"request.jwt.claim.sub\" = ''");
assert.deepEqual((await db.query('select title from public.publications')).rows, [{ title: 'Título' }]);
await db.exec(`set role authenticated; set "request.jwt.claim.sub" = '${owner}'`);
await assert.rejects(db.query('select public.soft_delete_article($1)', [article]), /WITHDRAW_ARTICLE_FIRST/);

await db.query('select public.approve_and_publish($1,$2)', [enRevision.id, enHash]);
const adapt = (await db.query("select public.enqueue_job('adaptation_linkedin',$1) as job", [id])).rows[0].job;
await db.exec('set role service_role');
const adaptLease = (await db.query('select public.claim_job() as job')).rows[0].job;
assert.equal(adaptLease.id, adapt.id);
const usage = (await db.query('select public.reserve_ai_usage($1,$2,500,1000) as id',
  [adapt.id, `${adaptLease.lease_token}:adapt`])).rows[0].id;
await db.query('select public.settle_metered_ai_usage($1,320,125,40,0)', [usage]);
const canonical = 'https://blog.example.test/pt/artigos/titulo';
const variant = (await db.query("select public.worker_create_channel_version($1,$2,'Resumo aprovado',$3,$4) as id", [adapt.id,adaptLease.lease_token,hash,canonical])).rows[0].id;
assert.equal((await db.query('select status from public.jobs where id=$1',[adapt.id])).rows[0].status,'succeeded');
await db.query("insert into public.linkedin_connections(owner_id,member_urn,encrypted_token,expires_at,scopes) values($1,'urn:li:person:test','encrypted-fixture',now()+interval '1 hour',array['w_member_social'])",[owner]);
const approve = "select public.approve_linkedin($1,$2,$3,'urn:li:person:test','https://blog.example.test','202610') as job";
const send = (await db.query(approve,[owner,variant,hash])).rows[0].job;
assert.equal((await db.query(approve,[owner,variant,hash])).rows[0].job.id,send.id);
const sendLease = (await db.query('select public.claim_job() as job')).rows[0].job;
assert.equal(sendLease.id,send.id);
const payload = (await db.query("select public.begin_linkedin_send($1,$2,'https://blog.example.test') as payload",[send.id,sendLease.lease_token])).rows[0].payload;
assert.equal(payload.commentary,'Resumo aprovado\n\n'+canonical);
await db.query("update public.jobs set lease_until=now()-interval '1 second' where id=$1",[send.id]);
assert.equal((await db.query('select public.claim_job() as job')).rows[0].job,null);
assert.equal((await db.query('select status from public.jobs where id=$1',[send.id])).rows[0].status,'uncertain');
await db.exec(`set role authenticated; set "request.jwt.claim.sub" = '${owner}'`);
const metrics = (await db.query('select public.get_studio_metrics() as value')).rows[0].value;
assert.deepEqual(metrics.costs, {
  settled: 320, reserved: 0, uncertain: 0, inputTokens: 125, outputTokens: 40, searchRequests: 0, meteredResponses: 1,
});
assert.deepEqual(metrics.costByKind, [{ kind: 'adaptation_linkedin', microusd: 320 }]);
assert.deepEqual(metrics.editorial, { articles: 1, drafts: 0, publishedPt: 1, publishedEn: 1 });
assert.equal(metrics.jobs.uncertain, 1);
assert.equal(metrics.recent.find((entry) => entry.id === adapt.id).microusd, 320);
await db.query("select public.unpublish_article($1,'pt')", [article]);
await db.exec("set role anon; set \"request.jwt.claim.sub\" = ''");
await assert.rejects(db.query('select public.get_studio_metrics()'), /permission denied/);
assert.deepEqual((await db.query('select locale from public.publications')).rows, [{ locale: 'en' }]);
await db.exec(`set role authenticated; set "request.jwt.claim.sub" = '${other}'`);
await assert.rejects(db.query('select public.get_studio_metrics()'), /UNAUTHORIZED/);

await checkProfessionalBlog(db, owner, other, article);
await checkRoleBoundaries(db, { owner, other, article, id, hash });
await checkArticleDirection(db, { owner, other });
await checkArticlePreparation(db, owner);
await checkContentTranslationJobs(db, { owner, other, id });
await checkResumeTranslation(db, owner);
await checkSettingsTranslation(db, { owner, other });
console.log(`pass: ${migrations.length} migrations, owner authorization, PT/EN publication, idempotency, distribution, uncertain LinkedIn outcome, article withdrawal, archive and bilingual résumé/settings`);
await db.close();
