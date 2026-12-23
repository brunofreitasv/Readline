import assert from 'node:assert/strict';

export async function checkScopedReviewJobs(db, { owner, other }) {
  await db.exec('begin');
  try {
    const role = (name, user = '') => db.exec(`reset role; set role ${name}; set "request.jwt.claim.sub" = '${user}'`);
    const one = async (sql, args) => (await db.query(sql, args)).rows[0]?.value;
    const save = (article, head, body) => one(
      "select public.save_article_revision_v2($1,'pt','Scoped','scoped-review',$2,'{}',$3,null,$4) as value",
      [article,body,'6'.repeat(64),head]);
    const enqueue = (revision, phase, payload = {}) =>
      one('select public.enqueue_scoped_review($1,$2,$3) as value', [revision,phase,JSON.stringify(payload)]);
    const attempts = revision => one('select public.owner_review_attempts($1) as value', [revision]);
    const fails = async (fn, reason) => {
      await db.exec('savepoint rejected');
      try { await assert.rejects(fn, reason); }
      finally { await db.exec('rollback to rejected; release rejected'); }
    };
    await db.query('insert into public.owners(user_id) values ($1),($2) on conflict do nothing', [owner, other]);
    await role('authenticated', owner);
    const initial = await save(null, null, 'Editorial facts.');
    const article = await one('select article_id as value from public.article_revisions where id=$1', [initial]);
    await fails(() => enqueue(initial, 'full'), /INVALID_REVIEW_PHASE/);
    await fails(() => enqueue(initial, 'editorial', { autoEditorialDraft: true }), /INVALID_REVIEW_OPTIONS/);
    await fails(() => enqueue(initial, 'factual', { reviewOptions: [] }), /INVALID_REVIEW_OPTIONS/);

    const editorial = await enqueue(initial, 'editorial');
    assert.equal(await enqueue(initial, 'editorial'), editorial);
    await fails(() => enqueue(initial, 'factual'), /REVIEW_ACTIVE/);
    assert.equal((await attempts(initial)).editorial.jobId, editorial);
    assert.equal((await attempts(initial)).factual, null);
    await role('authenticated', other);
    await fails(() => enqueue(initial, 'editorial'), /UNAUTHORIZED/);
    await role('service_role');
    await fails(() => enqueue(initial, 'editorial'), { code: '42501' });
    const leased = await one('select public.claim_job() as value');
    assert.equal(leased.id, editorial);
    assert.equal(leased.review_scope, 'editorial');
    assert.deepEqual(leased.payload, { autoEditorialDraft: true });
    await db.query("select public.finish_job_step($1,$2,'succeeded',$3)", [
      leased.id, leased.lease_token, JSON.stringify({ version:2, nextPhase:'done', editorialStatus:'completed' }),
    ]);

    await role('authenticated', owner);
    const next = await save(article, initial, 'Edited facts after editorial review.');
    await fails(() => enqueue(initial, 'factual'), /STALE/);
    const options = { reviewOptions: { sources: ['Git public history'], recheck: false } };
    const factual = await enqueue(next, 'factual', options);
    assert.equal(await enqueue(next, 'factual', options), factual);
    await fails(() => enqueue(next, 'factual', { reviewOptions: { sources: [], recheck: true } }), /REVIEW_ACTIVE/);
    assert.equal((await attempts(next)).factual.jobId, factual);
    assert.equal((await attempts(next)).editorial, null);
    await role('service_role');
    const factsLease = await one('select public.claim_job() as value');
    assert.equal(factsLease.id, factual);
    assert.equal(factsLease.review_scope, 'factual');
    assert.deepEqual(factsLease.payload, options);
  } finally {
    await db.exec('rollback');
  }
}
