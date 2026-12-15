import assert from 'node:assert/strict';

export async function checkCanonicalEditorial(db, { owner, other }) {
  const hash = 'a'.repeat(64);
  const secondHash = 'b'.repeat(64);
  const value = async (sql, args) => (await db.query(sql, args)).rows[0]?.value;
  const role = (name, user = '') => db.exec(`reset role; set role ${name}; set "request.jwt.claim.sub" = '${user}'`);
  const asOwner = () => role('authenticated', owner);
  const save = (article, locale, slug, head = null, source = null, digest = hash) => value(
    "select public.save_article_revision_v2($1,$2,'Original',$3,'Draft',array[]::text[],$4,$5,$6) as value",
    [article, locale, slug, digest, source, head]);
  const articleOf = (revision) => value('select article_id as value from public.article_revisions where id=$1', [revision]);
  const publish = (revision, digest = hash, findings = []) => value(
    'select public.approve_and_publish($1,$2,$3) as value', [revision, digest, findings]);
  const snapshots = async (article) => (await db.query('select * from public.publications where article_id=$1 order by locale', [article])).rows;
  const approval = (revision) => value('select to_jsonb(a) as value from public.publication_approvals a where revision_id=$1', [revision]);
  const findingLocks = (revision) => value(`
    with key as (select hashtextextended($1::text, 180018) as id)
    select count(*)::int as value from pg_locks l cross join key
    where l.pid = pg_backend_pid() and l.locktype = 'advisory' and l.mode = 'ExclusiveLock' and l.granted
      and l.objsubid = 1 and l.classid::bigint = ((key.id >> 32) & 4294967295)
      and l.objid::bigint = (key.id & 4294967295)
  `, [revision]);
  const transaction = async (operation) => {
    await db.exec('begin');
    try {
      await operation();
      await db.exec('commit');
    } catch (error) {
      await db.exec('rollback');
      throw error;
    }
  };

  await db.query('insert into public.owners(user_id) values ($1)', [owner]);
  await asOwner();
  const pt = await save(null, 'pt', 'canonical-pt');
  const en = await save(null, 'en', 'canonical-en');
  const ptArticle = await articleOf(pt);
  const enArticle = await articleOf(en);
  // Neither article has a target, queue/worker activity, or a pair review.
  const [ptResult, enResult] = await Promise.allSettled([publish(pt), publish(en)]);
  assert.deepEqual([ptResult, enResult].map((result) =>
    result.status === 'fulfilled' ? result.status : result.reason?.message), ['fulfilled', 'fulfilled'],
  'PT-only and EN-only release without translation, pair review or worker');
  const first = ptResult.value;
  const firstSnapshot = (await snapshots(ptArticle))[0];
  assert.equal(await publish(pt), first);
  assert.deepEqual(await snapshots(ptArticle), [firstSnapshot]);
  assert.equal((await snapshots(enArticle))[0].locale, 'en');
  assert.equal(await value('select count(*)::int as value from public.jobs'), 0);
  await assert.rejects(publish(pt, secondHash), /STALE/);
  await role('authenticated', other);
  await assert.rejects(publish(pt), /UNAUTHORIZED/);
  await role('anon');
  await assert.rejects(publish(pt), { code: '42501' });
  await asOwner();
  await assert.rejects(db.query('update public.publications set body = \'forged\' where id=$1', [first]), { code: '42501' });
  await assert.rejects(db.query('update public.articles set source_locale=\'en\' where id=$1', [ptArticle]), { code: '42501' });
  await assert.rejects(save(ptArticle, 'en', 'wrong-locale', null, pt), /ORIGINAL_ONLY/);
  await assert.rejects(db.query('select public.promote_article_source($1,\'en\',$2,$2,$3)', [ptArticle,pt,hash]), { code: '42501' });
  await assert.rejects(db.query('select public.prepare_article_translation($1,null)', [pt]), { code: '42501' });
  await assert.rejects(db.query("select public.enqueue_job('translation',$1)", [pt]), /INVALID_JOB_KIND/);
  await assert.rejects(db.query("select public.save_article_explicit_target_slug($1,'en','Target','x','Copy','{}',$2,$3,null)", [ptArticle,secondHash,pt]), { code: '42501' });

  // A withdrawn revision can be explicitly released again, but only the
  // current release's acknowledgement belongs in its durable approval.
  const enSnapshot = (await snapshots(enArticle))[0];
  const firstApproval = await approval(en);
  await db.query("select public.unpublish_article($1,'en')", [enArticle]);
  await role('service_role');
  await db.query("update public.publication_approvals set approved_at='2000-01-01' where revision_id=$1", [en]);
  await asOwner();
  const review = await value("select public.enqueue_job('review',$1) as value", [en]);
  await role('service_role');
  const reviewLease = await value('select public.claim_job() as value');
  assert.equal(reviewLease.id, review.id);
  const newFinding = '00000000-0000-4000-8000-000000000018';
  let workerLockCount;
  await transaction(async () => {
    await db.query("select public.finish_job_step($1,$2,'succeeded','{}',null,false,$3)", [
      review.id, reviewLease.lease_token, JSON.stringify([{ id: newFinding, quote: 'Draft', category: 'fact',
        status: 'inconclusive', explanation: '', suggestion: null, evidence: [] }]),
    ]);
    workerLockCount = await findingLocks(en);
  });
  await asOwner();
  await assert.rejects(publish(en), /FINDINGS_UNACKNOWLEDGED/);
  let publisherLockCount;
  await transaction(async () => {
    assert.equal(await publish(en, hash, [newFinding]), enSnapshot.id);
    publisherLockCount = await findingLocks(en);
  });
  const secondApproval = await approval(en);
  assert.equal(secondApproval.id, firstApproval.id);
  assert.deepEqual({
    acknowledged: secondApproval.acknowledged_finding_ids, workerLockCount, publisherLockCount,
  }, { acknowledged: [newFinding], workerLockCount: 1, publisherLockCount: 1 },
  'a new release records current acknowledgements, and actual worker completion and publication use the same revision lock');
  assert.notEqual(new Date(secondApproval.approved_at).getUTCFullYear(), 2000);
  assert.notEqual((await snapshots(enArticle))[0].published_at.getTime(), enSnapshot.published_at.getTime());
  assert.equal(await findingLocks(en), 0, 'transaction lock releases on commit');
  const laterFinding = '00000000-0000-4000-8000-000000000019';
  await transaction(async () => {
    await db.query("insert into public.review_findings(id,revision_id,status) values($1,$2,'supported')", [laterFinding,en]);
    assert.equal(await findingLocks(en), 1, 'owner direct insert takes the same revision fence');
    assert.equal(await findingLocks(pt), 0, 'the fence is scoped to the reviewed revision');
  });
  const secondSnapshot = (await snapshots(enArticle))[0];
  await save(enArticle, 'en', 'canonical-en-new-draft', en, null, secondHash);
  assert.equal(await publish(en), enSnapshot.id, 'active exact retry has no effect even with new findings and a later private head');
  assert.deepEqual(await approval(en), secondApproval);
  assert.deepEqual((await snapshots(enArticle))[0], secondSnapshot);

  // Simulate externally unchanged 0017 snapshots and queued work without
  // calling any provider or requiring a worker. Their lifecycle is Task 2.
  await role('service_role');
  const target = await value(
    "insert into public.article_revisions(article_id,locale,title,slug,body,tags,hash,source_revision_id,source_pt_revision_id) values ($1,'en','Legacy','legacy-en','Legacy edition','{}',$2,$3,$3) returning id as value",
    [ptArticle,secondHash,pt]);
  await db.query("insert into public.article_heads(article_id,locale,revision_id) values($1,'en',$2)", [ptArticle,target]);
  await db.query("insert into public.publications(article_id,revision_id,locale,title,slug,body,tags,hash,source_revision_id,source_pt_revision_id) values($1,$2,'en','Legacy','legacy-en','Legacy edition','{}',$3,$4,$4)", [ptArticle,target,secondHash,pt]);
  await db.query("insert into public.jobs(owner_id,revision_id,kind,available_at) values($1,$2,'translation','infinity')", [owner,pt]);
  const legacy = (await snapshots(ptArticle))[0];
  const legacyFinding = await value("insert into public.review_findings(revision_id,status,quote,suggestion) values($1,'inconclusive','Legacy','Changed') returning id as value", [target]);
  await asOwner();
  await assert.rejects(publish(target, secondHash), /ORIGINAL_ONLY/);
  await assert.rejects(save(ptArticle, 'en', 'legacy-en', null, pt), /ORIGINAL_ONLY/);
  assert.equal(await value('select body as value from public.article_revisions where id=$1', [target]), 'Legacy edition');
  await assert.rejects(db.query("select public.decide_review_finding($1,'accepted','Changed edition',$2)", [legacyFinding, hash]), /ORIGINAL_ONLY/);
  await role('authenticated', other);
  assert.equal(await value('select body as value from public.article_revisions where id=$1', [target]), undefined);
  await asOwner();
  const updated = await save(ptArticle,'pt','canonical-pt-new',pt,null,secondHash);
  await role('service_role');
  const finding = await value("insert into public.review_findings(revision_id,status,quote) values($1,'inconclusive','Draft') returning id as value", [updated]);
  await asOwner();
  await assert.rejects(publish(updated), /STALE/);
  await assert.rejects(publish(updated,secondHash), /FINDINGS_UNACKNOWLEDGED/);
  await assert.rejects(publish(updated,secondHash,[updated]), /FINDINGS_UNACKNOWLEDGED/);
  assert.equal(await publish(updated,secondHash,[finding]), first);
  assert.deepEqual((await snapshots(ptArticle))[0], legacy);
  assert.equal((await snapshots(ptArticle))[1].slug, 'canonical-pt-new');
  await assert.rejects(publish(pt), /STALE/);
  const conflicting = await save(null,'pt','canonical-pt-new');
  await assert.rejects(publish(conflicting), { code: '23505' });
  await db.query("select public.unpublish_article($1,'pt')", [ptArticle]);
  assert.deepEqual(await snapshots(ptArticle), [], 'withdrawing the original also withdraws live editions');
  await db.query('select public.soft_delete_article($1)', [ptArticle]);
  await assert.rejects(publish(updated,secondHash,[finding]), /NOT_FOUND/);
}
