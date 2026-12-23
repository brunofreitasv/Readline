import { checkScopedReviewJobs } from './scoped-review-jobs.mjs';
import { checkThemeLineSettings } from './theme-line-settings.mjs';
import { checkWorkingDraft } from './article-working-draft.mjs';
import { checkInterfaceLanguage } from './interface-language.mjs';
import { checkFactualReviewContinuity } from './factual-review-continuity.mjs';
import { checkFooterSettings } from './footer-settings.mjs';
import { seedBufferUpgrade, checkBufferDistribution } from './buffer-distribution.mjs';
import { checkDistributionRetirement, seedLegacyDistribution } from './distribution-retirement.mjs';
import { checkPublicationOutbox } from './publication-outbox.mjs';
import { checkEditorialReviewV2 } from './editorial-review-v2.mjs';
import { checkSingleLanguageRestore } from './single-language-restore.mjs';
import { checkUnifiedPublicArchive } from './unified-public-archive.mjs';
import { checkSingleLanguageSettings } from './single-language-settings.mjs';
import { checkSingleLanguageResume } from './single-language-resume.mjs';
import { checkArticleTranslationRetirement } from './article-translation-retirement.mjs';
import { seedLegacyPublicationTopology, checkLegacyPublicationTopologyUpgrade, checkLegacyPublicationTopologyRetirement } from './legacy-publication-topology.mjs';
import { checkCanonicalRestore } from './canonical-restore.mjs';
import { checkPublishedTranslation } from "./published-translation.mjs";
import { checkCanonicalEditorial } from "./canonical-editorial.mjs";
import { checkBilingualRestore } from './bilingual-restore.mjs';
import { checkCanonicalSettings, checkCanonicalSettingsUpgrade, checkSettingsLeaseRetirement, checkLegacySettingsTranslation, checkSettingsTranslation } from "./settings-translation.mjs";
import { checkCanonicalResume, checkCanonicalResumeRestore, checkCanonicalResumeUpgrade, checkResumeLeaseRetirement, checkLegacyResumeTranslation, checkResumeTranslation } from './resume-translation.mjs';
import assert from 'node:assert/strict';
import { checkContentTranslationJobs } from './content-translation-jobs.mjs';
import { checkArticlePreparation } from './article-preparation.mjs';
import { checkArticleDirection, checkLegacyDirectionUpgrade } from './article-direction.mjs';
import { assertLegacyBilingualPreserved, seedLegacyBilingual, seedEditorialCheckpoint, assertEditorialCheckpointPreserved } from './bilingual-legacy-fixture.mjs';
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

const allMigrations = readdirSync('supabase/migrations').filter((name) => name.endsWith('.sql')).sort();
// Historical contracts must run at their actual schema checkpoint, not the
// newest schema where their mutating RPCs are deliberately retired.
const migrations = allMigrations.filter((name) => name.slice(0, 4) <= '0021');
// Supabase CLI may send one statement per execution. For the résumé
// migration, exercise that boundary rather than letting a whole-file exec
// implicitly supply the transaction required by LOCK TABLE. The migration's
// SQL uses ordinary quoted strings, dollar-quoted bodies and SQL comments.
function splitResumeMigration(sql) {
  const statements = [];
  let start = 0;
  const tokens = /--[^\n]*|\/\*[\s\S]*?\*\/|'(?:''|[^'])*'|"(?:""|[^"])*"|\$([A-Za-z_][A-Za-z_0-9]*)?\$[\s\S]*?\$\1\$|;/g;
  for (const token of sql.matchAll(tokens)) {
    if (token[0] !== ';') continue;
    statements.push(sql.slice(start, token.index + 1));
    start = token.index + 1;
  }
  assert.equal(sql.slice(start).trim(), '', 'migration must end with a statement terminator');
  return statements;
}

async function applyMigrations(db, files) {
  for (const file of files) {
    try {
      const sql = readFileSync('supabase/migrations/' + file, 'utf8');
      if (['0020_single_language_resume.sql', '0026_editorial_review.sql', '0027_publication_outbox.sql', '0029_buffer_distribution.sql', '0030_configurable_footer.sql', '0031_factual_review_continuity.sql', '0032_factual_review_corrections.sql', '0033_site_interface_language.sql', '0034_article_working_draft.sql', '0035_theme_line_settings.sql', '0036_operational_observability.sql'].includes(file)) {
        for (const statement of splitResumeMigration(sql)) await db.exec(statement);
      } else {
        await db.exec(sql);
      }
    }
    catch (error) { throw new Error(file + ': ' + error.message, { cause: error }); }
  }
}

