import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

const db = new PGlite();
const ownerA = '01000000-0000-4000-8000-000000000001';
const ownerB = '01000000-0000-4000-8000-000000000002';
try {
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth;
    create function auth.uid() returns uuid language sql stable as
      $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema auth to anon, authenticated, service_role;
    alter default privileges in schema public grant all on tables to service_role;
    alter default privileges in schema public grant execute on functions to service_role;
  `);
  for (const file of (await readdir('supabase/migrations')).filter(file => file.endsWith('.sql')).sort()) {
    await db.exec(await readFile('supabase/migrations/' + file, 'utf8'));
  }
  await db.exec('drop index public.one_site_owner'); // Exercise isolation beyond the single-owner installation fence.
  await db.query('insert into public.owners(user_id) values ($1), ($2)', [ownerA, ownerB]);
  await db.exec('set role anon');
  await assert.rejects(() => db.query("select public.owner_operational_metrics('24h')"), /permission denied/);
  await db.exec('set role service_role');
  await assert.rejects(() => db.query("select public.owner_operational_metrics('24h')"), /permission denied/);
  await db.exec('set role authenticated');
  await db.query("select set_config('request.jwt.claim.sub',$1,false)", [ownerA]);
  await assert.rejects(() => db.query("select public.owner_operational_metrics('1h')"), /INVALID_WINDOW/);
  const get = async (window) => (await db.query('select public.owner_operational_metrics($1) as metrics', [window])).rows[0].metrics;
  const empty = await get('24h');
  assert.deepEqual(empty.stages, []);
  assert.equal(empty.usage.costMicrousd, null);
  assert.equal(empty.delivery.published, 0);
  // Add metered usage for another owner plus expired/self usage.
  await db.exec('reset role');
  await db.query(`
    insert into public.ai_usage_months(owner_id,month) values
      ($1,date_trunc('month', now() at time zone 'UTC')::date),
      ($2,date_trunc('month', now() at time zone 'UTC')::date)
  `, [ownerA, ownerB]);
  await db.query(`
    insert into public.ai_usage_reservations(owner_id,month,attempt_key,estimated_microusd,actual_microusd,state,created_at,input_tokens)
    values
      ($1,date_trunc('month', now() at time zone 'UTC')::date,'self',40,15,'settled',now() - interval '2 days',5),
      ($2,date_trunc('month', now() at time zone 'UTC')::date,'other',40,30,'settled',now(),10)
  `, [ownerA, ownerB]);
  // Use direct historical inserts so timestamps and duplicate observations can be controlled.
  await db.query('insert into public.articles(id,owner_id) values ($1,$1),($2,$2)', [ownerA,ownerB]);
  await db.query(`
    insert into public.operational_diagnostics(
      diagnostic_id,run_id,owner_id,article_id,revision_id,event_id,destination_id,workflow,stage,outcome,code,
      duration_ms,attempt,created_at)
    select gen_random_uuid(),case when attempt_id = 1 then $1::uuid else gen_random_uuid() end,
      who,who,who,event_id,destination_id,workflow,stage,outcome,code,ms,attempt_id,now() - age
    from (values
      ($1::uuid,null::uuid,null::uuid,'review','review.gemini','retry','PROVIDER_RATE_LIMITED',10,1,interval '30 minutes'),
      ($1,null,null,'review','review.gemini','retry','PROVIDER_RATE_LIMITED',20,1,interval '29 minutes'),
      ($1,null,null,'review','review.gemini','failed','PROVIDER_UNAVAILABLE',40,2,interval '28 minutes'),
      ($1,null,null,'review','review.gemini','ok','OK',60,3,interval '27 minutes'),
      ($2,null,null,'review','review.gemini','failed','PROVIDER_UNAVAILABLE',99,1,interval '25 minutes'),
      ($1,$1,null,'distribution','distribution.preview','ok','PREVIEW_READY',10,1,interval '20 minutes'),
      ($1,$1,$1,'distribution','distribution.buffer','ok','BUFFER_DRAFT_ACCEPTED',20,1,interval '19 minutes'),
      ($1,$1,$2,'distribution','distribution.buffer','failed','BUFFER_UNKNOWN_EFFECT',30,1,interval '19 minutes'),
      ($1,$1,$1,'distribution','distribution.reconcile','ok','BUFFER_DRAFT_ACCEPTED',20,2,interval '18 minutes'),
      ($1,$1,$1,'distribution','distribution.reconcile','ok','BUFFER_SCHEDULED',30,3,interval '17 minutes'),
      ($1,$1,$1,'distribution','distribution.reconcile','ok','BUFFER_PUBLISHED',40,4,interval '72 hours'),
      ($1,$1,$2,'distribution','distribution.buffer','ok','BUFFER_PUBLISHED',40,1,interval '720 hours 1 minute')
    ) data(who,event_id,destination_id,workflow,stage,outcome,code,ms,attempt_id,age)
  `, [ownerA, ownerB]);
  for (const statement of `
    insert into public.article_revisions(id,article_id,locale,title,slug,body,hash)
      values($1,$1,'pt','Fixture','metric-fixture','Fixture body',repeat('0',64));
    insert into public.publications(id,article_id,revision_id,locale,title,slug,body,hash)
      values($1,$1,$1,'pt','Fixture','metric-fixture','Fixture body',repeat('0',64));
    insert into public.publication_outbox(event_id,article_id,publication_id,revision_id,publication_version,published_at,slug,snapshot,distribution_legacy)
      select $1,$1,$1,$1,1,published_at,slug,jsonb_build_object('contentHash',hash),false from public.publications where id=$1;
    insert into public.buffer_settings(owner_id,generation,enabled,mode,account_id,organization_id,rate_limited_until)
      values($1,1,true,'draft','test-account','test-org',now()+interval '1 hour');
    insert into public.buffer_channels(owner_id,channel_id,service,name,health,can_publish,can_read,checked_at,selected)
      values($1,'test-channel','twitter','Test channel','healthy',true,true,now(),true);
    insert into public.buffer_destinations(event_id,owner_id,account_id,organization_id,channel_id,service,channel_name,
      generation,mode,requires_approval,status,preview_text,preview_hash,available_at)
      values($1,$1,'test-account','test-org','test-channel','twitter','Test channel',1,'draft',false,'ready','Preview',repeat('1',64),now()-interval '2 minutes');
  `.split(';').filter(query => query.trim())) await db.query(statement, [ownerA]);
  await db.exec('set role authenticated');
  const current = await get('24h');
  assert.equal(current.usage.costMicrousd, null);
  assert.deepEqual(current.stages.find(stage => stage.stage === 'review.gemini'), {
    stage: 'review.gemini', failures: 1, retries: 1, blocked: 0, uncertain: 0, failureRate: 0.5,
    samples: 3, p50Ms: 40, p95Ms: 58,
  });
  const deliveryQueue = metrics => metrics.queues.find(queue => queue.queue === 'delivery');
  assert.deepEqual(deliveryQueue(current), { queue: 'delivery', backlog: 0, oldestSeconds: null });
  await db.exec('reset role');
  await db.query('update public.buffer_settings set rate_limited_until=null where owner_id=$1', [ownerA]);
  await db.exec('set role authenticated');
  const released = deliveryQueue(await get('24h'));
  assert.equal(released.backlog, 1);
  assert.ok(released.oldestSeconds >= 120);
  const bufferStage = current.stages.find(stage => stage.stage === 'distribution.buffer');
  assert.equal(bufferStage.uncertain, 1);
  assert.equal(bufferStage.failures, 0);
  assert.equal(bufferStage.failureRate, 0);
  assert.deepEqual(current.delivery, { preview: 1, draft: 1, scheduled: 1, published: 0 });
  assert.equal((await get('30d')).delivery.published, 1);
  assert.equal((await get('7d')).usage.costMicrousd, 15);
  await db.query("select set_config('request.jwt.claim.sub',$1,false)", [ownerB]);
  assert.equal((await get('30d')).usage.costMicrousd, 30);
  console.log('pass: owner-only operational metrics, windows, and missing cost');
} finally {
  await db.close();
}
