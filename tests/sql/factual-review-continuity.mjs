import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

export async function checkFactualReviewContinuity(db, { owner, other }) {
  await db.exec('begin');
  try {
    const role = (name, user = '') => db.exec(`reset role; set role ${name}; set "request.jwt.claim.sub" = '${user}'`);
    const one = async (sql, args) => (await db.query(sql, args)).rows[0]?.value;
    const hash = '2'.repeat(64);
    const save = (article, head, body) => one(
      "select public.save_article_revision_v2($1,'pt','Teste','fact-review',$2,'{}',$3,null,$4) as value", [article,body,hash,head]);
    const fails = async (fn, reason) => {
      await db.exec('savepoint failed_call');
      try { await assert.rejects(fn, reason); }
      finally { await db.exec('rollback to failed_call; release failed_call'); }
    };
    await db.query('insert into public.owners(user_id) values ($1),($2) on conflict do nothing', [owner, other]);
    await role('authenticated', owner);
    const body = 'Abertura.\n\n## História\n\nGit surgiu em 2015.\n\nFecho original.';
    const initial = await save(null, null, body);
    const article = await one('select article_id as value from public.article_revisions where id=$1', [initial]);
    const job = await one("select public.enqueue_job('review',$1) as value", [initial]);
    const warning = randomUUID();
    await role('service_role');
    const leased = await one('select public.claim_job() as value');
    assert.equal(leased.id, job.id);
    const finding = {
      id:warning, quote:'Git surgiu em 2015.', category:'fact', status:'contradicted', phase:'factual', outcome:'challenged',
      suggestion:'Git surgiu em 2005.', explanation:'Ano incorreto.', evidence:[{url:'https://git-scm.com/book',title:'Git',excerpt:'Git was created in 2005.',consultedAt:'2026-12-17T00:00:00Z',supportId:'1',relation:'challenges',provenance:'tavily_snippet'}],
    };
    await fails(() => db.query("select public.finish_job_step($1,$2,'succeeded','{}',null,false,$3)",
      [job.id, leased.lease_token, JSON.stringify([{...finding,evidence:[]}])]), {code:'23514'});
    await db.query(`select public.finish_job_step($1,$2,'queued','{"version":2}',null,false,$3)`,
      [job.id, leased.lease_token, JSON.stringify([finding])]);
    await role('authenticated', owner);
    const edited = await save(article, initial, body.replace('Fecho original.', 'Novo fecho.'));
    const continuity = (id) => one('select public.owner_review_continuity($1) as value', [id]);
    assert.deepEqual((await continuity(edited)).map((f) => [f.id,f.sourceRevisionId,f.contextChanged,f.suggestion]), [[warning,initial,false,'Git surgiu em 2005.']]);
    // This warning was committed during a nonterminal phase. It must
    // block publication of the newly edited draft even before the old job ends.
    const requirements = () => one('select public.owner_publication_requirements($1) as value', [edited]);
    const pending = await requirements();
    assert.deepEqual(pending.ids, [warning]);
    assert.equal(pending.gap, false);
    assert.equal(pending.incomplete, true);
    const pendingLifecycle = await one('select public.owner_publication_lifecycle($1) as value',[article]);
    await role('service_role');
    const effects = await one('select public.owner_publication_effects($1,$2,null) as value', [owner,article]);
    const attestation = await one('select public.attest_publication_effects($1,$2,$3,null) as value', [owner,edited,effects.token]);
    await role('authenticated', owner);
    await fails(() => one('select public.approve_and_publish_review_v5($1,$2,$3,null,null,$4,false,$5,$6,$7) as value',
      [edited,hash,[],pendingLifecycle.lifecycleToken,pending.token,effects.token,attestation]), /FINDINGS_UNACKNOWLEDGED/);
    await db.query('select public.cancel_job($1)',[job.id]);
    const followup = await one("select public.enqueue_job('review',$1) as value", [edited]);
    const prior = (id, lease) => one('select public.review_prior_claims($1,$2) as value', [id,lease]);
    await fails(() => prior(followup.id, randomUUID()), {code:'42501'});
    await role('service_role');
    const followupLease = await one('select public.claim_job() as value');
    assert.equal(followupLease.id, followup.id);
    await fails(() => prior(followup.id, randomUUID()), /STALE_LEASE/);
    assert.deepEqual(await prior(followup.id, followupLease.lease_token), [
      { quote:'Git surgiu em 2015.',outcome:'challenged',sourceRevisionId:initial },
    ]);
    await role('authenticated', owner);
    await db.query('select public.cancel_job($1)',[followup.id]);
    const lifecycle = await one('select public.owner_publication_lifecycle($1) as value', [article]);
    const cancelled = await requirements();
    assert.deepEqual(cancelled.ids, [warning]);
    assert.equal(cancelled.gap, false);
    assert.equal(cancelled.incomplete, true);
    const publish = (ids, acknowledgedGap) => one("select public.approve_and_publish_review_v5($1,$2,$3,$4,'cancelled',$5,$6,$7,$8,$9) as value",
      [edited,hash,ids,followup.id,lifecycle.lifecycleToken,acknowledgedGap,cancelled.token,effects.token,attestation]);
    await fails(() => publish([], false), /FINDINGS_UNACKNOWLEDGED/);
    const live = await publish([warning], false);
    assert.equal(await publish([warning], false), live);
    await fails(() => publish([], false), /PUBLICATION_STALE/);
    const changed = await save(article, edited, body.replace('## História','## Exemplos de datas erradas'));
    assert.deepEqual((await continuity(changed)).map((f) => [f.id,f.contextChanged,f.suggestion]), [[warning,true,null]]);
    await fails(() => continuity(edited), /STALE/);
    const staleJob = await one("select public.enqueue_job('review',$1) as value", [changed]);
    const repeated = await save(article, changed, body + '\n\nGit surgiu em 2015.');
    assert.equal((await continuity(repeated))[0].contextChanged, true);
    await role('service_role');
    const staleLease = await one('select public.claim_job() as value');
    assert.equal(staleLease.id, staleJob.id);
    await fails(() => prior(staleJob.id,staleLease.lease_token), /STALE_REVISION/);
    await db.query("select public.finish_job_step($1,$2,'failed','{}','STALE_REVISION',false,'[]')",[staleJob.id,staleLease.lease_token]);
    await role('authenticated', owner);
    const ambiguousJob = await one("select public.enqueue_job('review',$1) as value", [repeated]);
    await role('service_role');
    const ambiguousLease = await one('select public.claim_job() as value');
    assert.equal(ambiguousLease.id, ambiguousJob.id);
    const ambiguousSupport = {...finding,id:randomUUID(),status:'supported',outcome:'supported',suggestion:null};
    await db.query("select public.finish_job_step($1,$2,'succeeded','{}',null,false,$3)", [
      ambiguousJob.id,ambiguousLease.lease_token,JSON.stringify([ambiguousSupport]),
    ]);
    await role('authenticated', owner);
    assert.deepEqual((await continuity(repeated)).map((f) => f.id),[warning]);
    await role('authenticated', other);
    await fails(() => continuity(changed), /UNAUTHORIZED/);
    await role('anon');
    await fails(() => continuity(changed), {code:'42501'});
  } finally {
    await db.exec('rollback');
  }
}
