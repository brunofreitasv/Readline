// Opt-in, disposable Unix-socket-only PostgreSQL rehearsal. The pg package
// can be provided by a local scratch tool install; no hosted URL is read.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFile, readdir } from 'node:fs/promises';
import { setTimeout } from 'node:timers/promises';
import { sqlBufferFixture, seedBufferUpgrade, checkBufferDistribution } from './buffer-distribution.mjs';
import { seedLegacyDistribution } from './distribution-retirement.mjs';

const socket = process.env.READLINE_PG_SOCKET;
const driver = process.env.READLINE_PG_DRIVER;
if (!socket?.startsWith('/') || !driver?.startsWith('/')) throw new Error('Set READLINE_PG_SOCKET to a disposable Unix socket and READLINE_PG_DRIVER to the local pg package');
const { Client } = createRequire(import.meta.url)(driver);
const owner = '00000000-0000-4000-8000-000000000001';
const other = '00000000-0000-4000-8000-000000000002';
const config = { host: socket, port: Number(process.env.READLINE_PG_PORT ?? 55481), user: 'fixture' };
const connect = async (database) => {
  const client = new Client({ ...config, database });
  await client.connect();
  return { query: (...args) => client.query(...args), exec: (sql) => client.query(sql),
    close: () => client.end(), pid: client.processID };
};

const dir = new URL('../../supabase/migrations/', import.meta.url);
const migrations = (await readdir(dir)).filter(n => n.endsWith('.sql') && n.slice(0, 4) <= '0036').sort();
assert.deepEqual(migrations.map(n => n.slice(0, 4)), Array.from({ length: 36 }, (_, i) => String(i + 1).padStart(4, '0')));
const initialize = (db) => db.exec(`
  create schema auth;
  create function auth.uid() returns uuid language sql stable as $uid$
    select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
  $uid$;
  grant usage on schema auth to anon,authenticated,service_role;
  alter default privileges in schema public grant all on tables to anon,authenticated,service_role;
  alter default privileges in schema public grant execute on functions to anon,authenticated,service_role;
`);
const apply = async (db, first, last) => {
  for (const n of migrations.slice(first - 1, last)) await db.exec(await readFile(new URL(n, dir), 'utf8'));
};

const admin = await connect('postgres');
const freshName = 'readline_buffer_fresh';
const upgradeName = 'readline_buffer_upgrade';
try {
  assert.equal((await admin.query('select inet_server_addr() as address')).rows[0].address, null);
  console.log((await admin.query('show server_version')).rows[0].server_version);
  await admin.exec('create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls');
  await admin.exec('create database ' + freshName);
  await admin.exec('create database ' + upgradeName);
} finally {
  await admin.close();
}

const upgraded = await connect(upgradeName);
try {
  await initialize(upgraded);
  await apply(upgraded, 1, 25);
  await upgraded.query('insert into public.owners(user_id) values ($1)', [owner]);
  await apply(upgraded, 26, 26);
  const old = await seedLegacyDistribution(upgraded, owner);
  await apply(upgraded, 27, 28);
  // Check 0028 checkpoint with the role ACL defaults inherited by SQL-
  // created objects on existing Supabase projects.
  assert.deepEqual((await upgraded.query("select kind,status from public.jobs where revision_id=$1 order by kind",[old.revisionId])).rows, [
    {kind:'adaptation_linkedin',status:'cancelled'}, {kind:'adaptation_substack',status:'cancelled'},
    {kind:'linkedin_publish',status:'uncertain'},{kind:'review',status:'queued'},
  ]);
  await upgraded.query("update public.jobs set status='cancelled' where revision_id=$1 and kind='review'", [old.revisionId]);
  const n8n = await seedBufferUpgrade(upgraded, owner);
  await apply(upgraded, 29, 36);
  await checkBufferDistribution(upgraded, { owner, other, legacy: n8n });
  console.log('PASS native: seeded 0025 → 0028 → 0036 retains old provider and n8n history under Supabase-style roles and default grants');
} finally {
  await upgraded.close();
}

