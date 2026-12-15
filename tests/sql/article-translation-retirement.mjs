import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { seedLegacyPublicationTopology, checkLegacyPublicationTopologyRetirement } from './legacy-publication-topology.mjs';

export async function checkArticleTranslationRetirement(db, owner, migrate) {
  const hash = 'a'.repeat(64);
  const alternateHash = 'b'.repeat(64);
  const value = async (sql, args) => (await db.query(sql, args)).rows[0]?.value;
  const role = (name, user = '') => db.exec(`reset role; set role ${name}; set "request.jwt.claim.sub" = '${user}'`);
  const asOwner = () => role('authenticated', owner);
  const service = () => role('service_role');
  const save = (locale, slug) => value(
    "select public.save_article_revision_v2(null,$1,'Original',$2,'Original text','{}',$3,null,null) as value",
    [locale, slug, hash]);
  const publish = (revision) => value('select public.approve_and_publish($1,$2) as value', [revision, hash]);
  const live = (revision) => value('select to_jsonb(p) as value from public.publications p where revision_id=$1', [revision]);
  const request = (source) => value('select public.request_published_translation($1,$2,$3,$4,$5,null,false,null,null) as value',
    [source.article_id, source.id, source.revision_id, source.hash, source.published_at]);
  const claim = () => value('select public.claim_job() as value');
  const finish = (job) => value("select public.finish_published_translation_job($1,$2,'Historical edition','retire-live','Frozen alternate text','{}',$3) as value",
    [job.id, job.lease_token, alternateHash]);
  const start = (job) => value('select public.start_published_translation_job($1,$2,900,5000) as value', [job.id, job.lease_token]);
  const bill = (id) => db.query('select public.settle_metered_ai_usage($1,360,300,200,0)', [id]);
  const jobs = async () => (await db.query("select to_jsonb(j) as value from public.jobs j where owner_id=$1 order by id", [owner])).rows.map(({value}) => value);
  const table = async (name) => (await db.query(`select to_jsonb(t) as snapshot from public.${name} t order by id`)).rows;
  const usage = (id) => value('select to_jsonb(r) as value from public.ai_usage_reservations r where id=$1', [id]);

  await db.query('insert into public.owners(user_id) values ($1)', [owner]);
  await asOwner();
  const pt = await save('pt', 'retire-live');
  await publish(pt);
  const ptLive = await live(pt);
  const successful = await request(ptLive);
  await service();
  const previousLease = await claim();
  assert.equal(previousLease.id, successful.id);
  const previousBill = await start(previousLease);
  await bill(previousBill);
  const historical = await finish(previousLease);
  await db.query(`insert into public.article_edition_archive(article_id,snapshot)
    select article_id,to_jsonb(p) from public.publications p where id=$1`, [historical]);

  await asOwner();
  const en = await save('en', 'retire-running');
  const ptQueued = await save('pt', 'retire-queued');
  await publish(en);
  await publish(ptQueued);
  const enLive = await live(en);
  const queuedLive = await live(ptQueued);
  const running = await request(enLive);
  await service();
  const runningLease = await claim();
  assert.equal(runningLease.id, running.id);
  const outstanding = await start(runningLease);

  await asOwner();
  const queued = await request(queuedLive);
  await value("select public.enqueue_job('review',$1) as value", [pt]);
  await value("select public.enqueue_job('adaptation_substack',$1) as value", [en]);
  await value("select public.enqueue_job('adaptation_linkedin',$1) as value", [en]);
  await service();
  const beforeJobs = await jobs();
  const beforeUsage = await usage(outstanding);
  const knownUsage = await usage(previousBill);
  const tables = ['publications', 'publication_approvals', 'article_revisions', 'article_edition_archive'];
  const beforeSnapshots = await Promise.all(tables.map(table));
  assert.equal(beforeUsage.state, 'reserved');
  assert.equal(knownUsage.state, 'settled');
  await db.exec('reset role');
  await migrate();

  await asOwner();
  await assert.rejects(request(enLive), { code: '42501' }, 'old owner client cannot enqueue a new translation');
  await assert.rejects(db.query('select public.read_published_translation($1)', [ptLive.article_id]), { code: '42501' });
  await assert.rejects(db.query("select public.change_published_translation($1,'cancel',$2)", [ptLive.article_id, queued.id]), { code: '42501' });
  await assert.rejects(db.query("select public.enqueue_job('translation',$1)", [en]), /INVALID_JOB_KIND/);
  await assert.rejects(db.query("select public.save_article_revision_v2($1,'pt','Altered','retire-running','Text','{}',$2,$3,null)",
    [enLive.article_id, hash, en]), /ORIGINAL_ONLY/);

  await service();
  await assert.rejects(start(runningLease), { code: '42501' });
  await assert.rejects(db.query('select public.check_published_translation_job($1,$2)', [runningLease.id, runningLease.lease_token]), { code: '42501' });
  await assert.rejects(finish(runningLease), { code: '42501' });
  await assert.rejects(db.query("select public.finish_job_step($1,$2,'succeeded','{}',null,false,'[]')",
    [runningLease.id, runningLease.lease_token]), /STALE_LEASE/);
  await assert.rejects(db.query("select public.reserve_ai_usage($1,$2,900,5000)",
    [runningLease.id, runningLease.lease_token + ':repeat']), /STALE_LEASE/);
  await assert.rejects(db.query("insert into public.jobs(owner_id,revision_id,kind) values($1,$2,'translation')", [owner, en]),
    { code: '23514' });
  await assert.rejects(db.query("update public.jobs set status='queued' where id=$1", [queued.id]), { code: '23514' });

  for (const row of await jobs()) {
    const old = beforeJobs.find((other) => other.id === row.id);
    if ([running.id, queued.id].includes(row.id)) {
      assert.equal(row.status, 'cancelled');
      assert.equal(row.lease_token, null);
      assert.equal(row.lease_until, null);
      assert.equal(row.error_code, 'ARTICLE_TRANSLATION_RETIRED');
      assert.equal(row.attempts, old.attempts);
      assert.deepEqual(row.payload, old.payload);
      assert.deepEqual(row.checkpoint, old.checkpoint);
    } else assert.deepEqual(row, old, 'unrelated jobs and completed translation are untouched');
  }
  assert.equal((await jobs()).length, beforeJobs.length);
  assert.deepEqual(await Promise.all(tables.map(table)), beforeSnapshots, 'exact public and archived snapshots, revisions, and approvals are untouched');
  assert.deepEqual(await usage(outstanding), { ...beforeUsage, state: 'uncertain' });
  assert.deepEqual(await usage(previousBill), knownUsage);
  assert.equal(await value('select count(*)::int as value from public.ai_usage_reservations'), 2);

  // If the old provider response already existed at the cutover, account for
  // it exactly once without allowing its stale response to modify a release.
  await bill(outstanding);
  await bill(outstanding);
  assert.equal((await usage(outstanding)).actual_microusd, 360);
  assert.equal((await usage(outstanding)).state, 'settled');
  assert.equal((await usage(outstanding)).input_tokens, 300);
  assert.equal(await value('select count(*)::int as value from public.ai_usage_reservations'), 2);
  assert.deepEqual(await Promise.all(tables.map(table)), beforeSnapshots);

  const otherKinds = [];
  for (let i = 0; i < 3; i++) {
    const nonTranslation = await claim();
    otherKinds.push(nonTranslation.kind);
    await db.query("select public.finish_job_step($1,$2,'succeeded','{}',null,false,'[]')", [nonTranslation.id, nonTranslation.lease_token]);
  }
  assert.deepEqual(otherKinds.sort(), ['adaptation_linkedin', 'adaptation_substack', 'review']);
  assert.equal(await claim(), null);

  // New editorial saves/releases after retirement require neither a Gemini
  // reservation nor an alternate. Actual language remains stored metadata.
  await asOwner();
  for (const locale of ['pt', 'en']) {
    const original = await save(locale, 'retired-fresh-' + locale);
    await publish(original);
    assert.equal((await live(original)).locale, locale);
  }
  const nextPt = await value(
    "select public.save_article_revision_v2($1,'pt','Updated original','retire-updated','New text','{}',$2,null,$3) as value",
    [ptLive.article_id, alternateHash, pt]);
  const newRelease = await value('select public.approve_and_publish($1,$2) as value',[nextPt,alternateHash]);
  assert.equal(newRelease,ptLive.id,'a normal update retains the original publication identity');
  const translatedSnapshot = await value('select to_jsonb(p) as value from public.publications p where id=$1',[historical]);
  assert.deepEqual(translatedSnapshot,beforeSnapshots[0].find(({snapshot}) => snapshot.id === historical).snapshot,
    'publishing a normal update does not invalidate the opposite-language frozen snapshot');
  await service();
  assert.equal(await value('select count(*)::int as value from public.ai_usage_reservations'), 2);
  await db.exec('reset role');
}

