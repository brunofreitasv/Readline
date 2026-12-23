import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const db = new PGlite();
try {
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role bypassrls;
    create schema auth;
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
    $$;
    grant usage on schema auth to anon, authenticated, service_role;
  `);
  const migrations = 'supabase/migrations';
  for (const name of readdirSync(migrations).filter(name => name.endsWith('.sql')).sort()) {
    await db.exec(readFileSync(`${migrations}/${name}`, 'utf8'));
  }

  await db.exec('drop index public.one_site_owner');
  const [owner, other, article, revision, oldJob, job, hunk] = Array.from({ length: 7 }, () => randomUUID());
  await db.query('insert into public.owners(user_id) values ($1),($2)', [owner, other]);
  await db.query("insert into public.articles(id,owner_id,source_locale) values ($1,$2,'pt')", [article, owner]);
  await db.query(`insert into public.article_revisions(id,article_id,locale,title,slug,body,hash)
    values ($1,$2,'pt','Fixture','fixture','Original.',repeat('a',64))`, [revision, article]);
  await db.query("insert into public.article_heads(article_id,locale,revision_id) values ($1,'pt',$2)", [article, revision]);
  const addJob = (id, generation) => db.query(`insert into public.jobs(id,owner_id,revision_id,kind,status,review_scope,review_generation,payload,checkpoint)
    values ($1,$2,$3,'review','succeeded','editorial',$4,'{"autoEditorialDraft":true}', '{"version":2,"editorialStatus":"completed"}')`,
  [id, owner, revision, generation]);
  await addJob(oldJob, 1);
  await addJob(job, 2);

  const rpc = (role, sql, params = [], userId = owner) => db.transaction(async tx => {
    await tx.exec('set local role ' + role);
    if (role === 'authenticated') await tx.query("select set_config('request.jwt.claim.sub',$1,true)", [userId]);
    return (await tx.query(sql, params)).rows[0]?.result;
  });
  const plan = { jobId: job, revisionId: revision, hunks: [{ id: hunk, start: 0, before: 'Original', after: 'Revisado' }], revertedIds: [], deferredCount: 0 };
  const saveReview = (token, body, review = plan, role = 'authenticated', userId = owner) => rpc(role,
    'select public.save_editorial_working_draft($1,$2,$3,$4,$5) as result', [revision, review.jobId, token, body, JSON.stringify(review)], userId);
  const write = (token, body, checkpoint = false, title = 'Fixture') => rpc('authenticated',
    "select public.save_working_article($1,'pt',$6,'fixture',$2,'{}',repeat('b',64),$3,$4,$5) as result",
    [article, body, revision, token, checkpoint, title]);
  const working = () => db.query("select body,editorial_review,title from public.article_working_drafts where article_id=$1", [article]).then(r => r.rows[0]);
  const revisions = () => db.query('select body from public.article_revisions where article_id=$1', [article]).then(r => r.rows);

  await assert.rejects(saveReview(null, 'Revisado.', plan, 'anon'), { code: '42501' });
  await assert.rejects(saveReview(null, 'Revisado.', plan, 'service_role'), { code: '42501' });
  await assert.rejects(saveReview(null, 'Revisado.', plan, 'authenticated', other), { message: 'NOT_FOUND' });
  await assert.rejects(saveReview(null, 'Revisado.', { ...plan, jobId: oldJob }), { message: 'STALE' });
  await assert.rejects(saveReview(null, 'Revisado.', { ...plan, revisionId: randomUUID() }), { message: 'INVALID_EDITORIAL_DRAFT' });
  await assert.rejects(saveReview(null, 'Revisado.', { ...plan, revertedIds: [randomUUID()] }), { message: 'INVALID_EDITORIAL_DRAFT' });
  await assert.rejects(saveReview(null, 'x'.repeat(100001)), { message: 'INVALID_EDITORIAL_DRAFT' });

  const manual = await write(null, 'Mudança manual.');
  await assert.rejects(saveReview(null, 'Revisado.'), { message: 'CONFLICT' });
  await assert.rejects(saveReview(manual.token, 'Revisado.'), { message: 'CONFLICT' });
  assert.equal((await working()).body, 'Mudança manual.');
  await write(manual.token, 'Original.');

  const draft = await saveReview(null, 'Revisado.');
  assert.ok(draft.token);
  assert.ok(Number.isFinite(Date.parse(draft.savedAt)));
  assert.deepEqual(await revisions(), [{ body: 'Original.' }]);
  assert.deepEqual(await working(), { body: 'Revisado.', editorial_review: plan, title: 'Fixture' });
  assert.equal(await rpc('authenticated', 'select count(*)::int as result from public.article_working_drafts', [], other), 0);
  assert.equal((await db.query('select count(*)::int from public.publications where article_id=$1', [article])).rows[0].count, 0);
  await assert.rejects(saveReview(null, 'Revisado.'), { message: 'CONFLICT' });

  const retitle = await write(draft.token, 'Revisado.', false, 'Novo título');
  await assert.rejects(saveReview(draft.token, 'Original.', { ...plan, revertedIds: [hunk] }), { message: 'CONFLICT' });
  await assert.rejects(saveReview(retitle.token, 'Original.', { ...plan, hunks: [{ ...plan.hunks[0], after: 'Outro' }], revertedIds: [hunk] }), { message: 'CONFLICT' });
  const undo = await saveReview(retitle.token, 'Original.', { ...plan, revertedIds: [hunk] });
  assert.notEqual(undo.token, retitle.token);
  assert.deepEqual(await working(), { body: 'Original.', editorial_review: { ...plan, revertedIds: [hunk] }, title: 'Novo título' });
  const manualBody = await write(undo.token, 'Texto manual depois da revisão.');
  await assert.rejects(saveReview(manualBody.token, 'Revisado.'), { message: 'CONFLICT' });
  await write(manualBody.token, 'Original.', true);
  assert.equal(await working(), undefined);
  assert.deepEqual(await revisions(), [{ body: 'Original.' }]);
  await assert.rejects(saveReview(null, 'Revisado.'), { message: 'STALE' });

  const emptyId = randomUUID();
  await addJob(emptyId, 3);
  const empty = { ...plan, jobId: emptyId, hunks: [] };
  await assert.rejects(saveReview(null, 'Texto inventado.', empty), { message: 'INVALID_EDITORIAL_DRAFT' });
  assert.deepEqual(await saveReview(null, 'Original.', empty), { token: null, savedAt: null });
  assert.equal(await working(), undefined);
  await assert.rejects(saveReview(null, 'Original.', empty), { message: 'STALE' });

  const queueCombined = () => rpc('authenticated',
    'select public.enqueue_scoped_review($1, $2, $3) as result',
    [revision, 'editorial', JSON.stringify({ factualAfterEditorial: { sources: ['Git history'], recheck: false } })]);
  const combinedJob = await queueCombined();
  assert.equal(await queueCombined(), combinedJob);
  const claimReview = () => rpc('service_role','select public.claim_job() as result');
  const combinedLease = await claimReview();
  assert.equal(combinedLease.id, combinedJob);
  assert.equal(combinedLease.attempts, 1);
  // Extra worker ticks while the original request owns a lease cannot run the review twice.
  for (let i = 0; i < 3; i++) assert.equal(await claimReview(), null);
  await rpc('service_role',"select public.finish_job_step($1,$2,'succeeded',$3) as result",
    [combinedJob, combinedLease.lease_token, JSON.stringify({
      version: 2, nextPhase: 'done', editorialStatus: 'completed', factualStatus: 'not_started', calls: [],
    })]);
  // Gemini work is done but the Studio has yet to apply the edits and enqueue facts.
  assert.equal(await claimReview(), null);
  const combinedReceipt = { ...plan, jobId: combinedJob };
  const finalize = (userId = owner) => rpc('authenticated',
    "select public.finish_editorial_with_facts($1,$2,$3,repeat('c',64),$4) as result",
    [revision, combinedJob, 'Revisado.', JSON.stringify(combinedReceipt)], userId);
  await assert.rejects(finalize(other), { message: 'NOT_FOUND' });
  const intervening = await write(null, 'Mudança em outra aba.');
  await assert.rejects(finalize(), { message: 'CONFLICT' });
  assert.equal((await working()).body, 'Mudança em outra aba.');
  await write(intervening.token, 'Original.');
  const combined = await finalize();
  assert.notEqual(combined.revisionId, revision);
  assert.deepEqual(await finalize(), combined);
  const combinedFactsLease = await claimReview();
  assert.equal(combinedFactsLease.id, combined.factualJobId);
  assert.equal(combinedFactsLease.attempts, 1);
  assert.equal(await claimReview(), null);
  const factualJobs = await db.query(`select r.body,j.payload from public.jobs j
    join public.article_revisions r on r.id=j.revision_id where r.article_id=$1 and j.review_scope='factual'`, [article]);
  assert.deepEqual(factualJobs.rows, [
    { body: 'Revisado.', payload: { reviewOptions: { sources: ['Git history'], recheck: false } } },
  ]);
  const historical = await rpc('authenticated',
    'select public.owner_previous_review_results($1) as result', [combined.revisionId]);
  assert.deepEqual(historical.editorial, { revisionId: revision, jobId: combinedJob });
  assert.equal(historical.factual, null);
  assert.deepEqual(historical.editorialDiff, combinedReceipt);
  const undoCheckpoint = (expected, body, receipt, userId = owner) => rpc('authenticated',
    'select public.save_checkpoint_editorial_undo($1,$2,$3,$4,$5) as result',
    [combined.revisionId, combinedJob, expected, body, JSON.stringify(receipt)], userId);
  const reversed = { ...combinedReceipt, revertedIds: [hunk] };
  await assert.rejects(undoCheckpoint(null, 'Original.', reversed, other), { message: 'NOT_FOUND' });
  const draftUndo = await undoCheckpoint(null, 'Original.', reversed);
  assert.equal((await working()).body, 'Original.');
  assert.deepEqual((await working()).editorial_review, reversed);
  assert.notEqual(draftUndo.token, null);
  await assert.rejects(undoCheckpoint(null, 'Revisado.', combinedReceipt), { message: 'CONFLICT' });
  const draftRestore = await undoCheckpoint(draftUndo.token, 'Revisado.', combinedReceipt);
  assert.notEqual(draftRestore.token, draftUndo.token);
  assert.equal((await working()).body, 'Revisado.');
  assert.equal((await db.query('select body from public.article_revisions where id=$1', [combined.revisionId])).rows[0].body, 'Revisado.');
  await rpc('service_role',"select public.finish_job_step($1,$2,'succeeded',$3) as result",
    [combined.factualJobId, combinedFactsLease.lease_token, JSON.stringify({
      version: 2, nextPhase: 'done', factualStatus: 'completed', editorialStatus: 'not_started', calls: [],
    })]);
  const nextVersion = await rpc('authenticated',
    "select public.save_working_article($1,'pt','Fixture','fixture','Nova versão.','{}',repeat('d',64),$2,$3,true) as result",
    [article, combined.revisionId, draftRestore.token]);
  await rpc('authenticated', 'select public.enqueue_scoped_review($1,$2,$3) as result', [nextVersion.revisionId, 'editorial', '{}']);
  const priorAfterNewEditorial = await rpc('authenticated',
    'select public.owner_previous_review_results($1) as result', [nextVersion.revisionId]);
  assert.deepEqual(priorAfterNewEditorial.factual, { revisionId: combined.revisionId, jobId: combined.factualJobId });
  await assert.rejects(finalize(), { message: 'STALE' });


  assert.equal((await db.query('select count(*)::int from public.publications where article_id=$1', [article])).rows[0].count, 0);

  console.log('Private editorial draft, granular undo, ownership, stale writes, and combined review checks passed');
} finally {
  await db.close();
}
