import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';

export async function checkEditorialReviewV2(db, { owner, other }) {
  await db.exec('begin');
  try {
    const role = (name, user = '') => db.exec(`reset role; set role ${name}; set "request.jwt.claim.sub" = '${user}'`);
    const value = async (sql, args) => (await db.query(sql, args)).rows[0]?.value;
    const hash = 'a'.repeat(64);
    const ownerRole = () => role('authenticated', owner);
    const save = (article, expected, body) => value(
      "select public.save_article_revision_v2($1,'pt','Original','editorial-v2',$2,'{one,two}',$3,null,$4) as value", [article, body, hash, expected]);
    const enqueue = (revision) => value("select public.enqueue_job('review',$1) as value", [revision]);
    const publish = (revision, ids = [], jobId = null, status = null) => value(
      'select public.approve_and_publish_review_v2($1,$2,$3,$4,$5) as value',[revision, hash, ids, jobId, status]);
    const publishLegacy = (revision, ids = []) => value('select public.approve_and_publish($1,$2,$3) as value',[revision, hash, ids]);
    const finish = (job, lease, status, checkpoint, findings) => db.query(
      'select public.finish_job_step($1,$2,$3,$4,null,false,$5)', [job, lease, status, JSON.stringify(checkpoint), JSON.stringify(findings)]);
    const apply = (rev, expectedHash, ids, body, digest) => value(
      'select public.apply_editorial_suggestions($1,$2,$3,$4,$5) as value', [rev, expectedHash, ids, body, digest]);
    const rejects = async (fn, reason) => {
      await db.exec('savepoint expected_failure');
      try { await assert.rejects(fn, reason); }
      finally { await db.exec('rollback to expected_failure; release expected_failure'); }
    };
    await db.query('insert into public.owners(user_id) values ($1) on conflict do nothing', [owner]);
    await ownerRole();
    const old = await save(null, null, 'Published.');
    const article = await value('select article_id as value from public.article_revisions where id=$1', [old]);
    const pub = await publish(old);
    const revision = await save(article, old, '😀 Alpha beta gamma. repeat repeat End.');
    const job = await enqueue(revision);
    await rejects(() => publish(revision), /REVIEW_ACTIVE/);
    assert.equal(await publish(old), pub, 'exact already-live retry still succeeds');
    await role('service_role');
    const lease = await value('select public.claim_job() as value');
    assert.equal(lease.id, job.id);
    const editorial = (quote, suggestion) => ({
      id: randomUUID(), quote, suggestion, explanation: 'Preserve voice', evidence: [],
      category: 'opinion', status: 'inconclusive', phase: 'editorial', editorialCategory: 'clarity', outcome: 'suggestion',
    });
    const a = editorial('Alpha beta', 'New alpha');
    const b = editorial(' gamma.', '');
    const overlap = editorial('beta gamma.', 'Alternate');
    const ambiguous = editorial('repeat', 'single');
    const noop = editorial('End.', 'End.');
    const cp = { version: 2, nextPhase: 'claims', editorialStatus: 'completed', factualStatus: 'pending', cursor: 0, claims: [], calls: [] };
    await rejects(() => finish(job.id, randomUUID(), 'queued', cp, [a]), /STALE_LEASE/);
    await finish(job.id, lease.lease_token, 'queued', cp, [a, b, overlap, ambiguous, noop]);
    await ownerRole();
    await db.exec('savepoint legacy_writer');
    await role('service_role');
    const legacyFinding = randomUUID();
    await db.query(`insert into public.review_findings(id,job_id,revision_id,quote,suggestion,status)
      values($1,$2,$3,'End.','Changed.','inconclusive')`, [legacyFinding,job.id,revision]);
    await ownerRole();
    await rejects(() => db.query("select public.decide_review_finding($1,'accepted',$2,$3)",
      [legacyFinding,'😀 Alpha beta gamma. repeat repeat Changed.','f'.repeat(64)]), { code: '42501' });
    await db.exec('rollback to legacy_writer; release legacy_writer');
    await rejects(() => publish(revision), /REVIEW_ACTIVE/);
    await rejects(() => finish(job.id, lease.lease_token, 'succeeded', cp, []), { code: '42501' });
    await role('service_role');
    const secondLease = await value('select public.claim_job() as value');
    assert.equal(secondLease.id, job.id);
    await rejects(() => finish(job.id, lease.lease_token, 'succeeded', cp, []), /STALE_LEASE/);
    const reservation = await value('select public.reserve_ai_usage($1,$2,100,1000) as value', [job.id, secondLease.lease_token + ':review:claims']);
    await db.query("update public.jobs set lease_until=now() - interval '1 second' where id=$1", [job.id]);
    await rejects(() => finish(job.id, secondLease.lease_token, 'succeeded', cp, []), /STALE_LEASE/);
    await ownerRole();
    await db.query('select public.cancel_job($1)', [job.id]);
    await role('service_role');
    await rejects(() => finish(job.id, lease.lease_token, 'succeeded', cp, []), /STALE_LEASE/);
    assert.equal(await value('select state as value from public.ai_usage_reservations where id=$1', [reservation]), 'uncertain');
    await ownerRole();
    await rejects(() => publish(revision, [], job.id, 'cancelled'), /FINDINGS_UNACKNOWLEDGED/);
    const output = '😀 New alpha repeat repeat End.';
    const digest = createHash('sha256').update(JSON.stringify({ articleId: article, locale: 'pt',
      title: 'Original', slug: 'editorial-v2', body: output, tags: ['one','two'], sourceRevisionId: null })).digest('hex');
    await rejects(() => apply(revision, 'b'.repeat(64), [a.id], output, digest), /STALE/);
    await rejects(() => apply(revision, hash, [a.id, randomUUID()], output, digest), /INVALID_SELECTION/);
    await rejects(() => apply(revision, hash, [a.id, a.id], output, digest), /INVALID_SELECTION/);
    await rejects(() => apply(revision, hash, [a.id, overlap.id], output, digest), /OVERLAPPING_SPANS/);
    await rejects(() => apply(revision, hash, [ambiguous.id], output, digest), /AMBIGUOUS_QUOTE/);
    await rejects(() => apply(revision, hash, [noop.id], output, digest), /NO_CHANGE/);
    await rejects(() => apply(revision, hash, [a.id, b.id], 'forged', digest), /BODY_MISMATCH/);
    await rejects(() => apply(revision, hash, [a.id, b.id], output, hash), /HASH_MISMATCH/);
    await rejects(() => db.query("select public.decide_review_finding($1,'accepted',$2,$3)", [a.id, output, digest]), { code: '42501' });
    await role('authenticated', other);
    assert.equal(await value('select auth.uid() as value'), other);
    await rejects(() => apply(revision, hash, [a.id, b.id], output, digest), /UNAUTHORIZED/);
    await role('anon');
    await rejects(() => apply(revision, hash, [a.id, b.id], output, digest), { code: '42501' });
    await role('service_role');
    await rejects(() => apply(revision, hash, [a.id, b.id], output, digest), { code: '42501' });
    await ownerRole();
    // A second same-revision review supersedes the original suggestion set
    // even if it is cancelled before it returns any suggestions.
    await db.exec('savepoint superseded_review');
    const newer = await enqueue(revision);
    assert.equal(newer.review_generation, job.review_generation + 1);
    assert.equal((await enqueue(revision)).review_generation, newer.review_generation);
    await role('service_role');
    await db.query("update public.jobs set created_at=created_at - interval '1 second' where id=$1", [newer.id]);
    await ownerRole();
    await rejects(() => apply(revision, hash, [a.id, b.id], output, digest), /REVIEW_ACTIVE/);
    await db.query('select public.cancel_job($1)', [newer.id]);
    await rejects(() => apply(revision, hash, [a.id, b.id], output, digest), /INVALID_SELECTION/);
    await db.exec('rollback to superseded_review; release superseded_review');
    // An older confirmation must not authorize a newer terminal review
    // even if it added no findings. Probe the old contract before replacing it.
    await db.exec('savepoint stale_approval');
    const newerReview = await enqueue(revision);
    await db.query('select public.cancel_job($1)', [newerReview.id]);
    await rejects(() => publishLegacy(revision, [a.id,b.id,overlap.id,ambiguous.id,noop.id]), { code: '42501' });
    await rejects(() => publish(revision, [a.id,b.id,overlap.id,ambiguous.id,noop.id], job.id, 'cancelled'), /REVIEW_STALE/);
    await rejects(() => publish(revision), /REVIEW_STALE/);
    await rejects(() => publish(revision, [], newerReview.id, 'succeeded'), /REVIEW_STALE/);
    await rejects(() => publish(revision, [a.id], newerReview.id, 'cancelled'), /FINDINGS_UNACKNOWLEDGED/);
    assert.equal(await publish(revision, [], newerReview.id, 'cancelled'), pub);
    assert.equal(await publish(revision, [], job.id, 'cancelled'), pub, 'exact-live retry has no new side effect');
    await db.exec('rollback to stale_approval; release stale_approval');
    const next = await apply(revision, hash, [b.id, a.id], output, digest);
    assert.equal(await value('select body as value from public.article_revisions where id=$1', [next]), output);
    assert.equal(await value('select revision_id as value from public.article_heads where article_id=$1', [article]), next);
    assert.equal(await value("select count(*)::int as value from public.review_findings where revision_id=$1 and decision='accepted' and accepted_revision_id=$2", [revision, next]), 2);
    assert.equal(await value('select count(*)::int as value from public.review_findings where revision_id=$1', [revision]), 5);
    assert.equal(await value('select revision_id as value from public.publications where id=$1', [pub]), old);
    await rejects(() => apply(revision, hash, [a.id, b.id], output, digest), /STALE/);
    await rejects(() => enqueue(revision), /STALE/);
  } finally { await db.exec('rollback; reset role'); }
}
