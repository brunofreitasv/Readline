import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { seedBufferPreviewRaceFixture } from './studio-ux-buffer-fixture.mjs';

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

  const [owner, article, revision] = Array.from({ length: 3 }, () => randomUUID());
  await db.query('insert into public.owners(user_id) values ($1)', [owner]);
  await db.query("insert into public.articles(id,owner_id,source_locale) values ($1,$2,'pt')", [article, owner]);
  await db.query("insert into public.article_revisions(id,article_id,locale,title,slug,body,hash) values ($1,$2,'pt','Fixture','fixture','First. **Second.**',repeat('a',64))", [revision, article]);
  await db.query("insert into public.article_heads(article_id,locale,revision_id) values ($1,'pt',$2)", [article, revision]);

  const rpc = (role, statement, params = [], userId = owner) => db.transaction(async tx => {
    await tx.exec('set local role ' + role);
    if (role === 'authenticated') await tx.query("select set_config('request.jwt.claim.sub',$1,true)", [userId]);
    return (await tx.query(statement, params)).rows[0]?.result;
  });
  const asOwner = (...args) => rpc('authenticated', ...args);
  const asWorker = (...args) => rpc('service_role', ...args);
  const state = () => asOwner('select public.owner_review_attempts($1) as result', [revision]);
  const [draftArticle, draftRevision] = [randomUUID(), randomUUID()];
  await db.query("insert into public.articles(id,owner_id,source_locale) values ($1,$2,'pt')", [draftArticle, owner]);
  await db.query("insert into public.article_revisions(id,article_id,locale,title,slug,body,hash) values ($1,$2,'pt','Draft','draft','Original',repeat('c',64))", [draftRevision, draftArticle]);
  await db.query("insert into public.article_heads(article_id,locale,revision_id) values ($1,'pt',$2)", [draftArticle, draftRevision]);
  const saveDraft = (body, token = null, checkpoint = false) => asOwner(
    'select public.save_working_article($1,\'pt\',\'Draft\',\'draft\',$2,\'{}\',repeat(\'d\',64),$3,$4,$5) as result',
    [draftArticle, body, draftRevision, token, checkpoint]);
  const draftCount = async () => Number((await db.query('select count(*) as count from public.article_revisions where article_id=$1', [draftArticle])).rows[0].count);
  const firstDraftSave = await saveDraft('First autosave');
  const firstSavedAt = (await db.query('select saved_at::text from public.article_working_drafts where article_id=$1', [draftArticle])).rows[0].saved_at;
  assert.ok(firstSavedAt);
  assert.equal(Date.parse(firstDraftSave.savedAt), Date.parse(firstSavedAt));
  const versionsBeforeAutosave = await draftCount();
  const secondDraftSave = await saveDraft('Delayed newer autosave', firstDraftSave.token);
  const secondSavedAt = (await db.query('select saved_at::text from public.article_working_drafts where article_id=$1', [draftArticle])).rows[0].saved_at;
  assert.ok(secondSavedAt);
  assert.equal(Date.parse(secondDraftSave.savedAt), Date.parse(secondSavedAt));
  assert.equal(await draftCount(), versionsBeforeAutosave);
  const reviewRequestsAfterSave = Number((await db.query("select count(*) as count from public.jobs where kind='review' and revision_id=$1", [draftRevision])).rows[0].count);
  assert.equal(reviewRequestsAfterSave, 0);
  const explicitVersion = await saveDraft('Saved explicit version', secondDraftSave.token, true);
  assert.equal(explicitVersion.savedAt, null);
  assert.equal(await draftCount(), versionsBeforeAutosave + 1);
  const enqueue = () => asOwner("select public.enqueue_job('review',$1,'{}') as result", [revision]);
  const claim = () => asWorker('select public.claim_job() as result');
  const finish = (job, status, checkpoint, findings = []) => asWorker(
    'select public.finish_job_step($1,$2,$3,$4,null,false,$5) as result',
    [job.id, job.lease_token, status, JSON.stringify(checkpoint), JSON.stringify(findings)]);
  const retry = generation => asOwner("select public.retry_review_phase($1,'factual',$2) as result", [revision, generation]);

  const requirements = id => asOwner('select public.owner_publication_requirements($1) as result', [id]);
  const noReview = await requirements(revision);
  assert.deepEqual(noReview.ids, []);
  assert.equal(noReview.gap, false);
  const editorialOnly = Array.from({ length: 3 }, () => randomUUID());
  await db.query("insert into public.articles(id,owner_id,source_locale) values ($1,$2,'pt')", [editorialOnly[0], owner]);
  await db.query("insert into public.article_revisions(id,article_id,locale,title,slug,body,hash) values ($1,$2,'pt','Style','style','Text.',repeat('b',64))", [editorialOnly[1], editorialOnly[0]]);
  await db.query("insert into public.article_heads(article_id,locale,revision_id) values ($1,'pt',$2)", editorialOnly.slice(0, 2));
  await db.query("insert into public.jobs(id,revision_id,owner_id,kind,status,review_scope,review_generation) values ($1,$2,$3,'review','failed','editorial',1)",
    [editorialOnly[2], editorialOnly[1], owner]);
  const styleFailure = await requirements(editorialOnly[1]);
  assert.deepEqual(styleFailure.ids, []);
  assert.equal(styleFailure.gap, false);
  await assert.rejects(rpc('anon', 'select public.owner_publication_requirements($1) as result', [revision]), { code: '42501' });
  const effectsSql = 'select public.owner_publication_effects($1,$2,$3) as result';
  const attestSql = 'select public.attest_publication_effects($1,$2,$3,$4) as result';
  const releaseSql = 'select public.approve_and_publish_review_v5($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) as result';
  const effects = (id, mode) => asWorker(effectsSql, [owner, id, mode]);
  assert.deepEqual((await effects(article, null)).channels, []);
  await assert.rejects(rpc('anon', effectsSql, [owner, article, 'draft']), { code: '42501' });
  await assert.rejects(asOwner(effectsSql, [owner, article, 'draft']), { code: '42501' });
  const nonOwner = randomUUID();
  await assert.rejects(asWorker(effectsSql, [nonOwner, article, 'draft']), { message: 'UNAUTHORIZED' });
  await db.query("insert into public.buffer_settings(owner_id,enabled,mode,account_id,organization_id,generation) values ($1,true,'draft','account','org',1)", [owner]);
  await db.query("insert into public.buffer_channels(owner_id,channel_id,service,name,health,can_publish,can_read,checked_at,selected) values ($1,'test-x','twitter','X test','healthy',true,true,now(),true)", [owner]);
  const first = await effects(article, 'draft');
  assert.equal(first.channels[0].effect, 'approve');
  assert.deepEqual((await effects(article, 'live')).channels, []);
  const initialLifecycle = await asOwner('select public.owner_publication_lifecycle($1) as result', [article]);
  const attest = (effectToken, mode, id = revision) => asWorker(attestSql, [owner, id, effectToken, mode]);
  const release = async (req, ids, gap, job, status, lifecycle = initialLifecycle.lifecycleToken, effectToken = first.token, mode = 'draft') =>
    asOwner(releaseSql, [revision, 'a'.repeat(64), ids, job, status, lifecycle, gap, req.token, effectToken, await attest(effectToken, mode)]);

  await enqueue();
  const editorialLease = await claim();
  const editorialFinding = { id: randomUUID(), quote: 'First.', category: 'opinion', status: 'inconclusive',
    explanation: 'Clarity', suggestion: 'First sentence.', evidence: [], phase: 'editorial',
    editorialCategory: 'clarity', outcome: 'suggestion' };
  const checkpoint = { version: 2, editorialStatus: 'completed', factualStatus: 'pending', nextPhase: 'claims', calls: [] };
  await finish(editorialLease, 'queued', checkpoint, [editorialFinding]);
  const factualLease = await claim();
  await finish(factualLease, 'failed', { ...checkpoint, factualStatus: 'failed', nextPhase: 'done' });

  const failedWithoutFindings = await requirements(revision);
  assert.deepEqual(failedWithoutFindings.ids, []);
  assert.equal(failedWithoutFindings.gap, false);
  assert.equal(failedWithoutFindings.incomplete, true);

  const before = await state();
  // PGlite serializes transactions on this connection.
  await retry(1);
  await assert.rejects(retry(1), { message: 'REVIEW_ACTIVE' });
  const queuedJobs = (await db.query("select * from public.jobs where revision_id=$1 and status='queued'", [revision])).rows;
  assert.equal(queuedJobs.length, 1);
  assert.equal(queuedJobs[0].review_scope, 'factual');
  const after = await state();
  assert.deepEqual(after.editorial, before.editorial);
  assert.equal(after.results.editorial, editorialLease.id);
  assert.equal(after.factual.status, 'queued');

  const staleCompletionAccepted = await finish(factualLease, 'succeeded', { ...checkpoint, factualStatus: 'completed' })
    .then(() => true, error => {
      assert.equal(error.message, 'STALE_LEASE');
      return false;
    });
  assert.equal(staleCompletionAccepted, false);
  assert.deepEqual(await state(), after);

  const retryLease = await claim();
  const factualFinding = { id: randomUUID(), quote: 'Second.', category: 'fact', status: 'contradicted',
    explanation: 'The source contradicts this.', suggestion: null, evidence: [{ title: 'Fixture evidence' }],
    phase: 'factual', editorialCategory: null, outcome: 'challenged' };
  await finish(retryLease, 'succeeded', { ...checkpoint, factualStatus: 'completed', nextPhase: 'done' }, [factualFinding]);
  const completed = await state();
  assert.deepEqual(completed.editorial, before.editorial);
  assert.equal(completed.results.factual, retryLease.id);
  assert.equal(completed.observedSearch, false);

  const editorialRetry = await asOwner("select public.retry_review_phase($1,'editorial',1) as result", [revision]);
  await asOwner('select public.cancel_job($1) as result', [editorialRetry]);
  const cancelled = await state();
  assert.equal(cancelled.editorial.status, 'cancelled');
  assert.deepEqual(cancelled.factual, completed.factual);
  assert.deepEqual(cancelled.results, completed.results);
  await assert.rejects(retry(1), { message: 'STALE' });
  await assert.rejects(rpc('anon', 'select public.retry_review_phase($1,$2,$3)', [revision, 'factual', 2]), { code: '42501' });

  await retry(2);
  const insufficient = await claim();
  await finish(insufficient, 'succeeded', { ...checkpoint, factualStatus: 'completed', nextPhase: 'done',
    calls: [{ usage: { searchRequests: 1 } }] }, [{
    ...factualFinding, id: randomUUID(), outcome: 'insufficient', evidence: [], status: 'inconclusive',
  }]);
  const retainedWarnings = await asOwner('select public.owner_review_continuity($1) as result', [revision]);
  assert.deepEqual(retainedWarnings.map(finding => finding.id), [factualFinding.id]);
  assert.equal((await state()).observedSearch, true);

  await retry(4);
  const partialLease = await claim();
  const partialWarning = { ...factualFinding, id: randomUUID(), quote: 'First.', outcome: 'mixed', status: 'inconclusive' };
  await finish(partialLease, 'queued', { ...checkpoint, nextPhase: 'assessment' }, [
    { ...factualFinding, id: randomUUID(), outcome: 'supported', status: 'supported' },
    partialWarning,
  ]);
  const unavailableLease = await claim();
  await finish(unavailableLease, 'succeeded', { ...checkpoint, factualStatus: 'unavailable', nextPhase: 'done' });

  const latest = await state();
  assert.equal(latest.factual.status, 'unavailable');
  assert.equal(latest.results.factual, insufficient.id);
  const afterUnavailable = await asOwner('select public.owner_review_continuity($1) as result', [revision]);
  assert.deepEqual(afterUnavailable.map(finding => finding.id), [partialWarning.id, factualFinding.id]);
  const reuse = (await db.query("select reuse_material from public.review_continuity_rows($1,$2,$3) where finding->>'id'=$4",
    [revision, owner, insufficient.id, partialWarning.id])).rows;
  assert.deepEqual(reuse, [{ reuse_material: false }]);
  const req = await requirements(revision);
  const currentFactual = (await db.query('select id from public.review_findings where job_id=$1', [latest.results.factual])).rows[0].id;
  const requiredIds = [factualFinding.id];
  assert.deepEqual(req.ids, requiredIds);
  assert.equal(req.gap, false);
  assert.equal(req.incomplete, true);
  await assert.rejects(release(req, [], false, unavailableLease.id, 'succeeded'),
    { message: 'FINDINGS_UNACKNOWLEDGED' });
  const staleApprovalAccepted = await release(failedWithoutFindings, requiredIds, false, unavailableLease.id, 'succeeded')
    .then(() => true, error => {
      assert.equal(error.message, 'REVIEW_STALE');
      return false;
    });
  assert.equal(staleApprovalAccepted, false);
  await assert.rejects(release(req, [...requiredIds, currentFactual], false, unavailableLease.id, 'succeeded'),
    { message: 'FINDINGS_UNACKNOWLEDGED' });
  await assert.rejects(release(req, [...requiredIds, editorialFinding.id], false, unavailableLease.id, 'succeeded'),
    { message: 'FINDINGS_UNACKNOWLEDGED' });
  await assert.rejects(asOwner('select public.approve_and_publish_review_v3($1,$2,$3,$4,$5,$6) as result',
    [revision, 'a'.repeat(64), requiredIds, unavailableLease.id, 'succeeded', initialLifecycle.lifecycleToken]), { code: '42501' });
  assert.equal(await db.query('select count(*)::int n from public.publication_outbox').then(r => r.rows[0].n), 0);
  const changedModeAccepted = await release(req, requiredIds, false, unavailableLease.id, 'succeeded', initialLifecycle.lifecycleToken, first.token, 'live')
    .then(() => true, error => {
      assert.equal(error.message, 'EFFECTS_STALE');
      return false;
    });
  assert.equal(changedModeAccepted, false);
  await db.query("update public.buffer_channels set name='Changed X' where owner_id=$1", [owner]);
  await assert.rejects(release(req, requiredIds, false, unavailableLease.id, 'succeeded'), { message: 'EFFECTS_STALE' });
  await db.query("update public.buffer_channels set name='X test' where owner_id=$1", [owner]);
  assert.equal((await db.query('select count(*)::int n from public.publication_outbox')).rows[0].n, 0);
  const releaseArgs = [revision, 'a'.repeat(64), requiredIds, unavailableLease.id, 'succeeded',
    initialLifecycle.lifecycleToken, false, req.token, first.token];
  await assert.rejects(asOwner(attestSql, [owner, revision, first.token, 'live']), { code: '42501' });
  await assert.rejects(asWorker(attestSql, [nonOwner, revision, first.token, 'draft']), { message: 'UNAUTHORIZED' });
  await assert.rejects(asWorker('select * from public.publication_effect_attestations'), { code: '42501' });
  await assert.rejects(asOwner('select * from public.publication_effect_attestations'), { code: '42501' });
  await assert.rejects(asOwner(releaseSql, [...releaseArgs, randomUUID()]), { message: 'EFFECTS_STALE' });
  const wrongRevision = await attest(first.token, 'draft', editorialOnly[1]);
  await assert.rejects(asOwner(releaseSql, [...releaseArgs, wrongRevision]), { message: 'EFFECTS_STALE' });
  const wrongEffects = await attest('f'.repeat(64), 'draft');
  await assert.rejects(asOwner(releaseSql, [...releaseArgs, wrongEffects]), { message: 'EFFECTS_STALE' });
  const expired = await attest(first.token, 'draft');
  await db.query("update public.publication_effect_attestations set expires_at=clock_timestamp()-interval '1 second' where id=$1", [expired]);
  await assert.rejects(asOwner(releaseSql, [...releaseArgs, expired]), { message: 'EFFECTS_STALE' });
  const valid = await attest(first.token, 'draft');
  assert.equal((await db.query('select id from public.publication_effect_attestations where id=$1', [expired])).rows.length, 0);
  await assert.rejects(asWorker(releaseSql, [...releaseArgs, valid]), { code: '42501' });
  await assert.rejects(rpc('anon', releaseSql, [...releaseArgs, valid]), { code: '42501' });
  await assert.rejects(rpc('authenticated', releaseSql, [...releaseArgs, valid], nonOwner), { message: 'UNAUTHORIZED' });
  assert.equal((await db.query('select count(*)::int n from public.publication_outbox')).rows[0].n, 0);
  const published = await asOwner(releaseSql, [...releaseArgs, valid]);
  assert.ok(published);
  assert.equal((await db.query('select id from public.publication_effect_attestations where id=$1', [valid])).rows.length, 0);
  assert.equal(await asOwner(releaseSql, [...releaseArgs, valid]), published);
  assert.equal(await release(req, requiredIds, false, unavailableLease.id, 'succeeded', initialLifecycle.lifecycleToken, first.token, 'live'), published);
  const eventsAfterDoubleClick = (await db.query('select * from public.publication_outbox where article_id=$1', [article])).rows;
  assert.equal(eventsAfterDoubleClick.length, 1);
  const firstDestination = (await db.query('select channel_id,mode,requires_approval from public.buffer_destinations where event_id=$1', [eventsAfterDoubleClick[0].event_id])).rows;
  assert.deepEqual(firstDestination, [{channel_id:'test-x',mode:'draft',requires_approval:true}]);
  const liveLifecycle = await asOwner('select public.owner_publication_lifecycle($1) as result', [article]);
  assert.equal(await release(await requirements(revision), requiredIds, false, unavailableLease.id, 'succeeded', liveLifecycle.lifecycleToken, (await effects(article, 'draft')).token), published);
  assert.equal(await db.query('select count(*)::int n from public.publication_outbox').then(r => r.rows[0].n), 1);
  assert.deepEqual((await db.query('select acknowledged_finding_ids, acknowledged_gap from public.publication_approvals')).rows,
    [{ acknowledged_finding_ids: requiredIds, acknowledged_gap: false }]);

  await asOwner("select public.unpublish_article($1,'pt') as result", [article]);
  await db.query("update public.buffer_settings set mode='live', generation=generation+1 where owner_id=$1", [owner]);
  const republished = await effects(article, 'live');
  assert.equal(republished.channels[0].effect, 'approve');
  assert.equal((await effects(editorialOnly[0], 'live')).channels[0].effect, 'approve');
  await assert.rejects(asOwner('select public.approve_and_publish_review_v4($1,$2,$3,$4,$5,$6,$7,$8) as result',
    [revision, 'a'.repeat(64), requiredIds, unavailableLease.id, 'succeeded', initialLifecycle.lifecycleToken, true, req.token]), { code: '42501' });
  await assert.rejects(release(req, requiredIds, false, unavailableLease.id, 'succeeded'), { message: 'PUBLICATION_STALE' });
  const withdrawn = await asOwner('select public.owner_publication_lifecycle($1) as result', [article]);
  assert.ok(await release(await requirements(revision), requiredIds, false, unavailableLease.id, 'succeeded', withdrawn.lifecycleToken, republished.token, 'live'));
  const latestDestinations = (await db.query("select d.mode,d.requires_approval from public.buffer_destinations d join public.publication_outbox o using(event_id) where o.article_id=$1 and o.publication_version=2", [article])).rows;
  assert.deepEqual(latestDestinations, [{mode:'live',requires_approval:true}]);

  const correctable = { ...factualFinding, id: randomUUID(), quote: '**Second.**', suggestion: 'Updated second.',
    evidence: [{ relation: 'challenges', provenance: 'tavily_snippet', excerpt: 'The source provides a contradictory statement.',
      url: 'https://example.com/source', supportId: 'fixture' }] };
  await enqueue();
  const correctionReview = await claim();
  await finish(correctionReview, 'succeeded', { ...checkpoint, factualStatus: 'completed', nextPhase: 'done' }, [
    correctable, { ...partialWarning, id: randomUUID(), quote: 'First.' },
  ]);
  const hash = draft => createHash('sha256').update(JSON.stringify(draft)).digest('hex');
  const draft = { articleId: article, locale: 'pt', title: 'Fixture', slug: 'fixture',
    body: 'First. Updated second.', tags: [], sourceRevisionId: null };
  const next = await asOwner('select public.apply_review_suggestions($1,$2,$3,$4,$5) as result',
    [revision, 'a'.repeat(64), [correctable.id], draft.body, hash(draft)]);
  const gap = id => db.query('select public.review_coverage_state($1) as result', [id]).then(r => r.rows[0].result);
  assert.equal((await gap(next)).gap, true);
  const originalBeforeRecheck = await asOwner('select public.owner_review_continuity($1) as result', [next]);
  assert.ok(originalBeforeRecheck.some(f => f.id === correctable.id && f.contextChanged));
  assert.deepEqual((await requirements(next)).ids, [], 'already replaced contradiction should not require acknowledgement');
  await assert.rejects(asOwner('select public.recheck_review_claim($1,$2) as result', [next, factualFinding.id]),
    { message: 'INVALID_SELECTION' });
  const scopedJob = await asOwner('select public.recheck_review_claim($1,$2) as result', [next, correctable.id]);
  await assert.rejects(asOwner('select public.recheck_review_claim($1,$2) as result', [next, correctable.id]), { message: 'REVIEW_ACTIVE' });
  assert.equal((await claim()).id, scopedJob);
  const scopedLease = (await db.query('select * from public.jobs where id=$1', [scopedJob])).rows[0];
  await assert.rejects(finish(scopedLease, 'succeeded', { ...checkpoint, factualStatus: 'completed', nextPhase: 'done' },
    [{ ...correctable, id: randomUUID(), quote: 'First.' }]), { message: 'INVALID_SELECTION' });
  await finish(scopedLease, 'succeeded', { ...checkpoint, factualStatus: 'completed', nextPhase: 'done', calls: [{ usage: { searchRequests: 1 } }] }, [
    { ...correctable, id: randomUUID(), quote: 'Updated second.', suggestion: null },
  ]);
  const coverageInputs = await asOwner('select public.owner_review_coverage_input($1) as result', [next]);
  const replacement = coverageInputs.find(input => input.replacement)?.replacement;
  assert.deepEqual(replacement, { revisionId: next, findingId: correctable.id, quote: '**Second.**', suggestion: 'Updated second.' });
  await asWorker('select public.cache_review_visible_text($1) as result', [JSON.stringify([
    { id: revision, hash: 'a'.repeat(64), text: 'Fixture\n\nFirst. Second.' },
    { id: next, hash: hash(draft), text: 'Fixture\n\nFirst. Updated second.' },
    { id: revision, hash: 'a'.repeat(64), replacement, text: 'Fixture\n\nFirst. Updated second.' },
  ])]);
  const singleClaimAfterCheck = await gap(next);
  assert.equal(singleClaimAfterCheck.gap, false);
  const retained = await asOwner('select public.owner_review_continuity($1) as result', [next]);
  assert.ok(retained.some(f => f.quote === 'First.' && f.outcome === 'mixed'));
  assert.ok(retained.some(f => f.quote === 'Updated second.' && f.claimScoped && f.outcome === 'challenged'));
  assert.ok(!retained.some(f => f.id === correctable.id));
  const save = (base, body, tags) => asOwner("select public.save_article_revision_v2($1,'pt','Fixture','fixture',$2,$3,$4,null,$5) as result",
    [article, body, tags, hash({ ...draft, body, tags }), base]);
  const metadata = await save(next, draft.body, ['new']);
  const metadataOnly = await gap(metadata);
  assert.equal(metadataOnly.gap, false);
  const formatted = await save(metadata, 'Fi**rst.** Updated **second.**', ['new']);
  await assert.rejects(asOwner('select public.cache_review_visible_text($1) as result', ['[]']), { code: '42501' });
  await asWorker('select public.cache_review_visible_text($1) as result', [JSON.stringify([
    { id: formatted, hash: hash({ ...draft, body: 'Fi**rst.** Updated **second.**', tags: ['new'] }), text: 'Fixture\n\nFirst. Updated second.' },
  ])]);
  assert.equal((await gap(formatted)).gap, false);
  const afterFormatting = await asOwner('select public.owner_review_continuity($1) as result', [formatted]);
  assert.ok(afterFormatting.some(f => f.id === retained.find(f => f.claimScoped).id
    && f.claimScoped && f.outcome === 'challenged' && !f.contextChanged));
  assert.ok(afterFormatting.some(f => f.quote === 'First.' && f.outcome === 'mixed'));
  assert.ok(!afterFormatting.some(f => f.id === correctable.id));
  const elsewhere = await save(formatted, 'Changed elsewhere. Updated second.', []);
  const otherEditAfterCheck = await gap(elsewhere);
  assert.equal(otherEditAfterCheck.gap, true);
  const style = await save(elsewhere, 'First first. Updated second.', []);
  const styleOnly = await gap(style);
  assert.equal(styleOnly.gap, true);
  const current = await save(style, 'First. **Second.**', []);
  await asOwner("select public.enqueue_job('review',$1,'{}') as result", [current]);
  const originalCheck = await claim();
  const secondCorrection = { ...correctable, id: randomUUID() };
  const firstCorrection = { ...correctable, id: randomUUID(), quote: 'First.', suggestion: 'Updated first.' };
  const doubleCorrected = { ...draft, body: 'Updated first. Updated second.' };
  await finish(originalCheck, 'succeeded', { ...checkpoint, factualStatus: 'completed', nextPhase: 'done' }, [firstCorrection, secondCorrection]);
  const correctedAgain = await asOwner('select public.apply_review_suggestions($1,$2,$3,$4,$5) as result',
    [current, hash({ ...draft, body: 'First. **Second.**' }), [firstCorrection.id, secondCorrection.id], doubleCorrected.body, hash(doubleCorrected)]);
  await asOwner("select public.enqueue_job('review',$1,'{}') as result", [correctedAgain]);
  const general = await claim();
  const duplicate = { ...correctable, id: randomUUID(), quote: 'Updated second.', suggestion: null };
  const other = { ...partialWarning, id: randomUUID(), quote: 'Updated first.' };
  await finish(general, 'succeeded', { ...checkpoint, factualStatus: 'completed', nextPhase: 'done' }, [duplicate, other]);
  await asOwner('select public.recheck_review_claim($1,$2) as result', [correctedAgain, secondCorrection.id]);
  const noEvidence = await claim();
  const insufficientScope = { ...duplicate, id: randomUUID(), outcome: 'insufficient', status: 'inconclusive', evidence: [] };
  await finish(noEvidence, 'succeeded', { ...checkpoint, factualStatus: 'completed', nextPhase: 'done' }, [insufficientScope]);
  const inconclusiveScope = await asOwner('select public.owner_review_continuity($1) as result', [correctedAgain]);
  assert.ok(inconclusiveScope.some(f => f.id === insufficientScope.id && !f.supersedesFindingId));
  const unresolved = (await db.query('select public.review_superseded_factual_findings($1,$2) id', [correctedAgain,owner])).rows;
  assert.deepEqual(unresolved, []);
  await asOwner('select public.recheck_review_claim($1,$2) as result', [correctedAgain, secondCorrection.id]);
  const scopedAgain = await claim();
  await finish(scopedAgain, 'succeeded', { ...checkpoint, factualStatus: 'completed', nextPhase: 'done' }, [
    { ...duplicate, id: randomUUID(), outcome: 'supported', status: 'supported' },
  ]);
  const afterSupersession = await asOwner('select public.owner_review_continuity($1) as result', [correctedAgain]);
  assert.ok(afterSupersession.some(f => f.claimScoped && f.supersedesFindingId === duplicate.id));
  const superseded = (await db.query('select public.review_superseded_factual_findings($1,$2) id', [correctedAgain,owner])).rows;
  assert.deepEqual(superseded.map(f => f.id), [duplicate.id]);
  const afterScoped = await requirements(correctedAgain);
  assert.ok(!afterScoped.ids.includes(duplicate.id));
  assert.ok(!afterScoped.ids.includes(other.id), 'mixed evidence never requires acknowledgment');
  const remaining = (await db.query("select quote,outcome from public.review_findings where id=any($1)", [afterScoped.ids])).rows;
  assert.deepEqual(remaining, [{ quote: 'Updated second.', outcome: 'challenged' }],
    'an independent carried contradiction may still require acknowledgment');
  assert.equal(afterScoped.gap, false);

  await asOwner('select public.recheck_review_claim($1,$2) as result', [correctedAgain, firstCorrection.id]);
  const failedClaim = await claim();
  await finish(failedClaim, 'failed', { ...checkpoint, factualStatus: 'failed', nextPhase: 'done' });
  assert.equal((await requirements(correctedAgain)).incomplete, true);

  const editorialOnlyRetry = await asOwner("select public.retry_review_phase($1,'editorial',1) as result", [correctedAgain]);
  await asOwner('select public.cancel_job($1) as result', [editorialOnlyRetry]);
  assert.equal((await requirements(correctedAgain)).incomplete, true);

  await asOwner('select public.recheck_review_claim($1,$2) as result', [correctedAgain, secondCorrection.id]);
  const unrelatedClaim = await claim();
  await finish(unrelatedClaim, 'succeeded', { ...checkpoint, factualStatus: 'completed', nextPhase: 'done' }, [
    { ...duplicate, id: randomUUID(), outcome: 'supported', status: 'supported' },
  ]);
  assert.equal((await requirements(correctedAgain)).incomplete, true);

  await asOwner('select public.recheck_review_claim($1,$2) as result', [correctedAgain, firstCorrection.id]);
  const retriedClaim = await claim();
  await finish(retriedClaim, 'succeeded', { ...checkpoint, factualStatus: 'completed', nextPhase: 'done' }, [
    { ...other, id: randomUUID(), outcome: 'supported', status: 'supported', evidence: duplicate.evidence },
  ]);
  assert.equal((await requirements(correctedAgain)).incomplete, false);

  const lastAttempt = await asOwner('select public.recheck_review_claim($1,$2) as result', [correctedAgain, firstCorrection.id]);
  await asOwner('select public.cancel_job($1) as result', [lastAttempt]);
  assert.equal((await requirements(correctedAgain)).incomplete, true);
  await asOwner("select public.enqueue_job('review',$1,'{}') as result", [correctedAgain]);
  const freshGeneral = await claim();
  await finish(freshGeneral, 'succeeded', { ...checkpoint, factualStatus: 'completed', nextPhase: 'done' });
  assert.equal((await requirements(correctedAgain)).incomplete, false);

  const repeatedSource = 'Item context.\n\nWrong claim.\n\nItem context.\n\nSame **claim.**\n\nOther context.\n\nOther assertion.\n\nOther context.\n\nOther **assertion.**';
  const repeatedCheckBody = repeatedSource.replace('Wrong claim.', 'Same claim.');
  const shiftedBody = 'Item context.\n\nSame **claim.**\n\nItem context.\n\nSame claim.\n\nOther context.\n\nOther **assertion.**\n\nOther context.\n\nOther assertion.';
  const rendered = 'Fixture\n\nItem context.\nSame claim.\nItem context.\nSame claim.\nOther context.\nOther assertion.\nOther context.\nOther assertion.';
  const repeated = await save(correctedAgain, repeatedSource, []);
  await asOwner("select public.enqueue_job('review',$1,'{}') as result", [repeated]);
  const repeatedReview = await claim();
  const repeatCorrection = { ...correctable, id: randomUUID(), quote: 'Wrong claim.', suggestion: 'Same claim.' };
  await finish(repeatedReview, 'succeeded', { ...checkpoint, factualStatus: 'completed', nextPhase: 'done' }, [repeatCorrection]);
  const repeatedCorrected = await asOwner('select public.apply_review_suggestions($1,$2,$3,$4,$5) as result', [
    repeated, hash({ ...draft, body: repeatedSource }), [repeatCorrection.id], repeatedCheckBody, hash({ ...draft, body: repeatedCheckBody }),
  ]);
  await asOwner("select public.enqueue_job('review',$1,'{}') as result", [repeatedCorrected]);
  const reviewedRepeated = await claim();
  const independent = { ...duplicate, id: randomUUID(), quote: 'Other assertion.' };
  await finish(reviewedRepeated, 'succeeded', { ...checkpoint, factualStatus: 'completed', nextPhase: 'done' }, [independent]);
  await asOwner('select public.recheck_review_claim($1,$2) as result', [repeatedCorrected,repeatCorrection.id]);
  const repeatedScope = await claim();
  const checkedOccurrence = { ...duplicate, id: randomUUID(), quote: 'Same claim.' };
  await finish(repeatedScope, 'succeeded', { ...checkpoint, factualStatus: 'completed', nextPhase: 'done' }, [checkedOccurrence]);
  const shifted = await save(repeatedCorrected, shiftedBody, []);
  await asWorker('select public.cache_review_visible_text($1) as result', [JSON.stringify([
    { id: repeatedCorrected, hash: hash({ ...draft, body: repeatedCheckBody }), text: rendered },
    { id: shifted, hash: hash({ ...draft, body: shiftedBody }), text: rendered },
  ])]);
  const oldContextMatches = async quote => (await db.query(
    "select public.review_quote_context('Fixture',$1,$3)=public.review_quote_context('Fixture',$2,$3) same",
    [repeatedCheckBody,shiftedBody,quote])).rows[0].same;
  assert.equal(await oldContextMatches(checkedOccurrence.quote), true);
  assert.equal(await oldContextMatches(independent.quote), true);
  const shiftedWarnings = await asOwner('select public.owner_review_continuity($1) as result', [shifted]);
  for (const finding of [checkedOccurrence,independent]) assert.ok(shiftedWarnings.some(f => f.id === finding.id));
  await asOwner("select public.enqueue_job('review',$1,'{}') as result", [shifted]);
  const shiftedLease = await claim();
  const shiftedReuse = await asWorker('select public.review_prior_claims($1,$2) as result', [shiftedLease.id,shiftedLease.lease_token]);
  assert.ok(!shiftedReuse.some(f => f.quote === checkedOccurrence.quote || f.quote === independent.quote));
  await asOwner('select public.cancel_job($1) as result', [shiftedLease.id]);
  // Build two exact armed destinations for one published event without signing in to Buffer.
  const receiptEvent = eventsAfterDoubleClick[0].event_id;
  const [armX, armLinkedIn] = [randomUUID(), randomUUID()];
  const dueAt = '2026-12-19T01:05:00Z';
  const sentAt = '2026-12-19T01:06:00Z';
  await db.query("insert into public.buffer_channels(owner_id,channel_id,service,name,health,can_publish,can_read,checked_at) values ($1,'test-in','linkedin','LinkedIn test','healthy',true,true,now())", [owner]);
  await db.query("update public.buffer_settings set provider_health='healthy',checked_at=now() where owner_id=$1", [owner]);
  await db.query("update public.buffer_destinations set status='armed',preview_text='Exact X copy',preview_hash=repeat('a',64),approved_at=now(),armed_at=now(),arm_token=$2 where event_id=$1 and channel_id='test-x'", [receiptEvent, armX]);
  await db.query("insert into public.buffer_destinations(event_id,owner_id,account_id,organization_id,channel_id,service,channel_name,generation,mode,requires_approval,status,preview_text,preview_hash,armed_at,arm_token) values ($1,$2,'account','org','test-in','linkedin','LinkedIn test',1,'draft',false,'armed','Exact LinkedIn copy',repeat('b',64),now(),$3)", [receiptEvent, owner, armLinkedIn]);
  const consultSql = 'select public.claim_buffer_consultation($1,$2,$3) as result';
  const consult = channel => asWorker(consultSql, [owner, receiptEvent, channel]);
  const finishReceipt = (channel, arm, outcome, postId, status, due) => asWorker(
    'select public.finish_buffer_destination($1,$2,$3,$4,$5,$6,null,$7,null) as result',
    [receiptEvent, channel, arm, outcome, postId, status, due]);
  const getReceipt = async channel => (await asOwner('select public.owner_article_distribution($1) as result', [article]))
    .events.find(e => e.eventId === receiptEvent).destinations.find(d => d.channelId === channel);
  assert.equal(await finishReceipt('test-x', armX, 'accepted', 'x-post', 'scheduled', dueAt), true);
  assert.equal(await finishReceipt('test-in', armLinkedIn, 'uncertain', null, null, null), true);
  assert.equal((await getReceipt('test-in')).status, 'uncertain');
  assert.deepEqual(await consult('test-in'), { result: 'unavailable' });
  assert.equal(await finishReceipt('test-in', armLinkedIn, 'accepted', 'in-post', 'draft', null), true);
  assert.equal(Date.parse((await getReceipt('test-x')).dueAt), Date.parse(dueAt));
  assert.equal((await getReceipt('test-x')).sentAt, null);
  assert.equal('providerPostId' in await getReceipt('test-x'), false);
  await assert.rejects(asOwner(consultSql, [owner, receiptEvent, 'test-x']), { code: '42501' });
  assert.deepEqual(await asWorker(consultSql, [nonOwner, receiptEvent, 'test-x']), { result: 'unavailable' });
  assert.deepEqual(await consult('test-x'), { result: 'limited' });
  await db.query("update public.buffer_destinations set checked_at=now()-interval '1 minute' where event_id=$1", [receiptEvent]);
  await db.query("update public.buffer_settings set enabled=false where owner_id=$1", [owner]);
  assert.deepEqual(await consult('test-x'), { result: 'unavailable' });
  assert.equal((await getReceipt('test-x')).canConsult, false);
  await db.query("update public.buffer_settings set enabled=true,rate_limited_until=now()+interval '1 minute' where owner_id=$1", [owner]);
  assert.deepEqual(await consult('test-x'), { result: 'limited' });
  await db.query("update public.buffer_settings set rate_limited_until=null where owner_id=$1", [owner]);
  const [lookup, duplicateLookup] = await Promise.all([consult('test-x'), consult('test-x')]);
  assert.equal(lookup.result, 'claimed');
  assert.equal(duplicateLookup.result, 'limited');
  assert.equal(lookup.destination.channelId, 'test-x');
  assert.equal(lookup.destination.providerPostId, 'x-post');
  const [{ claimed: otherChannelClaimed }] = (await db.query("select lease_token is not null as claimed from public.buffer_destinations where event_id=$1 and channel_id='test-in'", [receiptEvent])).rows;
  assert.equal(otherChannelClaimed, false);
  const beforeReceiptFailure = await getReceipt('test-x');
  const reconcileReceipt = (lease, id, status, due, sent) => asWorker(
    'select public.reconcile_buffer_destination($1,$2,$3,$4,$5,null,$6,$7) as result',
    [receiptEvent, 'test-x', lease, id, status, due, sent]);
  assert.equal(await reconcileReceipt(lookup.destination.leaseToken, 'in-post', 'sent', null, sentAt), false);
  assert.equal(await reconcileReceipt(lookup.destination.leaseToken, null, null, null, null), true);
  const afterFailure = await getReceipt('test-x');
  assert.equal(afterFailure.checkedAt, beforeReceiptFailure.checkedAt);
  assert.equal(afterFailure.dueAt, beforeReceiptFailure.dueAt);
  assert.equal(afterFailure.status, 'scheduled');
  assert.deepEqual(await consult('test-x'), { result: 'limited' });
  await db.query("update public.buffer_destinations set reconcile_at=now()-interval '1 second' where event_id=$1 and channel_id='test-x'", [receiptEvent]);
  const workerLookup = await asWorker('select public.claim_buffer_reconciliation() as result');
  assert.equal(workerLookup.channelId, 'test-x');
  assert.deepEqual(await consult('test-x'), { result: 'limited' });
  // A worker still using the old RPC signature has no timestamps to replace.
  assert.equal(await asWorker('select public.reconcile_buffer_destination($1,$2,$3,$4,$5,null) as result',
    [receiptEvent, 'test-x', workerLookup.leaseToken, 'x-post', 'scheduled']), true);
  assert.equal(Date.parse((await getReceipt('test-x')).dueAt), Date.parse(dueAt));
  await db.query("update public.buffer_destinations set reconcile_at=now()-interval '1 second' where event_id=$1 and channel_id='test-x'", [receiptEvent]);
  const sentLease = await asWorker('select public.claim_buffer_reconciliation() as result');
  assert.equal(await reconcileReceipt(sentLease.leaseToken, 'x-post', 'sent', dueAt, sentAt), true);
  const sent = await getReceipt('test-x');
  assert.equal(sent.status, 'sent');
  assert.equal(Date.parse(sent.sentAt), Date.parse(sentAt));
  assert.equal(Date.parse(sent.dueAt), Date.parse(dueAt));
  assert.ok(Date.parse(sent.checkedAt) > Date.parse(beforeReceiptFailure.checkedAt));
  assert.equal(sent.canConsult, false);
  assert.equal((await getReceipt('test-in')).status, 'draft');
  // Initial previews and manual recovery both wait for version-specific approval.
  await db.query("update public.buffer_channels set selected=true where owner_id=$1 and channel_id='test-in'", [owner]);
  const { editArticle, editEvent, generation } = await seedBufferPreviewRaceFixture(db, owner, asOwner, asWorker);
  const editDistribution = async () => (await asOwner('select public.owner_article_distribution($1) as result', [editArticle])).events[0];
  const editClaim = async () => asWorker('select public.claim_buffer_preview() as result');
  const editFinishSql = 'select public.finish_buffer_preview($1,$2,$3,$4,false,$5,$6,$7) as result';
  const editFinish = (lease, copies, error, reason, channel = null, field = null) => asWorker(editFinishSql,
    [lease.job.id, lease.job.lease_token, copies && JSON.stringify(copies), error, reason, channel, field]);
  const editDestination = async channel => (await editDistribution()).destinations.find(d => d.channelId === channel);

  const editUrl = 'https://blog.example/pt/artigos/manual-recovery';
  const manualFields = { hook: 'Um gancho', summary: 'Um resumo curto.' };
  const editText = ({ hook, summary }) => [hook, summary, 'Veja o post completo em:\n' + editUrl].join('\n\n');
  const editSql = 'select public.save_buffer_preview($1,$2,$3,$4,$5,$6,$7,$8) as result';
  const editArgs = (channel, version, fields = manualFields, mode = 'live') =>
    [owner, editEvent, channel, version, mode, JSON.stringify(fields), editUrl, editText(fields)];
  const saveEdit = (...args) => asWorker(editSql, editArgs(...args));
  const originalOtherChannel = await editDestination('test-in');
  assert.equal(originalOtherChannel.errorCode, 'INVALID_PREVIEW');
  assert.equal(originalOtherChannel.validationReason, null);
  assert.equal(originalOtherChannel.validationField, null);
  const failedX = await editDestination('test-x');
  assert.equal(failedX.canEditPreview, true);
  assert.equal(failedX.validationReason, 'hook_too_long');
  assert.equal(failedX.validationField, 'hook');
  assert.equal(failedX.previewText, null);
  const editContextSql = 'select public.buffer_preview_edit_context($1,$2,$3) as result';
  await assert.rejects(asOwner(editContextSql, [owner, editEvent, 'test-x']), { code: '42501' });
  assert.equal(await asWorker(editContextSql, [nonOwner, editEvent, 'test-x']), null);
  assert.deepEqual(await asWorker(editContextSql, [owner, editEvent, 'test-x']), {
    service: 'twitter', mode: 'live', locale: 'pt', slug: 'manual-recovery', version: 0,
  });
  await assert.rejects(asOwner(editSql, editArgs('test-x', 0)), { code: '42501' });
  assert.equal(await asWorker(editSql, [nonOwner, ...editArgs('test-x', 0).slice(1)]), null);
  assert.equal(await saveEdit('test-x', 0, manualFields, 'draft'), null);
  await assert.rejects(asWorker(editSql, [...editArgs('test-x', 0).slice(0, -1), 'Forged text']), { code: '22023' });
  // PGlite has one connection. Check the result after an earlier edit commits.
  const manual = await saveEdit('test-x', 0);
  assert.equal(manual.version, 1);
  assert.equal(await saveEdit('test-x', 0), null);
  const edited = await editDestination('test-x');
  assert.equal(edited.approvedAt, null);
  assert.equal(edited.requiresApproval, true);
  assert.equal(edited.status, 'awaiting_approval');
  assert.deepEqual(edited.previewFields, manualFields);
  assert.equal(edited.validationReason, null);
  assert.equal(edited.validationField, null);
  const otherChannel = await editDestination('test-in');
  assert.deepEqual(otherChannel, originalOtherChannel);
  assert.equal(await editFinish(generation, null, 'INVALID_PREVIEW', 'copy_too_long'), false);

  assert.equal((await editDistribution()).canRetryPreview, true);
  assert.equal(await asOwner('select public.owner_retry_buffer_preview($1) as result', [editEvent]), true);
  await db.query("update public.jobs set available_at=now()-interval '1 day' where publication_event_id=$1", [editEvent]);
  const regen = await editClaim();
  assert.deepEqual(regen.channels.map(d => d.channelId), ['test-in']);
  const linkedinFields = { hook: 'Um contexto diferente', summary: 'O artigo demonstra duas abordagens.' };
  const generatedText = editText(linkedinFields);
  const generatedHash = (await db.query('select public.buffer_preview_hash(d,$2) result from public.buffer_destinations d where event_id=$1 and channel_id=\'test-in\'', [editEvent, generatedText])).rows[0].result;
  assert.equal(await editFinish(regen, [{ channelId: 'test-in', fields: linkedinFields, text: generatedText, previewHash: generatedHash }], null, null), true);
  assert.deepEqual(await editDestination('test-x'), edited);
  const claimDelivery = () => asWorker('select public.claim_buffer_destination() as result');
  const waitingLinkedIn = await editDestination('test-in');
  assert.equal(waitingLinkedIn.status, 'awaiting_approval');
  assert.equal(waitingLinkedIn.requiresApproval, true);
  assert.equal(waitingLinkedIn.canEditPreview, true);
  assert.equal(waitingLinkedIn.previewVersion, 1);
  assert.deepEqual(waitingLinkedIn.previewFields, linkedinFields);
  // A generated first-release preview isn't dispatchable until the owner approves it.
  assert.equal(await claimDelivery(), null);

  const approveEdit = (version, previewHash = manual.previewHash) => asOwner(
    'select public.owner_approve_buffer_preview($1,$2,$3,$4) as result', [editEvent, 'test-x', previewHash, version]);
  assert.equal(await approveEdit(1), true);
  const armEditSql = 'select public.arm_buffer_destination_v2($1,$2,$3,$4,$5,$6) as result';
  const armEdit = lease => asWorker(armEditSql, [editEvent, 'test-x', lease.leaseToken, lease.previewHash, lease.generation, lease.mode]);
  // Dispatch claims first. An editor using the same version cannot save.
  const initialDispatch = await claimDelivery();
  assert.equal(initialDispatch.channelId, 'test-x');
  assert.equal(await saveEdit('test-x', 1), null);
  await db.query("update public.buffer_destinations set attempts=3 where event_id=$1 and channel_id='test-x'", [editEvent]);
  const deferEdit = destination => asWorker("select public.defer_buffer_destination($1,$2,$3,'PROVIDER_BLOCKED',60) as result",
    [editEvent, destination.channelId, destination.leaseToken]);
  assert.equal(await deferEdit(initialDispatch), true);
  assert.ok((await editDestination('test-x')).approvedAt);
  const replacementPreview = await saveEdit('test-x', 1, { ...manualFields, summary: 'Outro resumo.' });
  assert.equal(replacementPreview.version, 2);
  assert.notEqual(replacementPreview.previewHash, manual.previewHash);
  assert.equal((await editDestination('test-x')).approvedAt, null);
  const reverted = await saveEdit('test-x', 2);
  assert.deepEqual(reverted, { ...manual, version: 3 });
  // The edit commits first. The old arm token and old approval cannot dispatch the reverted text.
  assert.deepEqual(await armEdit(initialDispatch), { allowed: false, code: 'LEASE_LOST' });
  const oldApprovalAccepted = await approveEdit(1);
  assert.equal(oldApprovalAccepted, false);
  assert.equal(await asOwner('select public.owner_approve_buffer_preview($1,$2,$3) as result',
    [editEvent, 'test-x', manual.previewHash]), false);
  assert.equal(await claimDelivery(), null);
  assert.equal(await approveEdit(3), true);
  const editedDispatch = await claimDelivery();
  assert.equal(editedDispatch.previewVersion, 3);
  assert.notEqual(editedDispatch.leaseToken, initialDispatch.leaseToken);
  await db.query("update public.buffer_settings set provider_health='healthy',checked_at=clock_timestamp() where owner_id=$1", [owner]);
  await db.query("update public.buffer_channels set checked_at=clock_timestamp() where owner_id=$1", [owner]);
  assert.equal((await armEdit(editedDispatch)).allowed, true);
  const armedEditAccepted = await saveEdit('test-x', 3) !== null;
  assert.equal(armedEditAccepted, false);
  await asWorker("select public.finish_buffer_destination($1,'test-x',$2,'uncertain',null,null,null) as result",
    [editEvent, editedDispatch.leaseToken]);
  const uncertain = { canRetry: (await editDistribution()).canRetryPreview };
  assert.equal(uncertain.canRetry, false);
  assert.equal((await editDestination('test-x')).canEditPreview, false);
  assert.equal(await saveEdit('test-x', 3), null);

  assert.equal(await asOwner('select public.owner_approve_buffer_preview($1,$2,$3,$4) as result',
    [editEvent, 'test-in', generatedHash, waitingLinkedIn.previewVersion]), true);
  const readyLinkedIn = await claimDelivery();
  assert.equal(readyLinkedIn.channelId, 'test-in');
  await db.query("update public.buffer_destinations set attempts=3 where event_id=$1 and channel_id='test-in'", [editEvent]);
  assert.equal(await deferEdit(readyLinkedIn), true);
  assert.equal((await editDestination('test-in')).canEditPreview, true);
  await asOwner("select public.unpublish_article($1,'pt') as result", [editArticle]);
  assert.equal(await saveEdit('test-in', 0), null);
  assert.equal((await editDestination('test-in')).canEditPreview, false);
  // A second tab's generation wins before an editor submits the old empty subject.
  const updateDistribution = async () => (await asOwner('select public.owner_article_distribution($1) as result', [article]))
    .events.find(event => event.current);
  const updateEvent = await updateDistribution();
  assert.equal(updateEvent.publicationVersion, 2);
  const updateGeneration = await editClaim();
  assert.equal(updateGeneration.event.eventId, updateEvent.eventId);
  assert.equal(await editFinish(updateGeneration, null, 'INVALID_PREVIEW', 'invalid_shape'), true);
  const failedUpdate = (await updateDistribution()).destinations[0];
  assert.equal(failedUpdate.previewVersion, 0);
  assert.equal(failedUpdate.validationReason, 'invalid_shape');
  assert.equal(failedUpdate.validationField, null);
  assert.equal(failedUpdate.canEditPreview, true);

  assert.equal(await asOwner('select public.owner_retry_buffer_preview($1) as result', [updateEvent.eventId]), true);
  const updateRegeneration = await editClaim();
  assert.equal(updateRegeneration.event.eventId, updateEvent.eventId);
  const updateUrl = 'https://blog.example/pt/artigos/fixture';
  const updateText = [manualFields.hook, manualFields.summary, 'Veja o post completo em:\n' + updateUrl].join('\n\n');
  const updateHash = (await db.query("select public.buffer_preview_hash(d,$2) result from public.buffer_destinations d where event_id=$1 and channel_id='test-x'",
    [updateEvent.eventId, updateText])).rows[0].result;
  assert.equal(await editFinish(updateRegeneration, [
    { channelId: 'test-x', fields: manualFields, text: updateText, previewHash: updateHash },
  ], null, null), true);
  const freshUpdate = (await updateDistribution()).destinations[0];
  assert.equal(freshUpdate.previewVersion, 1);
  assert.equal(freshUpdate.status, 'awaiting_approval');
  assert.equal(freshUpdate.canEditPreview, true);
  const updateEdit = [owner, updateEvent.eventId, 'test-x', 0, 'live', JSON.stringify(manualFields), updateUrl, updateText];
  assert.equal(await asWorker(editSql, updateEdit), null);
  assert.deepEqual((await updateDistribution()).destinations[0], freshUpdate);
  const approveUpdate = version => asOwner('select public.owner_approve_buffer_preview($1,$2,$3,$4) as result',
    [updateEvent.eventId, 'test-x', updateHash, version]);
  assert.equal(await approveUpdate(0), false);

  // The edit of the awaiting preview wins before its old approval can make it dispatchable.
  updateEdit[3] = 1;
  assert.deepEqual(await asWorker(editSql, updateEdit), { previewHash: updateHash, version: 2 });
  assert.equal(await approveUpdate(1), false);
  assert.equal(await claimDelivery(), null);
  assert.equal(await approveUpdate(2), true);
  assert.equal((await claimDelivery()).previewVersion, 2);

  const indexRows = await asOwner('select coalesce(jsonb_agg(to_jsonb(x)),\'[]\'::jsonb) as result from public.owner_studio_article_index() x');
  const articleRow = indexRows.find(row => row.id === article);
  assert.equal(articleRow.source_locale, 'pt');
  assert.ok(articleRow.live_id);
  assert.equal(articleRow.live_id, (await db.query('select revision_id from public.publications where article_id=$1 and withdrawn_at is null', [article])).rows[0].revision_id);
  assert.ok(articleRow.head_id);
  const otherOwnerRows = await rpc('authenticated', 'select count(*)::int as result from public.articles where owner_id=$1', [owner], randomUUID());
  assert.equal(otherOwnerRows, 0);
  await assert.rejects(rpc('anon', 'select * from public.owner_studio_article_index()'), { code: '42501' });

  // Publishing an article with an incomplete check and no contradictions requires no extra click.
  const incompleteReview = await asOwner("select public.enqueue_job('review',$1,'{}') as result", [editorialOnly[1]]);
  const incompleteLease = await claim();
  assert.equal(incompleteLease.id, incompleteReview.id);
  await finish(incompleteLease, 'failed', { ...checkpoint, factualStatus: 'failed', nextPhase: 'done' });
  const incomplete = await requirements(editorialOnly[1]);
  assert.deepEqual(incomplete.ids, []);
  assert.equal(incomplete.incomplete, true);
  assert.equal(incomplete.gap, false);
  const incompleteLife = await asOwner('select public.owner_publication_lifecycle($1) as result', [editorialOnly[0]]);
  const incompleteEffects = await effects(editorialOnly[0], 'live');
  assert.ok(await asOwner(releaseSql, [editorialOnly[1], 'b'.repeat(64), [], incompleteLease.id, 'failed',
    incompleteLife.lifecycleToken, false, incomplete.token, incompleteEffects.token,
    await attest(incompleteEffects.token, 'live', editorialOnly[1])]));

  // Re-run the upgrade against a legacy leased automatic copy and an old provider receipt.
  const legacyLease = randomUUID();
  await db.query(`insert into public.buffer_destinations(event_id,owner_id,account_id,organization_id,channel_id,service,
    channel_name,generation,mode,requires_approval,status,preview_text,preview_hash,attempts,
    lease_token,lease_started_at,lease_until)
    values ($1,$2,'account','org','legacy-auto','twitter','Old automatic copy',1,'draft',false,'ready',
      'Saved legacy text',repeat('c',64),2,$3,now(),now()+interval '1 minute')`, [receiptEvent, owner, legacyLease]);
  const oldReceipt = (await db.query("select * from public.buffer_destinations where event_id=$1 and channel_id='test-in'", [receiptEvent])).rows[0];
  await db.exec(readFileSync(`${migrations}/0051_require_buffer_preview_approval.sql`, 'utf8'));
  const upgraded = (await db.query(`select requires_approval,status,preview_text,attempts,lease_token
    from public.buffer_destinations where event_id=$1 and channel_id='legacy-auto'`, [receiptEvent])).rows[0];
  assert.deepEqual(upgraded, { requires_approval: true, status: 'awaiting_approval',
    preview_text: 'Saved legacy text', attempts: 0, lease_token: null });
  assert.deepEqual((await db.query("select * from public.buffer_destinations where event_id=$1 and channel_id='test-in'", [receiptEvent])).rows[0], oldReceipt);

  console.log('Studio review, receipt and preview recovery checks passed');
} finally {
  await db.close();
}
