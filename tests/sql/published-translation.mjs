import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

export async function checkPublishedTranslation(db, { owner, other }) {
  assert.match(readFileSync('scripts/published-edition-archive-tables.txt','utf8'), /^article_edition_archive$/m,
    'a backup of a published-editions database preserves replaced snapshots');
  for (const script of ['backup','restore']) {
    assert.match(readFileSync(`scripts/${script}.ps1`,'utf8'), /published-edition-archive-tables\.txt/);
  }
  const hash = 'c'.repeat(64);
  const updatedHash = 'd'.repeat(64);
  const targetHash = 'e'.repeat(64);
  const value = async (sql, args) => (await db.query(sql, args)).rows[0]?.value;
  const role = (name, user = '') => db.exec(`reset role; set role ${name}; set "request.jwt.claim.sub" = '${user}'`);
  const asOwner = () => role('authenticated', owner);
  const service = () => role('service_role');
  const body = 'Published `code` and link';
  const save = (article = null, head = null, digest = hash, locale = 'pt', slug = 'edition-source', prose = body) => value(
    "select public.save_article_revision_v2($1,$2,'Source',$3,$6,array['agent'],$4,null,$5) as value",
    [article, locale, slug, digest, head, prose]);
  const editorHash = (articleId, slug, prose) => createHash('sha256').update(JSON.stringify({
    articleId, locale:'pt',title:'Source',slug,body:prose,tags:['agent'],sourceRevisionId:null,
  })).digest('hex');
  const articleOf = (revision) => value('select article_id as value from public.article_revisions where id=$1', [revision]);
  const publish = (revision, digest = hash) => value('select public.approve_and_publish($1,$2) as value', [revision, digest]);
  const live = (article, locale) => value("select to_jsonb(p) as value from public.publications p where p.article_id=$1 and p.locale=$2 and p.withdrawn_at is null", [article, locale]);
  const request = (article, source, target = null, replace = false, retry = null, withdrawnAt = null) => value(
    'select public.request_published_translation($1,$2,$3,$4,$5,$6,$7,$8,$9) as value',
    [article, source.id, source.revision_id, source.hash, source.published_at, target, replace, retry, withdrawnAt]);
  const status = (article) => value('select public.read_published_translation($1) as value', [article]);
  const claim = () => value('select public.claim_job() as value');
  const check = (job) => value('select public.check_published_translation_job($1,$2) as value', [job.id, job.lease_token]);
  const begin = (job, cap = 100000) => value('select public.start_published_translation_job($1,$2,1000,$3) as value', [job.id, job.lease_token, cap]);
  const bill = (id) => db.query('select public.settle_metered_ai_usage($1,640,300,200,0)', [id]);
  const finish = (job, slug = 'edition-source', tags = ['agent']) => value(
    "select public.finish_published_translation_job($1,$2,'English','' || $3,'Published `code` and link',$4,$5) as value",
    [job.id, job.lease_token, slug, tags, targetHash]);
  const withdraw = (article, locale) => db.query('select public.unpublish_article($1,$2)', [article, locale]);
  const withdrawEdition = (article,snapshot) => db.query("select public.change_published_translation($1,'withdraw',$2,$3,$4)",
    [article,snapshot.revision_id,snapshot.id,snapshot.published_at]);
  const jobStatus = (id) => value('select status as value from public.jobs where id=$1', [id]);

  await asOwner();
  const firstHash = editorHash('', 'edition-source', body);
  const draft = await save(null,null,firstHash);
  const article = await articleOf(draft);
  await assert.rejects(request(article, {id: draft, revision_id: draft, hash, published_at: '2001-01-01'}), /STALE_SOURCE/);
  await publish(draft,firstHash);
  const original = await live(article, 'pt');
  const unchangedHash = editorHash(article, 'edition-source', body);
  assert.notEqual(unchangedHash, firstHash, 'the actual editor digest differs after the first-save article ID assignment');
  const next = await save(article, draft, unchangedHash);
  await assert.rejects(request(article, { ...original, revision_id: next, hash: updatedHash }), /STALE_SOURCE/);
  await role('authenticated', other);
  await assert.rejects(request(article, original), /UNAUTHORIZED/);
  await assert.rejects(status(article), /UNAUTHORIZED/);
  await role('anon');
  await assert.rejects(request(article, original), { code: '42501' });
  await asOwner();
  const queued = await request(article, original);
  assert.equal(queued.status, 'queued');
  assert.deepEqual(await request(article, original), queued, 'duplicate request is one job');
  assert.equal((await status(article)).job.id, queued.id);
  assert.equal(await live(article, 'en'), undefined);
  await assert.rejects(check({ id: queued.id, lease_token: original.id }), { code: '42501' });
  await assert.rejects(begin({ id: queued.id, lease_token: original.id }), { code: '42501' });
  await assert.rejects(finish({ id: queued.id, lease_token: original.id }), { code: '42501' });

  // No worker or draft editing is needed for the original and no draft is handed to the worker.
  await service();
  const lease = await claim();
  assert.equal(lease.id, queued.id);
  const input = await check(lease);
  assert.deepEqual(input.source, { id: draft, articleId: article, locale: 'pt', title: 'Source', body: 'Published `code` and link',
    slug: 'edition-source', tags: ['agent'], hash: firstHash, sourceRevisionId: null, createdAt: original.published_at });
  await assert.rejects(finish(lease), /USAGE_NOT_SETTLED/);
  await assert.rejects(begin(lease, 999), /BUDGET_EXCEEDED/);
  assert.equal(await begin(lease).then(async (id) => { await bill(id); return typeof id; }), 'string');
  await assert.rejects(begin(lease), /PROVIDER_IN_FLIGHT/);
  await assert.rejects(finish(lease, 'changed-slug'), /TRANSLATION_INTEGRITY/);
  await assert.rejects(finish(lease, 'edition-source', ['new-tag']), /TRANSLATION_INTEGRITY/);
  await assert.rejects(db.query("select public.finish_translation_job($1,$2,'Old','edition-source','Text','{}',$3)",
    [lease.id, lease.lease_token, targetHash]), { code: '42501' });
  const editionId = await finish(lease);
  assert.equal(await jobStatus(lease.id), 'succeeded');
  await assert.rejects(finish(lease), /STALE_LEASE/);
  const edition = await live(article, 'en');
  assert.equal(edition.id, editionId);
  assert.equal(edition.edition_kind, 'ai_translation');
  assert.equal(edition.source_revision_id, draft);
  const approval = await value('select to_jsonb(a) as value from public.publication_approvals a where revision_id=$1', [edition.revision_id]);
  assert.equal(approval.approval_kind, 'owner_authorized_translation');
  assert.equal(approval.approved_by, owner);
  assert.equal(approval.source_approval_id, await value('select id as value from public.publication_approvals where revision_id=$1', [draft]));
  assert.deepEqual(approval.acknowledged_finding_ids, []);
  await role('anon');
  assert.deepEqual(await live(article, 'en'), edition);
  await assert.rejects(db.query('select id from public.jobs'), { code: '42501' });
  await asOwner();
  assert.equal((await request(article, original, edition.revision_id)).status, 'current');
  assert.equal((await status(article)).edition.current, true);
  await publish(next, unchangedHash);
  const newer = await live(article, 'pt');
  assert.deepEqual(await live(article, 'en'), edition, 'republish does not overwrite stale public edition');
  assert.equal((await status(article)).edition.current, false);
  const refresh = await request(article, newer, edition.revision_id);
  await service();
  const refreshLease = await claim();
  assert.equal(refreshLease.id, refresh.id);
  const oldSlug = (await check(refreshLease)).slug;
  assert.equal(oldSlug, edition.slug);
  await asOwner();
  await assert.rejects(withdraw(article,'en'),/ORIGINAL_ONLY/);
  await withdrawEdition(article,edition);
  assert.equal(await live(article, 'en'), undefined);
  assert.deepEqual(await live(article, 'pt'), newer);
  assert.equal(await jobStatus(refresh.id), 'cancelled');
  await service();
  await assert.rejects(finish(refreshLease), /STALE_LEASE/);

  // A pending effect with unknown usage can neither resume nor be charged again.
  await asOwner();
  const resumed = await request(article, newer, edition.revision_id, false, refresh.id, (await status(article)).edition.withdrawnAt);
  assert.equal(resumed.status, 'queued');
  assert.notEqual(resumed.id, refresh.id, 'retry is a new authorization ID');
  await assert.rejects(db.query("select public.change_published_translation($1,'cancel',$2)", [article, refresh.id]), /STALE_JOB/);
  assert.equal(await jobStatus(resumed.id), 'queued', 'replayed cancel cannot cancel the authorization created by retry');
  const duplicateRetry = await request(article, newer, edition.revision_id, false, refresh.id, (await status(article)).edition.withdrawnAt);
  assert.equal(duplicateRetry.id,resumed.id);
  await service();
  const resumedLease = await claim();
  const uncertain = await begin(resumedLease);
  await db.query("update public.jobs set lease_until=now()-interval '1 second' where id=$1", [resumed.id]);
  await assert.rejects(finish(resumedLease), /STALE_LEASE/);
  const reclaim = await claim();
  assert.equal(reclaim.id, resumed.id);
  await assert.rejects(begin(reclaim), /PROVIDER_ALREADY_STARTED/);
  await assert.rejects(finish(reclaim), /USAGE_NOT_SETTLED/);
  assert.equal(await value('select state as value from public.ai_usage_reservations where id=$1', [uncertain]), 'uncertain');
  await asOwner();
  await withdraw(article, 'pt');
  assert.equal(await live(article, 'pt'), undefined);
  assert.equal(await live(article, 'en'), undefined);
  assert.equal(await jobStatus(resumed.id), 'cancelled');
  await assert.rejects(request(article, newer, edition.revision_id, false, resumed.id), /STALE_SOURCE/);
  await publish(next, unchangedHash);
  const reissuedOriginal = await live(article, 'pt');
  await assert.rejects(request(article, newer, edition.revision_id), /STALE_SOURCE/);
  assert.notEqual(reissuedOriginal.published_at, newer.published_at);

  // Test that a delayed duplicate cannot restore an edition after a later
  // explicit withdrawal of the same immutable revision.
  const previousWithdrawal = (await status(article)).edition.withdrawnAt;
  await assert.rejects(request(article, reissuedOriginal, edition.revision_id, false, null, previousWithdrawal), /PREVIOUS_USAGE_UNKNOWN/);
  const metadataOnlyHash = editorHash(article, 'metadata-new-url', body);
  const metadataOnly = await save(article, next, metadataOnlyHash, 'pt', 'metadata-new-url');
  await publish(metadataOnly,metadataOnlyHash);
  const metadataLive = await live(article,'pt');
  await assert.rejects(request(article, metadataLive, edition.revision_id, false, null, previousWithdrawal), /PREVIOUS_USAGE_UNKNOWN/);
  const genuinelyNew = await save(article, metadataOnly, 'f'.repeat(64), 'pt', 'edition-source', 'Genuinely changed provider input');
  await publish(genuinelyNew, 'f'.repeat(64));
  const changedOriginal = await live(article,'pt');
  const newJob = await request(article, changedOriginal, edition.revision_id, false, null, previousWithdrawal);
  await service();
  const newLease = await claim();
  assert.equal(newLease.id, newJob.id);
  await bill(await begin(newLease));
  await finish(newLease);
  await asOwner();
  const generated = await live(article, 'en');
  await withdrawEdition(article,generated);
  const firstWithdrawal = (await status(article)).edition.withdrawnAt;
  assert.equal((await request(article, changedOriginal, generated.revision_id, false, null, firstWithdrawal)).status, 'current');
  const restored = await live(article,'en');
  assert.equal(restored.revision_id, generated.revision_id);
  assert.equal(restored.id, generated.id);
  assert.notEqual(restored.published_at, generated.published_at);
  await assert.rejects(withdrawEdition(article,generated), /STALE_TARGET/);
  assert.deepEqual(await live(article,'en'),restored);
  await withdrawEdition(article,restored);
  await assert.rejects(request(article, changedOriginal, generated.revision_id, false, null, firstWithdrawal), /STALE_TARGET/);
  assert.equal(await live(article, 'en'), undefined);
  assert.equal(await live(article, 'pt').then((p) => p.id), original.id);

  // A manually curated target needs an exact replacement confirmation, uses
  // its pre-existing URL, and moves neither its private HEAD nor its history.
  const manuallyOwned = await save(null, null, hash, 'en', 'manual-source');
  const manualArticle = await articleOf(manuallyOwned);
  await publish(manuallyOwned);
  await service();
  const manualRev = await value(`insert into public.article_revisions (article_id,locale,title,slug,body,tags,hash,source_revision_id)
    values($1,'pt','Manual','manual-stable','Hand-written draft','{}',$2,$3) returning id as value`, [manualArticle,targetHash,manuallyOwned]);
  await db.query("insert into public.article_heads(article_id,locale,revision_id) values($1,'pt',$2)", [manualArticle,manualRev]);
  await db.query(`insert into public.publications(article_id,revision_id,locale,title,slug,body,tags,hash,source_revision_id)
    values($1,$2,'pt','Manual','manual-stable','Exact historic public copy','{}',$3,$4)`, [manualArticle,manualRev,targetHash,manuallyOwned]);
  const manualLive = await live(manualArticle, 'pt');
  await asOwner();
  const updatedEn = await save(manualArticle,manuallyOwned,updatedHash,'en','manual-source','Updated English original');
  await publish(updatedEn,updatedHash);
  const enSource = await live(manualArticle,'en');
  await assert.rejects(request(manualArticle, enSource, manualRev), /REPLACE_MANUAL_REQUIRED/);
  await assert.rejects(request(manualArticle, enSource, draft, true), /STALE_TARGET/);
  const manualJob = await request(manualArticle, enSource, manualRev, true);
  await service();
  const manualLease = await claim();
  assert.equal(manualLease.id, manualJob.id);
  assert.equal((await check(manualLease)).source.locale, 'en');
  await db.query("update public.publications set hash=$2 where id=$1", [manualLive.id, updatedHash]);
  await assert.rejects(begin(manualLease), /STALE_TARGET/);
  await db.query("update public.publications set hash=$2 where id=$1", [manualLive.id, targetHash]);
  await db.query("select public.finish_job_step($1,$2,'failed','{}','BUDGET_EXCEEDED')", [manualLease.id, manualLease.lease_token]);
  await asOwner();
  assert.deepEqual(await live(manualArticle, 'pt'), manualLive, 'failure preserves the exact legacy snapshot');
  assert.equal((await status(manualArticle)).job.retryable, true);
  await assert.rejects(request(manualArticle, enSource, manualRev, true, draft), /RETRY_NOT_AVAILABLE/);
  const secondManual = await request(manualArticle, enSource, manualRev, true, manualJob.id);
  assert.notEqual(secondManual.id,manualJob.id);
  await role('authenticated', other);
  await assert.rejects(db.query("select public.change_published_translation($1,'cancel',$2)", [manualArticle,secondManual.id]), /UNAUTHORIZED/);
  await service();
  const secondLease = await claim();
  assert.equal(secondLease.id,secondManual.id);
  const cancelledUsage = await begin(secondLease);
  await asOwner();
  await db.query("select public.change_published_translation($1,'cancel',$2)", [manualArticle,secondManual.id]);
  assert.equal(await jobStatus(secondManual.id), 'cancelled');
  assert.equal((await status(manualArticle)).job.usageUnresolved,true);
  await assert.rejects(request(manualArticle, enSource, manualRev, true, secondManual.id), /PREVIOUS_USAGE_UNKNOWN/);
  await service();
  await bill(cancelledUsage);
  assert.equal(await value('select actual_microusd as value from public.ai_usage_reservations where id=$1',[cancelledUsage]), 640);
  await assert.rejects(finish(secondLease,'manual-stable'),/STALE_LEASE/);
  await asOwner();
  assert.equal((await status(manualArticle)).job.retryable,true,'settled cancellation is eligible for explicit retry');
  assert.equal((await status(manualArticle)).job.usageUnresolved,false);
  const thirdManual = await request(manualArticle, enSource, manualRev, true, secondManual.id);
  assert.notEqual(thirdManual.id, secondManual.id);
  await service();
  const retry = await claim();
  assert.equal(retry.id, thirdManual.id);
  await bill(await begin(retry));
  await finish(retry, 'manual-stable');
  assert.equal(await value("select revision_id as value from public.article_heads where article_id=$1 and locale='pt'", [manualArticle]), manualRev);
  await role('anon');
  await assert.rejects(db.query('select snapshot from public.article_edition_archive'), { code: '42501' });
  assert.equal((await live(manualArticle,'pt')).slug, 'manual-stable');
  await asOwner();
  assert.deepEqual(await value('select snapshot as value from public.article_edition_archive where article_id=$1', [manualArticle]), manualLive);
  assert.equal(await value("select count(*)::int as value from public.jobs where revision_id=$1 and kind<>'translation'", [updatedEn]), 0);
  await assert.rejects(db.query("select public.change_published_translation($1,'withdraw',$2)", [manualArticle,manualRev]), /STALE_TARGET/);

  // Target URL collisions never replace another article. A collision arriving
  // after the provider start is still fenced by completion/unique index.
  const collidingEn = await save(null, null, hash, 'en', 'reserved-collision');
  const collidingPt = await save(null, null, hash, 'pt', 'reserved-collision');
  const collidingArticle = await articleOf(collidingPt);
  await publish(collidingPt);
  const ptSource = await live(collidingArticle, 'pt');
  const collisionJob = await request(collidingArticle, ptSource);
  await service();
  const collisionLease = await claim();
  assert.equal(collisionLease.id, collisionJob.id);
  await bill(await begin(collisionLease));
  await asOwner();
  await publish(collidingEn);
  await assert.rejects(request(collidingArticle, ptSource), /SLUG_CONFLICT/);
  await service();
  await assert.rejects(finish(collisionLease, 'reserved-collision'), /SLUG_CONFLICT/);
  assert.equal(await live(collidingArticle,'en'), undefined);
  await asOwner();
  await withdraw(manualArticle,'en');
  assert.equal(await live(manualArticle,'en'), undefined);
  assert.equal(await live(manualArticle,'pt'), undefined, 'original withdrawal removes a still-live translation');

  // Republish while an otherwise valid worker is in flight invalidates the
  // lease and retains its reservation, not only the published source text.
  await withdraw(collidingArticle,'pt');
  await publish(collidingPt);
  const secondPtLive = await live(collidingArticle,'pt');
  const conflictArticle = await articleOf(collidingEn);
  await withdraw(conflictArticle,'en');
  const superseded = await request(collidingArticle,secondPtLive);
  await service();
  assert.equal(await jobStatus(collisionLease.id),'cancelled', 'withdrawal retires the old serial worker lease');
  const oldSourceLease = await claim();
  assert.equal(oldSourceLease.id,superseded.id);
  const reserved = await begin(oldSourceLease);
  await asOwner();
  const nextPtRev = await save(collidingArticle, collidingPt, updatedHash, 'pt', 'reserved-collision');
  await publish(nextPtRev,updatedHash);
  assert.equal(await jobStatus(superseded.id), 'cancelled');
  await service();
  assert.equal(await value('select state as value from public.ai_usage_reservations where id=$1',[reserved]), 'uncertain');
  await assert.rejects(finish(oldSourceLease,'reserved-collision'), /STALE_LEASE/);

  await asOwner();
  const retryRevision=await save(null,null,hash,'pt','settled-retry','Different test input for known invalid results');
  const retryArticle=await articleOf(retryRevision);
  await publish(retryRevision);
  const retrySource=await live(retryArticle,'pt');
  let attempt=await request(retryArticle,retrySource);
  for (let retryNo=1;retryNo<=3;retryNo++) {
    await service();
    const leased=await claim();
    assert.equal(leased.id,attempt.id);
    const usage=await begin(leased);
    await bill(usage);
    await db.query("select public.finish_job_step($1,$2,'failed','{}','AI_TRANSLATION_FAILED')",[leased.id,leased.lease_token]);
    await asOwner();
    assert.equal((await status(retryArticle)).job.retryable,retryNo<3);
    assert.equal(await live(retryArticle,'en'),undefined);
    assert.equal((await request(retryArticle,retrySource)).id,attempt.id,'plain repeat does not authorize a new effect');
    if (retryNo<3) {
      const retried=await request(retryArticle,retrySource,null,false,attempt.id);
      assert.notEqual(retried.id,attempt.id);
      assert.equal((await request(retryArticle,retrySource,null,false,attempt.id)).id,retried.id);
      attempt=retried;
    } else {
      await assert.rejects(request(retryArticle,retrySource,null,false,attempt.id),/RETRY_NOT_AVAILABLE/);
    }
  }

  // Initial save has an empty article ID in the application hash. A later
  // save of the same actual source now has that ID but must not reset usage.
  const sameSlug = 'initial-resave';
  const sameBody = 'Identical locale, title and body across ordinary saves';
  const originalDigest = editorHash('',sameSlug,sameBody);
  const coldRevision = await save(null,null,originalDigest,'pt',sameSlug,sameBody);
  const coldArticle = await articleOf(coldRevision);
  await publish(coldRevision,originalDigest);
  const initialLive = await live(coldArticle,'pt');
  const coldJob = await request(coldArticle,initialLive);
  await service();
  const coldLease = await claim();
  assert.equal(coldLease.id,coldJob.id);
  const coldUsage = await begin(coldLease);
  await db.query("select public.finish_job_step($1,$2,'uncertain','{}','TRANSLATION_USAGE_UNKNOWN')",[coldLease.id,coldLease.lease_token]);
  await asOwner();
  const regularDigest = editorHash(coldArticle,sameSlug,sameBody);
  assert.notEqual(regularDigest,originalDigest);
  const repeatedRevision = await save(coldArticle,coldRevision,regularDigest,'pt',sameSlug,sameBody);
  await publish(repeatedRevision,regularDigest);
  await assert.rejects(request(coldArticle,await live(coldArticle,'pt')), /PREVIOUS_USAGE_UNKNOWN/);
  const differentBody = sameBody + ' with a genuinely new paragraph.';
  const novelDigest = editorHash(coldArticle,sameSlug,differentBody);
  const differentRevision = await save(coldArticle,repeatedRevision,novelDigest,'pt',sameSlug,differentBody);
  await publish(differentRevision,novelDigest);
  const distinct = await request(coldArticle,await live(coldArticle,'pt'));
  await service();
  const distinctLease = await claim();
  assert.equal(distinctLease.id,distinct.id);
  await bill(await begin(distinctLease));
  await finish(distinctLease,sameSlug);
  assert.equal(await value('select state as value from public.ai_usage_reservations where id=$1',[coldUsage]),'uncertain');
  await asOwner();

  // Legacy ambiguous metering is attributable through its immutable source
  // revision, even though legacy payloads did not store a provider digest.
  const oldId = await save(null,null,hash,'pt','legacy-uncertain');
  const oldArticle = await articleOf(oldId);
  await publish(oldId);
  const oldSource = await live(oldArticle,'pt');
  await service();
  const legacyJob = await value("insert into public.jobs(owner_id,revision_id,kind,status) values($1,$2,'translation','cancelled') returning id as value", [owner,oldId]);
  const legacyUsage = await value(`insert into public.ai_usage_reservations(owner_id,month,job_id,attempt_key,estimated_microusd,state)
    values ($1,date_trunc('month',now() at time zone 'UTC')::date,$2,'legacy',1000,'uncertain') returning id as value`,[owner,legacyJob]);
  await asOwner();
  await assert.rejects(request(oldArticle,oldSource),/PREVIOUS_USAGE_UNKNOWN/);
  await service();
  await bill(legacyUsage);
  await asOwner();
  assert.equal((await request(oldArticle,oldSource)).status,'queued');

}