const checkpoint = migrations.indexOf('0012_site_identity.sql') + 1;
const editorialCheckpoint = migrations.indexOf('0017_settings_translation.sql') + 1;
const bilingualMigrations = migrations.slice(0, editorialCheckpoint);
const successorMigrations = migrations.slice(editorialCheckpoint);
assert.deepEqual(bilingualMigrations.map((name) => Number(name.slice(0, 4))),
  Array.from({ length: 17 }, (_, index) => index + 1));
assert.deepEqual(migrations.slice(0, checkpoint).map((name) => Number(name.slice(0, 4))),
  Array.from({ length: 12 }, (_, index) => index + 1));
for (const reviewedDraft of [false, true]) {
  // The legacy draft table is a singleton. Check both states in separate upgrade databases.
  const legacyDb = new PGlite();
  try {
    await initializeDb(legacyDb);
    await applyMigrations(legacyDb, migrations.slice(0, checkpoint));
    const fixture = await seedLegacyBilingual(legacyDb, { reviewedDraft });
    await applyMigrations(legacyDb, bilingualMigrations.slice(checkpoint));
    await assertLegacyBilingualPreserved(legacyDb, fixture);
    await checkLegacyDirectionUpgrade(legacyDb, fixture);
    await checkLegacyResumeTranslation(legacyDb, fixture, reviewedDraft);
    await checkLegacySettingsTranslation(legacyDb, fixture);
    console.log(`pass: legacy bilingual checkpoint + ${bilingualMigrations.length - checkpoint} upgrade migrations (${reviewedDraft ? 'reviewed' : 'unreviewed'} résumé draft)`);
    const editorial = await seedEditorialCheckpoint(legacyDb, fixture, { reviewedDraft });
    await applyMigrations(legacyDb, successorMigrations);
    await assertEditorialCheckpointPreserved(legacyDb, editorial);
    if (editorial.ids.cvRequest) {
      const retired = await legacyDb.query("select r.invalidated_at,j.status from public.content_translation_requests r join public.jobs j on j.content_request_id=r.id where r.id=$1", [editorial.ids.cvRequest]);
      assert.ok(retired.rows[0].invalidated_at);
      assert.equal(retired.rows[0].status, "cancelled");
    }
    if (successorMigrations.some((name) => name.startsWith('0019_'))) {
      const retired = await legacyDb.query('select id,status,error_code,lease_token,lease_until from public.jobs where id=any($1::uuid[])',
        [[editorial.ids.leasedJob, editorial.ids.queuedTranslation]]);
      assert.equal(retired.rows.length, 2);
      for (const row of retired.rows) assert.deepEqual(
        [row.status,row.error_code,row.lease_token,row.lease_until], ['cancelled','LEGACY_TRANSLATION_RETIRED',null,null]);
      const reservation = await legacyDb.query('select state,actual_microusd from public.ai_usage_reservations where id=$1', [editorial.ids.leasedReservation]);
      assert.deepEqual(reservation.rows, [{state:'uncertain',actual_microusd:null}]);
      if (!successorMigrations.some((name) => name.startsWith('0021_'))) {
        const unrelated = await legacyDb.query(
          "select j.status,r.invalidated_at from public.jobs j join public.content_translation_requests r on r.id=j.content_request_id where r.id=$1",
          [editorial.ids.profileRequest]);
        assert.deepEqual(unrelated.rows, [{ status: 'queued', invalidated_at: null }], 'do not retire settings work in the résumé migration');
      }
    }
    await checkCanonicalResumeUpgrade(legacyDb, fixture.owner);
    await checkCanonicalSettingsUpgrade(legacyDb, fixture, editorial);
    console.log(`PASS: 0017 Portuguese-first checkpoint + ${successorMigrations.length} successor migrations (${reviewedDraft ? 'reviewed' : 'unreviewed'} résumé); content, snapshots, queue/accounting, distribution and ACLs preserved`);
  } finally {
    await legacyDb.close();
  }
}

const legacyTopology = new PGlite();
try {
  await initializeDb(legacyTopology);
  await applyMigrations(legacyTopology, bilingualMigrations);
  const fixture = await seedLegacyPublicationTopology(legacyTopology);
  await applyMigrations(legacyTopology, successorMigrations);
  await checkLegacyPublicationTopologyUpgrade(legacyTopology, fixture);
  console.log('PASS: 0017 draft-only source promotion preserves both public roles until deliberate editorial resolution');
} finally {
  await legacyTopology.close();
}

