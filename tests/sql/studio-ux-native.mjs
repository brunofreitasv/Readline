// Opt-in PostgreSQL concurrency rehearsal. Configure only for a disposable,
// local Unix-socket cluster. No application URL, credentials or services used.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { readFile, readdir } from 'node:fs/promises';
import { setTimeout } from 'node:timers/promises';
import { seedBufferPreviewRaceFixture } from './studio-ux-buffer-fixture.mjs';

const socket = process.env.READLINE_PG_SOCKET;
const driver = process.env.READLINE_PG_DRIVER;
if (!socket?.startsWith('/') || !driver?.startsWith('/')) {
  throw new Error('Set READLINE_PG_SOCKET and READLINE_PG_DRIVER for a disposable local PostgreSQL cluster');
}
const { Client } = createRequire(import.meta.url)(driver);
const config = { host: socket, port: Number(process.env.READLINE_PG_PORT ?? 55481), user: 'fixture' };
const open = async database => {
  const client = new Client({ ...config, database });
  await client.connect();
  const wrap = c => ({
    query: (...args) => c.query(...args),
    exec: sql => c.query(sql),
    transaction: async fn => {
      await c.query('begin');
      try {
        const value = await fn(wrap(c));
        await c.query('commit');
        return value;
      } catch (error) {
        await c.query('rollback');
        throw error;
      }
    },
    close: () => c.end(),
    pid: c.processID,
  });
  return wrap(client);
};

const dbName = `studio_ux_race_${randomUUID().replaceAll('-', '')}`;
const admin = await open('postgres');
let created = false;
try {
  await admin.query(`create database ${dbName}`);
  created = true;
} finally {
  await admin.close();
}

let db;
try {
  db = await open(dbName);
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
  const migrations = new URL('../../supabase/migrations/', import.meta.url);
  for (const name of (await readdir(migrations)).filter(n => n.endsWith('.sql')).sort()) {
    await db.exec(await readFile(new URL(name, migrations), 'utf8'));
  }
  assert.equal((await db.query('select inet_server_addr() as address')).rows[0].address, null,
    'race rehearsal must use a local Unix socket');

  const owner = randomUUID();
  await db.query('insert into public.owners(user_id) values ($1)', [owner]);
  await db.query(`insert into public.buffer_settings(owner_id,enabled,mode,account_id,organization_id,generation)
    values ($1,true,'live','account','org',1)`, [owner]);
  await db.query(`insert into public.buffer_channels(owner_id,channel_id,service,name,health,can_publish,can_read,checked_at,selected)
    values ($1,'test-x','twitter','X test','healthy',true,true,now(),true),
           ($1,'test-in','linkedin','LinkedIn test','healthy',true,true,now(),true)`, [owner]);

  const rpc = (role, statement, params = [], client = db) => client.transaction(async tx => {
    await tx.exec(`set local role ${role}`);
    if (role === 'authenticated') await tx.query("select set_config('request.jwt.claim.sub',$1,true)", [owner]);
    return (await tx.query(statement, params)).rows[0]?.result;
  });
  const asOwner = (...args) => rpc('authenticated', ...args);
  const asWorker = (...args) => rpc('service_role', ...args);
  const fixture = await seedBufferPreviewRaceFixture(db, owner, asOwner, asWorker);
  const { editEvent, generation } = fixture;
  const fields = { hook: 'Um gancho', summary: 'Um resumo curto.' };
  const url = 'https://blog.example/pt/artigos/manual-recovery';
  const copy = `${fields.hook}\n\n${fields.summary}\n\nVeja o post completo em:\n${url}`;
  const saved = await asWorker('select public.save_buffer_preview($1,$2,$3,0,$4,$5,$6,$7) as result',
    [owner, editEvent, 'test-x', 'live', JSON.stringify(fields), url, copy]);
  assert.equal(saved.version, 1);
  assert.equal(await asOwner('select public.owner_approve_buffer_preview($1,$2,$3,$4) as result',
    [editEvent, 'test-x', saved.previewHash, saved.version]), true);

  const [editor, worker, contender] = await Promise.all([open(dbName), open(dbName), open(dbName)]);
  try {
    await editor.exec('set role service_role');
    await worker.exec('set role service_role');
    await contender.exec('set role service_role');
    await worker.exec('begin');
    const lease = (await worker.query('select public.claim_buffer_destination() as result')).rows[0].result;
    assert.equal(lease.channelId, 'test-x');
    const staleEdit = editor.query('select public.save_buffer_preview($1,$2,$3,1,$4,$5,$6,$7) as result',
      [owner, editEvent, 'test-x', 'live', JSON.stringify({ hook: 'Troca tardia', summary: 'Resumo tardio.' }), url,
        `Troca tardia\n\nResumo tardio.\n\nVeja o post completo em:\n${url}`]);
    let blocked = false;
    for (let attempt = 0; attempt < 100; attempt++) {
      const state = (await db.query("select wait_event_type='Lock' and $2=any(pg_blocking_pids(pid)) as blocked from pg_stat_activity where pid=$1",
        [editor.pid, worker.pid])).rows[0];
      if (state?.blocked) { blocked = true; break; }
      await setTimeout(10);
    }
    await worker.exec('commit');
    assert.equal((await staleEdit).rows[0].result, null);
    assert.equal(blocked, true, 'stale editor must wait for the worker row lease');
    const afterEdit = (await db.query('select status,preview_version,approved_at,lease_token from public.buffer_destinations where event_id=$1 and channel_id=$2',
      [editEvent, 'test-x'])).rows[0];
    assert.equal(afterEdit.status, 'ready');
    assert.equal(afterEdit.preview_version, 1);
    assert.ok(afterEdit.approved_at);
    assert.equal(afterEdit.lease_token, lease.leaseToken);
    assert.equal(await asWorker('select public.finish_buffer_preview($1,$2,$3,$4,false,$5,$6,$7) as result',
      [generation.job.id, generation.job.lease_token, null, 'INVALID_PREVIEW', 'late completion', 'test-x', 'hook']), false);

    await db.query("update public.buffer_channels set selected=false where owner_id=$1 and channel_id='test-in'", [owner]);
    await db.query("update public.buffer_destinations set lease_token=null,lease_started_at=null,lease_until=null,available_at=clock_timestamp()-interval '1 second' where event_id=$1 and channel_id='test-x'", [editEvent]);
    const claims = await Promise.all([
      worker.query('select public.claim_buffer_destination() as result'),
      contender.query('select public.claim_buffer_destination() as result'),
    ]);
    assert.equal(claims.filter(result => result.rows[0].result !== null).length, 1);
    console.log('PASS native PostgreSQL: stale edit loses to worker lease; competing workers obtain one dispatch lease');
  } finally {
    await Promise.all([editor.close(), worker.close(), contender.close()]);
  }
} finally {
  await db?.close();
  if (created) {
    const cleanup = await open('postgres');
    try { await cleanup.query(`drop database ${dbName}`); }
    finally { await cleanup.close(); }
  }
}
