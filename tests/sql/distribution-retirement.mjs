import assert from 'node:assert/strict';

export async function seedLegacyDistribution(db, owner) {
  const { rows: [row] } = await db.query("insert into public.articles(owner_id) values ($1) returning id", [owner]);
  const sql = "insert into public.article_revisions(article_id,locale,title,slug,body,tags,hash) values ($1,'pt','Histórico','historico','Texto','{}',repeat('a',64)) returning id";
  const { rows: [revision] } = await db.query(sql, [row.id]);
  const { rows } = await db.query(`
    insert into public.jobs(owner_id,revision_id,kind,status,lease_token,lease_until,review_generation)
    values ($1,$2,'adaptation_linkedin','queued',null,null,null),
      ($1,$2,'adaptation_substack','running',gen_random_uuid(), now()+interval '1 minute',null),
      ($1,$2,'linkedin_publish','running',gen_random_uuid(), now()+interval '1 minute',null),
      ($1,$2,'review','queued',null,null,1)
    returning id,kind,lease_token
  `, [owner, revision.id]);
  const runningAdaptation = rows.find(x => x.kind === 'adaptation_substack').id;
  const runningSend = rows.find(x => x.kind === 'linkedin_publish').id;
  await db.query("insert into public.ai_usage_months(owner_id,month) values($1,'2026-12-01')", [owner]);
  await db.query(`insert into public.ai_usage_reservations(owner_id,month,job_id,attempt_key,estimated_microusd,actual_microusd,state)
    values($1,'2026-12-01',$2,'in-flight',20,null,'reserved'),($1,'2026-12-01',$2,'previous',10,8,'settled')`, [owner,runningAdaptation]);
  const { rows: [version] } = await db.query(`insert into public.channel_versions(revision_id,locale,channel,body,hash,blog_url)
    values($1,'pt','linkedin','Resumo preservado',repeat('b',64),'https://example.test/pt/artigos/historico') returning id`, [revision.id]);
  await db.query(`insert into public.linkedin_publications(job_id,version_id,owner_id,member_urn,version_hash,locale,commentary,blog_url,api_version,send_intended_at)
    values($1,$2,$3,'urn:li:person:fixture',repeat('b',64),'pt','Resumo preservado','https://example.test/pt/artigos/historico','202601',now())`,
    [runningSend,version.id,owner]);
  await db.query(`insert into public.linkedin_connections(owner_id,member_urn,encrypted_token,expires_at,scopes)
    values ($1,'urn:li:person:fixture','synthetic encrypted historical token',now(),'{w_member_social}')`, [owner]);
  return { revisionId: revision.id, jobs: rows };
}

export async function checkDistributionRetirement(db, seed, owner) {
  for (const [name, role] of [
    ['public.begin_linkedin_send(uuid,uuid,text)', 'service_role'],
    ['public.approve_linkedin(uuid,uuid,text,text,text,text)', 'service_role'],
    ['public.worker_create_channel_version(uuid,uuid,text,text,text)', 'service_role'],
    ['public.claim_linkedin_oauth_state(uuid,text)', 'service_role'],
    ['public.create_channel_version(uuid,text,text,text,text,uuid)', 'authenticated'],
  ]) assert.equal((await db.query('select has_function_privilege($1,$2,\'execute\') as allowed', [role,name])).rows[0].allowed, false, name);
  assert.equal((await db.query("select has_table_privilege('service_role','public.linkedin_connections','select') as allowed")).rows[0].allowed, false);
  const { rows } = await db.query("select kind,status,lease_token from public.jobs where revision_id=$1 order by kind", [seed.revisionId]);
  assert.deepEqual(rows.map(x => [x.kind,x.status,x.lease_token]), [
    ['adaptation_linkedin','cancelled',null], ['adaptation_substack','cancelled',null],
    ['linkedin_publish','uncertain',null], ['review','queued',null],
  ]);
  await assert.rejects(db.query(
    "update public.jobs set status='queued' where revision_id=$1 and kind='linkedin_publish'", [seed.revisionId]), /DISTRIBUTION_RETIRED/);
  await db.transaction(async tx => {
    await tx.exec('set local role authenticated');
    await tx.query("select set_config('request.jwt.claim.sub',$1,true)", [owner]);
    await assert.rejects(tx.query("select public.enqueue_job('adaptation_substack',$1)", [seed.revisionId]), /INVALID_JOB_KIND/);
  }).catch(error => { if (error.code !== '25P02') throw error; });
  const oldLease = seed.jobs.find(x => x.kind === 'adaptation_substack');
  await assert.rejects(db.query("select public.finish_job_step($1,$2,'succeeded','{}',null,false,'[]')",
    [oldLease.id,oldLease.lease_token]), /STALE_LEASE/);
  assert.deepEqual((await db.query(`select attempt_key,state,actual_microusd from public.ai_usage_reservations
    where job_id=$1 order by attempt_key`, [oldLease.id])).rows, [
    { attempt_key: 'in-flight', state: 'uncertain', actual_microusd: null },
    { attempt_key: 'previous', state: 'settled', actual_microusd: 8 },
  ]);
  assert.equal((await db.query("select count(*)::int as count from public.linkedin_connections")).rows[0].count, 1);
  assert.deepEqual((await db.query(`select commentary,external_id from public.linkedin_publications
    where job_id = $1 and send_intended_at is not null`, [seed.jobs.find(x=>x.kind==='linkedin_publish').id])).rows,
    [{ commentary: 'Resumo preservado', external_id: null }]);
  const claim = await db.query('select public.claim_job() as job');
  assert.equal(claim.rows[0].job.kind, 'review');
}