const db = new PGlite();
await initializeDb(db);
await applyMigrations(db, bilingualMigrations);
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
console.log(`pass: ${bilingualMigrations.length} migrations through 0017, owner authorization, PT/EN publication, idempotency, distribution, uncertain LinkedIn outcome, article withdrawal, archive and bilingual résumé/settings`);
await db.close();

// The résumé upgrade commits its own transaction; test active legacy leases
// in an isolated database rather than trying to roll back a committed schema.
const canonicalResumeMigration = migrations.indexOf('0020_single_language_resume.sql');
const resumeLeaseDb = new PGlite();
try {
  await initializeDb(resumeLeaseDb);
  await applyMigrations(resumeLeaseDb, migrations.slice(0, canonicalResumeMigration));
  const resumeStatements = splitResumeMigration(readFileSync('supabase/migrations/' + migrations[canonicalResumeMigration], 'utf8'));
  assert.equal(resumeStatements.at(-1).trim(), 'commit;', 'migration must commit only after all changes');
  // Simulate a failed final statement, then verify the schema can be retried.
  for (const statement of resumeStatements.slice(0, -1)) await resumeLeaseDb.exec(statement);
  await assert.rejects(resumeLeaseDb.exec('select 1 / 0'), { code: '22012' });
  await resumeLeaseDb.exec('rollback');
  const rolledBack = await resumeLeaseDb.query(`select exists (
    select 1 from information_schema.columns where table_schema='public'
    and table_name='resume_release' and column_name='canonical_only'
  ) as applied`);
  assert.equal(rolledBack.rows[0].applied, false, 'failed transaction must not leave the new release column');
  await checkResumeLeaseRetirement(resumeLeaseDb, owner, () => applyMigrations(resumeLeaseDb, migrations.slice(canonicalResumeMigration, canonicalResumeMigration + 1)));
  console.log('PASS: statement-by-statement résumé upgrade and active legacy lease retirement');
} finally {
  await resumeLeaseDb.close();
}

// Run the historical Portuguese-first contracts at the pinned 0021 schema.
const latest = new PGlite();
try {
  await initializeDb(latest);
  const canonicalSettingsMigration = migrations.indexOf("0021_single_language_settings.sql");
  await applyMigrations(latest, migrations.slice(0, canonicalSettingsMigration));
  await checkSettingsLeaseRetirement(latest, owner, () => applyMigrations(latest, migrations.slice(canonicalSettingsMigration, canonicalSettingsMigration + 1)));
  await applyMigrations(latest, migrations.slice(canonicalSettingsMigration));
  await checkCanonicalResumeRestore(latest, owner);
  await checkCanonicalRestore(latest, { owner, other });
  await checkCanonicalEditorial(latest, { owner, other });
  await checkPublishedTranslation(latest, { owner, other });
  await checkCanonicalResume(latest, { owner, other });
  await checkCanonicalSettings(latest, { owner, other });
  console.log(`PASS: canonical originals, optional public editions, canonical CV and settings on pinned schema 0021 (${migrations.length} migrations), exact snapshots, leases, cancellation and metering`);
} finally {
  await latest.close();
}

// Each forward migration has independent upgrade fixtures; also replay them
// together, then verify final ACLs, old archives and canonical public reads.
await checkSingleLanguageSettings();
await checkSingleLanguageResume();
const retirementDb = new PGlite();
try {
  await initializeDb(retirementDb);
  await applyMigrations(retirementDb, allMigrations.filter((name) => name.slice(0, 4) < '0024'));
  await checkArticleTranslationRetirement(retirementDb, owner, () => applyMigrations(retirementDb,
    allMigrations.filter((name) => name.startsWith('0024_'))));
  console.log('PASS: article translation retirement on integrated settings/CV schema');
} finally {
  await retirementDb.close();
}

const finalDb = new PGlite();
try {
  await initializeDb(finalDb);
  await applyMigrations(finalDb, allMigrations);
  await checkSingleLanguageRestore(finalDb, owner);
  await checkUnifiedPublicArchive(finalDb);
  await checkFactualReviewContinuity(finalDb, { owner, other });
  await checkScopedReviewJobs(finalDb, { owner, other });
  await checkInterfaceLanguage(finalDb);
  await checkWorkingDraft(finalDb);
  console.log(`PASS: unified public archive on all ${allMigrations.length} migrations`);
} finally {
  await finalDb.close();
}