const db = await connect(freshName);
try {
  await initialize(db);
  await apply(db, 1, 36);
  await db.query('insert into public.owners(user_id) values ($1)', [owner]);
  const dbf = sqlBufferFixture(db, owner);
  const prepare = async (slug) => {
    await dbf.owner();
    const settings = await dbf.settings();
    if (!settings.enabled) await dbf.set(settings.generation, true, 'draft', ['fixture-x']);
    const article = await dbf.save(slug);
    await dbf.publish(article);
    await dbf.service();
    await dbf.preview();
    const d = await dbf.claim();
    assert.ok(d);
    await dbf.discover(d.generation);
    return { article, d };
  };
  await dbf.service();
  await dbf.discover(0);
  const a = await connect(freshName);
  const b = await connect(freshName);
  // The fixture connection switches SET ROLE to service_role. Observe locks
  // with an independent admin session that can inspect both transactions.
  const observer = await connect(freshName);
  const af = sqlBufferFixture(a, owner);
  const bf = sqlBufferFixture(b, owner);
  const armV2 = (fixture, d) => fixture.value('select public.arm_buffer_destination_v2($1,$2,$3,$4,$5,$6) as v',
    [d.eventId,d.channelId,d.leaseToken,d.previewHash,d.generation,d.mode]);
  const waitOnLock = async (pending) => {
    let sawLock = false;
    for (let tries = 0; tries < 100; tries++) {
      const state = (await observer.query(
        "select wait_event_type = 'Lock' and $2::integer = any(pg_blocking_pids(pid)) as blocked from pg_stat_activity where pid=$1",
        [b.pid, a.pid],
      )).rows[0];
      if (state?.blocked) { sawLock = true; break; }
      await setTimeout(10);
    }
    await a.exec('commit');
    const settled = await pending;
    assert.equal(sawLock, true, 'contender must wait on the same row lock');
    if (settled.error) throw settled.error;
    return settled.result;
  };
  try {
    await bf.service();
    await b.exec("set lock_timeout='5s'");
    const concurrent = await prepare('arm-winner');
    await af.service();
    await a.exec('begin');
    assert.equal((await armV2(af,concurrent.d)).destination.eventId, concurrent.d.eventId);
    assert.deepEqual(await waitOnLock(armV2(bf,concurrent.d).then(result => ({ result }), error => ({ error }))),
      { allowed: false, code: 'LEASE_LOST' });
    const disabled = await prepare('disable-winner');
    await af.owner();
    await a.exec('begin');
    await af.set(disabled.d.generation, false, 'draft', ['fixture-x']);
    assert.equal(await waitOnLock(bf.arm(disabled.d).then(result => ({ result }), error => ({ error }))), null);
    const withdrawn = await prepare('withdrawal-winner');
    await af.owner();
    await a.exec('begin');
    await af.value("select public.unpublish_article($1,'pt') as v", [withdrawn.article.articleId]);
    assert.equal(await waitOnLock(bf.arm(withdrawn.d).then(result => ({ result }), error => ({ error }))), null);
    // Arm-first is intrinsically irreversible. Disabling/withdrawing does not
    // rewrite past intent or prevent persisting the actual provider response.
    await af.set(withdrawn.d.generation, false, 'draft', ['fixture-x']);
    await af.value("select public.unpublish_article($1,'pt') as v", [concurrent.article.articleId]);
    assert.equal(await bf.finish(concurrent.d,'accepted','native-draft-1','draft'), true);
    assert.equal(await bf.arm(concurrent.d), null);
    await dbf.owner();
    assert.equal((await dbf.distribution(concurrent.article)).events[0].destinations[0].status, 'draft');
    console.log('PASS native: fresh 0001–0036; concurrent arms exactly one winner; disable and withdrawal serialize before arm; late receipt persists');
  } finally {
    await Promise.all([a.close(), b.close(), observer.close()]);
  }
} finally {
  await db.close();
}
