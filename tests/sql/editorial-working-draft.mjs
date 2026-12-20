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

  console.log('Private editorial draft, granular undo, ownership, and stale-write checks passed');
} finally {
  await db.close();
}
