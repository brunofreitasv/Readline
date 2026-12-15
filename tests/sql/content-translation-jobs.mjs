import assert from 'node:assert/strict';

export async function checkContentTranslationJobs(db, { owner, other, id }) {
  const role = (name, who = '') => db.exec(`reset role; set role ${name}; set "request.jwt.claim.sub" = '${who}'`);
  const scalar = async (sql, params) => (await db.query(sql, params)).rows[0].value;
  const create = (rev = 1, content = { slogan: 'Frases para teste' }, subject = 'identity') =>
    scalar("select public.create_content_translation_request($1,$2,'pt',2,$3,$4) as value", [owner, subject, rev, JSON.stringify(content)]);
  const enqueue = (request) => scalar('select public.enqueue_content_translation($1) as value', [request]);
  const claim = () => scalar('select public.claim_job() as value');
  const read = (request) => scalar('select public.read_content_translation_preparation($1) as value',[request]);
  const result = { slogan: 'Phrases for testing' };
  const finish = (job, value = result) => db.query('select public.finish_content_translation_job($1,$2,$3)',
    [job.id, job.lease_token, JSON.stringify(value)]);
  const invalidate = () => db.query("select public.invalidate_content_translation($1,'identity')", [owner]);

  await role('service_role');
  const request = await create();
  assert.equal(await create(), request);
  await assert.rejects(create(1, { slogan: 'edited without a version' }), /CONFLICT/);
  await assert.rejects(create(3, { slogan: 'draft', site_title: 'private' }), /INVALID_CONTENT/);
  await assert.rejects(create(3, result, 'article'), /INVALID_CONTENT/);
  const pending = await enqueue(request);
  assert.equal((await enqueue(request)).id, pending.id);
  for (const pointers of [[null, null, 'content_translation'], [id, request, 'content_translation'], [id, request, 'review'], [null, request, 'review']]) {
    await assert.rejects(db.query('insert into public.jobs(owner_id,revision_id,content_request_id,kind) values ($1,$2,$3,$4)',
      [owner, ...pointers]), { code: '23514' });
  }
  const leased = await claim();
  assert.equal(leased.id, pending.id);
  assert.equal(leased.revision_id, null);
  assert.equal((await scalar('select public.check_content_translation_job($1,$2) as value', [leased.id,leased.lease_token])).id, request);
  await role('authenticated',owner);
  const runningSnapshot = await read(request);
  assert.equal(runningSnapshot.job.status,'running');
  assert.equal('lease_token' in runningSnapshot.job,false);
  assert.equal('lease_until' in runningSnapshot.job,false);
  await role('service_role');
  const attempt = `${leased.lease_token}:content_translation`;
  await assert.rejects(scalar('select public.reserve_ai_usage($1,$2,11,10) as value', [leased.id, attempt]), /BUDGET_EXCEEDED/);
  const reservation = await scalar('select public.reserve_ai_usage($1,$2,500,10000) as value', [leased.id, attempt]);
  assert.equal(await scalar('select public.reserve_ai_usage($1,$2,500,10000) as value', [leased.id, attempt]), reservation);
  await db.query('select public.settle_metered_ai_usage($1,321,123,45,0)', [reservation]);
  await assert.rejects(db.query("select public.finish_job_step($1,$2,'succeeded','{}')", [leased.id, leased.lease_token]), /INVALID_JOB_STATUS/);
  await assert.rejects(finish(leased, { ...result, shared: 'unexpected' }), /INVALID_CONTENT/);
  await finish(leased);
  assert.equal((await enqueue(request)).id, pending.id);
  await assert.rejects(finish(leased), /STALE_LEASE/);

  await role('authenticated', owner);
  assert.deepEqual(await scalar('select result as value from public.content_translation_requests where id=$1', [request]), result);
  const snapshot = await scalar('select public.read_content_translation_preparation($1) as value', [request]);
  assert.deepEqual(snapshot.request.result, result);
  assert.equal(snapshot.job.id, leased.id);
  assert.equal('lease_token' in snapshot.job, false);
  assert.equal('lease_until' in snapshot.job,false);
  assert.equal(snapshot.job.status,'succeeded');
  assert.equal((await scalar('select public.get_studio_metrics() as value')).costByKind.find((item) => item.kind === 'content_translation').microusd, 321);
  await assert.rejects(create(), /permission denied/);
  await assert.rejects(finish(leased), /permission denied/);
  await assert.rejects(db.query("update public.content_translation_requests set result='{}' where id=$1", [request]), /permission denied/);
  await role('anon');
  await assert.rejects(db.query('select source,result from public.content_translation_requests'), /permission denied/);
  await assert.rejects(scalar('select public.read_content_translation_preparation($1) as value', [request]), /permission denied/);
  await role('authenticated', other);
  assert.equal(await scalar('select public.read_content_translation_preparation($1) as value', [request]), null);
  assert.deepEqual((await db.query('select source,result from public.content_translation_requests')).rows, []);
  await role('service_role');
  await invalidate();
  assert.deepEqual(await scalar('select result as value from public.content_translation_requests where id=$1', [request]), result);
  await assert.rejects(enqueue(request), /STALE/);

  const newer = await create(2);
  const next = await enqueue(newer);
  const secondLease = await claim();
  assert.equal(next.id, secondLease.id);
  const inFlight = await scalar('select public.reserve_ai_usage($1,$2,500,10000) as value', [next.id, `${secondLease.lease_token}:content_translation`]);
  await invalidate();
  await assert.rejects(finish(secondLease), /STALE_LEASE/);
  assert.equal(await scalar('select state as value from public.ai_usage_reservations where id=$1', [inFlight]), 'uncertain');
  await db.query('select public.settle_metered_ai_usage($1,43,3,2,0)', [inFlight]);
  assert.equal(await scalar('select state as value from public.ai_usage_reservations where id=$1', [inFlight]), 'settled');
  assert.equal(await scalar('select result as value from public.content_translation_requests where id=$1', [newer]), null);

  await role('authenticated',owner);
  const staleSnapshot = await read(newer);
  assert.ok(staleSnapshot.request.invalidated_at);
  assert.equal(staleSnapshot.request.result,null);
  assert.equal(staleSnapshot.job.status,'cancelled');
  await role('service_role');

  const latest = await create(3);
  const retry = await enqueue(latest);
  for (let attempt = 1; attempt <= 3; attempt++) {
    const active = await claim();
    assert.equal(active.id, retry.id);
    assert.equal(active.attempts, attempt);
    await db.query("update public.jobs set lease_until=now()-interval '1 second' where id=$1", [active.id]);
    await assert.rejects(finish(active), /STALE_LEASE/);
  }
  assert.equal(await claim(), null);
  await role('authenticated',owner);
  const failedSnapshot = await read(latest);
  assert.equal(failedSnapshot.request.result,null);
  assert.equal(failedSnapshot.job.status,'failed');
  await role('service_role');
  const explicitRetry = await enqueue(latest);
  assert.notEqual(explicitRetry.id, retry.id);
  assert.equal(explicitRetry.attempts, 0);
  await invalidate();
  await db.exec('reset role');
  console.log('pass: private content request, lease fences, retries, ACLs, invalidation and metering');
}