async function applyRetirementStatements(db) {
  // Migration runners may issue one statement at a time. Prove a crash
  // before COMMIT does not leave revoked ACLs, lost leases or new schema.
  const sql = readFileSync('supabase/migrations/0024_retire_article_translation.sql', 'utf8');
  const tokens = /--[^\n]*|'(?:''|[^'])*'|\$([A-Za-z_][A-Za-z_0-9]*)?\$[\s\S]*?\$\1\$|;/g;
  let start = 0;
  const statements = [];
  for (const token of sql.matchAll(tokens)) {
    if (token[0] !== ';') continue;
    statements.push(sql.slice(start, token.index).replace(/^--.*$/gm, '').trim());
    start = token.index + 1;
  }
  assert.equal(statements[0], 'begin');
  assert.equal(statements.at(-1), 'commit');
  for (const statement of statements.slice(0, -1)) await db.exec(statement);
  await assert.rejects(db.exec('select 1 / 0'), { code: '22012' });
  await db.exec('rollback');
  const previous = (await db.query(`select
    has_function_privilege('service_role', 'public.start_published_translation_job(uuid,uuid,bigint,bigint)', 'execute') as can_start,
    exists(select 1 from public.jobs where kind='translation' and status='running' and lease_token is not null) as running,
    exists(select 1 from public.ai_usage_reservations where state='reserved') as metered,
    exists(select 1 from pg_constraint where conname='jobs_no_active_article_translation') as retired
  `)).rows[0];
  assert.deepEqual(previous, { can_start: true, running: true, metered: true, retired: false });
  for (const statement of statements) await db.exec(statement);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create role service_role bypassrls;
      create schema auth;
      create function auth.uid() returns uuid language sql stable
        as $uid$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $uid$;
      grant usage on schema auth to anon, authenticated, service_role;
      alter default privileges in schema public grant all on tables to service_role;
    `);
    const files = readdirSync('supabase/migrations').filter((name) => name.endsWith('.sql')).sort();
    const topologyOnly = process.argv.includes('--topology');
    let topology;
    for (const file of files.filter((name) => name.slice(0, 4) < '0024')) {
      await db.exec(readFileSync('supabase/migrations/' + file, 'utf8'));
      if (topologyOnly && file.startsWith('0017_')) topology = await seedLegacyPublicationTopology(db);
    }
    if (topologyOnly) {
      await db.exec(readFileSync('supabase/migrations/0024_retire_article_translation.sql', 'utf8'));
      await checkLegacyPublicationTopologyRetirement(db, topology);
      console.log('PASS: legacy live topology fails closed until explicit withdrawal; frozen translation privately archived');
    } else {
      // Omitting the migration intentionally runs the regression against the
      // pinned historical schema and witnesses the old request still accepted.
      await checkArticleTranslationRetirement(db, '00000000-0000-4000-8000-000000000001',
        () => process.argv.includes('--before') ? Promise.resolve()
          : applyRetirementStatements(db));
      console.log('PASS: article translation retirement, historical snapshots, lease/usage fences, PT and EN originals, review and distribution');
    }
  } finally {
    await db.close();
  }
}
