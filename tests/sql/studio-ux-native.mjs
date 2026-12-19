// Opt-in PostgreSQL concurrency rehearsal. Connect only to a disposable,
// loopback/socket-only cluster; never points at application credentials.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { setTimeout } from 'node:timers/promises';

const socket = process.env.READLINE_PG_SOCKET;
const driver = process.env.READLINE_PG_DRIVER;
if (!socket?.startsWith('/') || !driver?.startsWith('/')) {
  throw new Error('Set READLINE_PG_SOCKET and READLINE_PG_DRIVER for a disposable local PostgreSQL cluster');
}
const { Client } = createRequire(import.meta.url)(driver);
const clientConfig = { host: socket, port: Number(process.env.READLINE_PG_PORT ?? 55481), user: 'fixture' };
const connect = async (database) => {
  const client = new Client({ ...clientConfig, database });
  await client.connect();
  return { query: (...args) => client.query(...args), exec: (sql) => client.query(sql), close: () => client.end(), pid: client.processID };
};
const dbName = `studio_ux_race_${process.pid}`;
const admin = await connect('postgres');
await admin.query(`drop database if exists ${dbName}`);
await admin.query(`create database ${dbName}`);
await admin.close();
const db = await connect(dbName);
const directory = new URL('../../supabase/migrations/', import.meta.url);
try {
  await db.exec(`
    do $$ begin
      if not exists (select 1 from pg_roles where rolname='anon') then create role anon nologin; end if;
      if not exists (select 1 from pg_roles where rolname='authenticated') then create role authenticated nologin; end if;
      if not exists (select 1 from pg_roles where rolname='service_role') then create role service_role nologin bypassrls; end if;
    end $$;
    create schema auth;
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
    $$;
    grant usage on schema auth to anon, authenticated, service_role;
    alter default privileges in schema public grant all on tables to anon,authenticated,service_role;
    alter default privileges in schema public grant execute on functions to anon,authenticated,service_role;
  `);
  for (const name of (await readdir(directory)).filter(n => n.endsWith('.sql')).sort()) {
    await db.exec(await readFile(new URL(name, directory), 'utf8'));
  }
  assert.equal((await db.query('select inet_server_addr() as address')).rows[0].address, null,
    'native rehearsal must use a local Unix socket');

  const owner = randomUUID();
  const article = randomUUID();
  const revision = randomUUID();
  const publication = randomUUID();
  const events = [randomUUID(), randomUUID()];
  const channels = ['race-edit', 'race-dispatch'];
  await db.query('insert into public.owners(user_id) values ($1)', [owner]);
  await db.query("insert into public.articles(id,owner_id,source_locale) values ($1,$2,'pt')", [article, owner]);
  await db.query(`insert into public.article_revisions(id,article_id,locale,title,slug,body,hash)
    values ($1,$2,'pt','Fixture','race-fixture','Fixture text.',repeat('a',64))`, [revision, article]);
  await db.query("insert into public.article_heads(article_id,locale,revision_id) values ($1,'pt',$2)", [article, revision]);
  await db.query(`insert into public.publications(id,article_id,revision_id,locale,title,slug,body,hash)
    values ($1,$2,$3,'pt','Fixture','race-fixture','Fixture text.',repeat('a',64))`, [publication, article, revision]);
  await db.query(`insert into public.publication_outbox(event_id,article_id,publication_id,revision_id,publication_version,published_at,slug,snapshot,canonical_url,distribution_legacy)
    values ($1,$2,$3,$4,1,clock_timestamp(),'race-fixture',jsonb_build_object('locale','pt','contentHash',repeat('a',64)),'https://example.test/pt/artigos/race-fixture',false),
           ($5,$2,$3,$4,2,clock_timestamp(),'race-fixture',jsonb_build_object('locale','pt','contentHash',repeat('a',64)),'https://example.test/pt/artigos/race-fixture',false)`,
  [events[0], article, publication, revision, events[1]]);
  // Keep only the second event current; the first event is independently
  // recreated below after the no-double-dispatch assertion.
  await db.query("update public.publication_outbox set invalidated_at=clock_timestamp() where event_id=$1", [events[0]]);
  await db.query(`insert into public.buffer_settings(owner_id,enabled,mode,account_id,organization_id,generation)
    values ($1,true,'live','fixture-account','fixture-org',1)`, [owner]);
  await db.query(`insert into public.buffer_channels(owner_id,channel_id,service,name,health,can_publish,can_read,checked_at,selected)
    values ($1,$2,'twitter','Fixture X','healthy',true,true,now(),true),($1,$3,'linkedin','Fixture LinkedIn','healthy',true,true,now(),true)`,
  [owner, ...channels]);
  const fields = { hook: 'A hook', summary: 'A short summary.' };
  const text = 'A hook\n\nA short summary.\n\nVeja o post completo em:\nhttps://example.test/pt/artigos/race-fixture';
  const hash = 'a'.repeat(64);
  await db.query(`insert into public.buffer_destinations(event_id,owner_id,account_id,organization_id,channel_id,service,channel_name,generation,mode,requires_approval,status,preview_text,preview_hash,approved_at,preview_version,preview_fields)
    values ($1,$2,'fixture-account','fixture-org',$3,'twitter','Fixture X',1,'live',true,'ready',$4,$5,clock_timestamp(),0,$6),
           ($7,$2,'fixture-account','fixture-org',$8,'linkedin','Fixture LinkedIn',1,'live',true,'skipped',$4,$5,null,0,$6)`,
  [events[1], owner, channels[0], text, hash, JSON.stringify(fields), events[1], channels[1]]);

  const [editSession, workerSession, secondWorker] = await Promise.all([
    connect(dbName), connect(dbName), connect(dbName),
  ]);
  try {
    const editUrl = 'https://example.test/pt/artigos/race-fixture';
    const editFields = { hook: 'Edited hook', summary: 'Edited summary.' };
    const editText = `${editFields.hook}\n\n${editFields.summary}\n\nVeja o post completo em:\n${editUrl}`;
    // Worker takes and holds the real destination lease first. The stale
    // manual save must wait on that row, then be rejected after the lease wins.
    await workerSession.exec('begin');
    const lease = (await workerSession.query('select public.claim_buffer_destination() as result')).rows[0].result;
    assert.equal(lease.channelId, channels[0]);
    const staleEdit = editSession.query(`select public.save_buffer_preview($1,$2,$3,0,'live',$4,$5,$6) as result`,
      [owner, events[1], channels[0], JSON.stringify(editFields), editUrl, editText]);
    let blocked = false;
    for (let i = 0; i < 100; i++) {
      const state = (await db.query("select wait_event_type='Lock' and $2=any(pg_blocking_pids(pid)) as blocked from pg_stat_activity where pid=$1", [editSession.pid, workerSession.pid])).rows[0];
      if (state?.blocked) { blocked = true; break; }
      await setTimeout(10);
    }
    await workerSession.exec('commit');
    assert.equal((await staleEdit).rows[0].result, null);
    assert.equal(blocked, true, 'stale editor must wait for the worker lease');
    const current = await db.query('select status,preview_version,approved_at,lease_token from public.buffer_destinations where event_id=$1 and channel_id=$2', [events[1], channels[0]]);
    assert.equal(current.rows[0].status, 'ready');
    assert.equal(current.rows[0].preview_version, 0);
    assert.ok(current.rows[0].approved_at);
    assert.ok(current.rows[0].lease_token);

    // There is one approved dispatchable destination. Two independent worker
    // sessions must never both obtain its lease.
    await db.query("update public.buffer_destinations set lease_token=null,lease_started_at=null,lease_until=null,available_at=clock_timestamp()-interval '1 second' where event_id=$1 and channel_id=$2", [events[1], channels[0]]);
    const dispatches = await Promise.all([
      workerSession.query('select public.claim_buffer_destination() as result'),
      secondWorker.query('select public.claim_buffer_destination() as result'),
    ]);
    assert.equal(dispatches.filter(r => r.rows[0].result !== null).length, 1);
    console.log('PASS native PostgreSQL: edit wins over waiting worker; concurrent workers obtain one dispatch lease');
  } finally {
    await Promise.all([editSession.close(), workerSession.close(), secondWorker.close()]);
  }
} finally {
  await db.close();
  const cleanup = await connect('postgres');
  await cleanup.query(`drop database if exists ${dbName}`);
  await cleanup.close();
}