// Pin the review contracts to 0026; the next migration changes publish's
// exact RPC contract. Verify a statement-wise interrupted upgrade first.
const editorialDb = new PGlite();
try {
  await initializeDb(editorialDb);
  await applyMigrations(editorialDb, allMigrations.filter(name => name.slice(0, 4) < '0026'));
  const file = '0026_editorial_review.sql';
  const statements = splitResumeMigration(readFileSync('supabase/migrations/' + file, 'utf8'));
  assert.equal(statements.at(-1).trim(), 'commit;');
  for (const statement of statements.slice(0, -1)) await editorialDb.exec(statement);
  await assert.rejects(editorialDb.exec('select 1 / 0'), { code: '22012' });
  await editorialDb.exec('rollback');
  const rolledBack = await editorialDb.query(
    "select to_regprocedure('public.apply_editorial_suggestions(uuid,text,uuid[],text,text)') is null as ok");
  assert.equal(rolledBack.rows[0].ok, true);
  await applyMigrations(editorialDb, [file]);
  await checkEditorialReviewV2(editorialDb, { owner, other });
  console.log('PASS: editorial review phases, exact selected spans, stale/lease/ACL gates, active publish fence and 0026 rollback');
} finally {
  await editorialDb.close();
}

const retiredTopologyDb = new PGlite();
try {
  await initializeDb(retiredTopologyDb);
  await applyMigrations(retiredTopologyDb, bilingualMigrations);
  const oldTopology = await seedLegacyPublicationTopology(retiredTopologyDb);
  await applyMigrations(retiredTopologyDb, allMigrations.slice(editorialCheckpoint).filter(name => name.slice(0, 4) <= "0025"));
  await checkLegacyPublicationTopologyRetirement(retiredTopologyDb, oldTopology);
  console.log('PASS: legacy conflicting publish fails closed through 0025; explicit withdrawal preserves archived snapshot');
} finally {
  await retiredTopologyDb.close();
}


// 0027 introduces a new exact-approval RPC: independently interrupt a
// statement-wise upgrade and confirm both trigger/table and RPC revert.
const outboxDb = new PGlite();
try {
  await initializeDb(outboxDb);
  await applyMigrations(outboxDb, allMigrations.filter(name => name.slice(0, 4) < '0027'));
  const statement = "select pg_get_functiondef('public.approve_and_publish_review_v2(uuid,text,uuid[],uuid,text)'::regprocedure) as body";
  const before = (await outboxDb.query(statement)).rows[0].body;
  const file = '0027_publication_outbox.sql';
  const statements = splitResumeMigration(readFileSync('supabase/migrations/' + file, 'utf8'));
  assert.equal(statements.at(-1).trim(), 'commit;');
  for (const part of statements.slice(0, -1)) await outboxDb.exec(part);
  await assert.rejects(outboxDb.exec('select 1 / 0'), { code: '22012' });
  await outboxDb.exec('rollback');
  assert.equal((await outboxDb.query("select to_regclass('public.publication_outbox') as value")).rows[0].value, null);
  assert.equal((await outboxDb.query(statement)).rows[0].body, before);
  await applyMigrations(outboxDb, [file]);
  await checkPublicationOutbox(outboxDb, { owner, other });
  console.log('PASS: immutable publication outbox, exact owner/worker gates and 0027 rollback; v2 mutator retired');
} finally {
  await outboxDb.close();
}

const distributionDb = new PGlite();
try {
  await initializeDb(distributionDb);
  await applyMigrations(distributionDb, allMigrations.filter(name => name.slice(0, 4) < '0028'));
  await distributionDb.query('insert into public.owners(user_id) values ($1)', [owner]);
  const legacy = await seedLegacyDistribution(distributionDb, owner);
  const migration = '0028_retire_builtin_distribution.sql';
  for (const part of splitResumeMigration(readFileSync('supabase/migrations/' + migration, 'utf8'))) await distributionDb.exec(part);
  await checkDistributionRetirement(distributionDb, legacy, owner);
  console.log('PASS: old provider/lease protections, active queue retirement, continued review claiming and 0028 upgrade');
} finally {
  await distributionDb.close();
}

const bufferDb = new PGlite();
try {
  await initializeDb(bufferDb);
  await applyMigrations(bufferDb, allMigrations.filter(name => name.slice(0, 4) < '0029'));
  const legacy = await seedBufferUpgrade(bufferDb, owner);
  const migration = '0029_buffer_distribution.sql';
  await applyMigrations(bufferDb, allMigrations.filter(name => name >= migration && name.slice(0, 4) <= '0036'));
  await checkBufferDistribution(bufferDb, { owner, other, legacy });
  console.log('PASS: Buffer forward upgrade, exact event-scoped approval, one-time arm, state and role boundaries');
} finally {
  await bufferDb.close();
}

await checkFooterSettings();
await checkThemeLineSettings();
