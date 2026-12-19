import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';

const hash = 'a'.repeat(64);
const urls = { blog: 'https://blog.example.test/pt/artigos/buffer-enabled' };
const channels = [
  { channelId: 'fixture-x', service: 'twitter', name: 'Fixture X', health: 'healthy', canPublish: true, canRead: true },
  { channelId: 'fixture-li', service: 'linkedin', name: 'Fixture LinkedIn', health: 'healthy', canPublish: true, canRead: true },
];
const digest = (eventId, d, text) => createHash('sha256').update(JSON.stringify([
  'readline-buffer-v1', eventId, d.accountId, d.organizationId, d.channelId, d.service,
  String(d.generation), d.mode, text,
])).digest('hex');

export function sqlBufferFixture(db, owner) {
  const value = async (sql, args) => (await db.query(sql, args)).rows[0]?.v ?? null;
  const role = (name, user = '') => db.exec(`reset role; set role ${name}; set "request.jwt.claim.sub" = '${user}'`);
  const save = async (slug, articleId = null, prior = null, contentHash = hash) => {
    const revisionId = await value("select public.save_article_revision_v2($1,'pt','Buffer fixture',$2,'Texto da publicação',array['dev'],$3,null,$4) as v", [articleId, slug, contentHash, prior]);
    return { articleId: await value('select article_id as v from public.article_revisions where id=$1', [revisionId]), revisionId, hash: contentHash };
  };
  const publish = async (r, review = null) => {
    const lifecycle = await value('select public.owner_publication_lifecycle($1) as v', [r.articleId]);
    return value("select public.approve_and_publish_review_v3($1,$2,'{}',$3,$4,$5) as v", [r.revisionId, r.hash, review?.id ?? null, review?.status ?? null, lifecycle.lifecycleToken]);
  };
  const publishAttested = async (r, mode) => {
    const lifecycle = await value('select public.owner_publication_lifecycle($1) as v', [r.articleId]);
    const requirements = await value('select public.owner_publication_requirements($1) as v', [r.revisionId]);
    await role('service_role');
    const effects = await value('select public.owner_publication_effects($1,$2,$3) as v', [owner, r.articleId, mode]);
    const attestation = await value('select public.attest_publication_effects($1,$2,$3,$4) as v', [owner, r.revisionId, effects.token, mode]);
    await role('authenticated', owner);
    return value("select public.approve_and_publish_review_v5($1,$2,$3,null,null,$4,$5,$6,$7,$8) as v",
      [r.revisionId, r.hash, requirements.ids, lifecycle.lifecycleToken, requirements.gap, requirements.token, effects.token, attestation]);
  };
  return { value, role, save, publish, publishAttested, owner: () => role('authenticated', owner), service: () => role('service_role'),
    settings: () => value('select public.owner_buffer_settings() as v'),
    set: (generation, enabled, mode, ids = channels.map(c => c.channelId)) =>
      value('select public.owner_set_buffer_settings($1,$2,$3,$4,null) as v', [generation, enabled, mode, ids]),
    discover: (generation, list = channels, account = 'fixture-account', org = 'fixture-org', checkedAt = null) =>
      value("select public.store_buffer_health($1,$2,$3,$4,'healthy',coalesce($6::timestamptz,clock_timestamp()),$5) as v",
        [owner, generation, account, org, JSON.stringify(list), checkedAt]),
    distribution: (r) => value('select public.owner_article_distribution($1) as v', [r.articleId]),
    claimPreview: () => value('select public.claim_buffer_preview() as v'),
    approve: (event, channel, previewHash) => value('select public.owner_approve_buffer_preview($1,$2,$3) as v', [event, channel, previewHash]),
    claim: () => value('select public.claim_buffer_destination() as v'),
    arm: (d, mode = d.mode, generation = d.generation, previewHash = d.previewHash) =>
      value('select public.arm_buffer_destination($1,$2,$3,$4,$5,$6) as v', [d.eventId, d.channelId, d.leaseToken, previewHash, generation, mode]),
    finish: (d, result, postId = null, providerStatus = null, externalUrl = null) =>
      value('select public.finish_buffer_destination($1,$2,$3,$4,$5,$6,$7) as v', [d.eventId, d.channelId, d.leaseToken, result, postId, providerStatus, externalUrl]),
    async preview() {
      const leased = await this.claimPreview();
      assert.ok(leased);
      const text = `Gancho\n\nResumo da publicação.\n\n${urls.blog}`;
      const copies = leased.channels.map(d => ({ channelId: d.channelId, text, previewHash: digest(leased.event.eventId, d, text) }));
      assert.equal(await value('select public.finish_buffer_preview($1,$2,$3,null,false) as v', [leased.job.id, leased.job.lease_token, JSON.stringify(copies)]), true);
      return { ...leased, copies };
    },
  };
}
export async function seedBufferUpgrade(db, owner) {
  const f = sqlBufferFixture(db, owner);
  await db.query('insert into public.owners (user_id) values ($1) on conflict do nothing', [owner]);
  await f.owner();
  for (const slug of ['old-accepted', 'old-pending', 'old-armed']) await f.publish(await f.save(slug));
  await db.exec("reset role; update public.publication_outbox set status='accepted',accepted_at=clock_timestamp(),canonical_url='https://old.example.test/received' where slug='old-accepted'; update public.publication_outbox set status='delivering',attempts=1,lease_token=gen_random_uuid(),lease_until=clock_timestamp()+interval '30 seconds' where slug='old-armed';");
  return (await db.query('select to_jsonb(o) as snapshot from public.publication_outbox o order by slug')).rows;
}

export async function checkBufferDistribution(db, { owner, other, legacy }) {
  const f = sqlBufferFixture(db, owner);
  const { value } = f;
  const invalidHash = 'f'.repeat(64);
  const count = async (table, where = 'true') => value(`select count(*)::int as v from public.${table} where ${where}`);
  if (legacy) {
    assert.deepEqual((await db.query("select to_jsonb(o) - 'distribution_legacy' as snapshot from public.publication_outbox o order by slug")).rows, legacy);
    assert.equal(await count('publication_outbox', 'distribution_legacy'), legacy.length);
  }
  await f.service();
  for (const call of [
    'claim_publication_event()', 'prepare_publication_event(null,null,null)', 'finish_publication_event(null,null,null)', 'publication_outbox_due()',
  ]) await assert.rejects(db.query(`select public.${call}`), { code: '42501' });
  await f.owner();
  await assert.rejects(db.query('select public.retry_publication_event(null)'), { code: '42501' });
  assert.equal((await f.settings()).enabled, false, 'new owners default disabled');
  assert.equal((await f.settings()).mode, 'draft');
  const disabled = await f.save('buffer-disabled');
  await f.publish(disabled);
  const disabledState = await f.distribution(disabled);
  assert.equal(disabledState.events.length, 1);
  assert.deepEqual(disabledState.events[0].destinations, []);
  assert.equal(disabledState.events[0].legacy, false);
  await assert.rejects(db.query("select public.enqueue_job('distribution_preview',$1)", [disabled.revisionId]), /INVALID_JOB_KIND/);
  await f.service();
  assert.equal(await f.claimPreview(), null);
  assert.equal(await f.discover(0), true);
  await f.owner();
  const discovered = await f.settings();
  assert.equal(discovered.enabled, false);
  assert.equal(discovered.providerHealth, 'healthy');
  const enabled = await f.set(discovered.generation, true, 'draft');
  assert.equal(enabled.enabled, true);
  assert.ok(enabled.generation > discovered.generation);
  await assert.rejects(f.set(discovered.generation, false, 'draft'), /BUFFER_SETTINGS_STALE/);
  assert.deepEqual((await f.distribution(disabled)).events[0].destinations, [], 'enabling cannot replay a past event');
  const first = await f.save('buffer-enabled');
  const review = await value("select public.enqueue_job('review',$1) as v", [first.revisionId]);
  await assert.rejects(f.publish(first), /REVIEW_ACTIVE/);
  await value('select public.cancel_job($1) as v', [review.id]);
  review.status = 'cancelled';
  await f.publish(first, review);
  await f.publish(first, review);
  const fresh = (await f.distribution(first)).events[0];
  assert.equal(fresh.destinations.length, 2);
  assert.ok(fresh.destinations.every(d => d.status === 'pending' && !d.requiresApproval));
  await f.service();
  const preview = await f.preview();
  assert.equal(preview.event.eventId, fresh.eventId);
  assert.equal(preview.event.bodyMarkdown, 'Texto da publicação');
  assert.equal(await f.claimPreview(), null, 'one preview job per event');
  const claim = await f.claim();
  assert.equal(await f.arm(claim), null, 'leased but stale health must not arm');
  const armV2 = (d) => value('select public.arm_buffer_destination_v2($1,$2,$3,$4,$5,$6) as v',
    [d.eventId,d.channelId,d.leaseToken,d.previewHash,d.generation,d.mode]);
  assert.deepEqual(await armV2(claim), { allowed: false, code: 'HEALTH_STALE' });
  assert.deepEqual(await armV2({ ...claim, channelId: 'invalid-channel' }), { allowed: false, code: 'CHANNEL_INVALID' });
  assert.deepEqual(await armV2({ ...claim, leaseToken: randomUUID() }), { allowed: false, code: 'LEASE_LOST' });
  assert.deepEqual(await armV2({ ...claim, previewHash: invalidHash }), { allowed: false, code: 'PREVIEW_CHANGED' });
  const diagnostic = { diagnosticId: randomUUID(), runId: randomUUID(), workflow: 'distribution',
    stage: 'distribution.pre_arm', outcome: 'blocked', code: 'HEALTH_STALE', eventId: claim.eventId, destinationId: claim.destinationId, attempt: claim.attempts };
  await assert.rejects(value('select public.record_operational_diagnostic($1) as v',
    [JSON.stringify({ ...diagnostic, secret: 'never-store' })]), /INVALID_DIAGNOSTIC/);
  assert.equal(await value('select public.record_operational_diagnostic($1) as v', [JSON.stringify(diagnostic)]), true);
  await assert.rejects(db.query('delete from public.operational_diagnostics'), { code: '42501' });
  await f.role('anon');
  await assert.rejects(value('select public.owner_operational_diagnostics() as v'), { code: '42501' });
  await f.role('authenticated', other);
  assert.deepEqual(await value('select public.owner_operational_diagnostics() as v'), []);
  await f.owner();
  const diagnosticHistory = await value('select public.owner_operational_diagnostics($1) as v', [first.articleId]);
  assert.equal(diagnosticHistory[0].diagnosticId, diagnostic.diagnosticId);
  assert.equal(diagnosticHistory[0].code, 'HEALTH_STALE');
  assert.equal(diagnosticHistory[0].channelId, claim.channelId);
  assert.equal(Date.parse(diagnosticHistory[0].nextRetryAt), Date.parse(claim.leaseUntil));
  assert.deepEqual(await value('select public.owner_operational_diagnostics(p_channel_id => $1) as v', ['other']), []);
  assert.deepEqual(await value('select public.owner_operational_diagnostics(p_before_at => $1,p_before_id => $2) as v',
    [diagnosticHistory[0].createdAt,diagnostic.diagnosticId]), []);
  await assert.rejects(value('select public.record_operational_diagnostic($1) as v',
    [JSON.stringify(diagnostic)]), { code: '42501' });
  await f.service();
  await db.exec("reset role");
  await db.query("update public.buffer_destinations set lease_started_at=clock_timestamp()-interval '2 minutes', lease_until=clock_timestamp()-interval '1 minute' where event_id=$1 and channel_id=$2", [claim.eventId,claim.channelId]);
  await f.service();
  assert.deepEqual(await armV2(claim), { allowed: false, code: 'LEASE_LOST' });
  await db.exec("reset role");
  const currentLeaseStartedAt = await value("update public.buffer_destinations set lease_started_at=clock_timestamp(), lease_until=clock_timestamp()+interval '60 seconds' where event_id=$1 and channel_id=$2 returning to_jsonb(lease_started_at) as v", [claim.eventId,claim.channelId]);
  await f.service();
  assert.equal(await f.discover(claim.generation, undefined, undefined, undefined, currentLeaseStartedAt), true);
  assert.equal(await f.arm(claim, 'live'), null);
  assert.equal(await f.arm(claim, claim.mode, claim.generation + 1), null);
  assert.equal(await f.arm(claim, claim.mode, claim.generation, invalidHash), null);
  const attempts = await Promise.all([armV2(claim), armV2(claim)]);
  assert.equal(attempts.filter(a => a.allowed).length, 1);
  assert.equal(attempts.find(a => a.allowed).destination.channelId, claim.channelId);
  assert.equal(await f.arm(claim), null, 'each destination arms once');
  const exhausted = await f.claim();
  assert.ok(exhausted);
  const exhaustedDiagnostic = { ...diagnostic, diagnosticId: randomUUID(), destinationId: exhausted.destinationId, attempt: 3 };
  await db.exec("reset role");
  await db.query("update public.buffer_destinations set attempts=3, lease_started_at=clock_timestamp()-interval '2 minutes', lease_until=clock_timestamp()-interval '1 minute' where event_id=$1 and channel_id=$2",
    [exhausted.eventId,exhausted.channelId]);
  await f.service();
  assert.equal(await value('select public.record_operational_diagnostic($1) as v', [JSON.stringify(exhaustedDiagnostic)]), true);
  await value('select public.recover_buffer_work() as v');
  await f.owner();
  const recovered = await f.distribution(first);
  assert.equal(recovered.events[0].destinations.find(d => d.channelId === exhausted.channelId).errorCode, 'ATTEMPTS_EXHAUSTED');
  const exhaustedHistory = await value('select public.owner_operational_diagnostics(p_channel_id => $1) as v', [exhausted.channelId]);
  assert.equal(exhaustedHistory[0].code, 'HEALTH_STALE');
  assert.equal(exhaustedHistory[0].nextRetryAt, undefined);
  await f.owner();
  const second = await f.save('buffer-enabled', first.articleId, first.revisionId, 'b'.repeat(64));
  await f.publish(second);
  const updated = (await f.distribution(first)).events[0];
  assert.notEqual(updated.eventId, fresh.eventId);
  assert.ok(updated.destinations.every(d => d.requiresApproval));
  assert.equal(await f.approve(fresh.eventId, preview.copies[0].channelId, preview.copies[0].previewHash), false);
  await f.service();
  assert.equal(await f.finish(claim, 'accepted', 'provider-1', 'needs_approval', 'javascript:bad'), true);
  const updatedPreview = await f.preview();
  const copy = updatedPreview.copies[0];
  const unapprovedLease = randomUUID();
  await db.exec("reset role; begin");
  await db.query("update public.buffer_destinations set lease_token=$3, lease_started_at=clock_timestamp(), lease_until=clock_timestamp()+interval '60 seconds' where event_id=$1 and channel_id=$2",
    [updated.eventId,copy.channelId,unapprovedLease]);
  await f.service();
  assert.deepEqual(await armV2({ ...claim,eventId: updated.eventId,channelId: copy.channelId,
    leaseToken: unapprovedLease,previewHash: copy.previewHash }), { allowed: false, code: 'APPROVAL_REQUIRED' });
  await db.exec("rollback");
  await f.owner();
  const history = (await f.distribution(first)).events[1].destinations;
  assert.ok(history.some(d => d.status === 'awaiting_approval' && d.providerStatus === 'needs_approval' && d.externalUrl === null));
  assert.ok(history.some(d => d.status === 'error' && d.errorCode === 'ATTEMPTS_EXHAUSTED'));
  assert.equal(await f.approve(updated.eventId, copy.channelId, invalidHash), false);
  assert.equal(await f.approve(updated.eventId, copy.channelId, copy.previewHash), true);
  await f.service();
  const updateClaim = await f.claim();
  assert.equal(updateClaim.eventId, updated.eventId);
  await f.discover(updateClaim.generation);
  await f.owner();
  await f.set(updateClaim.generation, true, 'draft', [channels.find(c => c.channelId !== copy.channelId).channelId]);
  assert.equal(await f.approve(updated.eventId, updatedPreview.copies[1].channelId, updatedPreview.copies[1].previewHash), false);
  await f.service();
  assert.equal(await f.arm(updateClaim), null);
  await f.owner();
  await value("select public.unpublish_article($1,'pt') as v", [first.articleId]);
  await f.publish(second);
  const republish = (await f.distribution(first)).events[0];
  assert.notEqual(republish.eventId, updated.eventId);
  assert.equal(republish.revisionId, second.revisionId);
  assert.equal(republish.destinations.length, 1);
  assert.equal(republish.destinations[0].requiresApproval, true);

  // Crash recovery must not confuse a copy that looks identical with a receipt.
  // Only the original arm can supply the definitive result once the lease expires.
  await f.service();
  const republishPreview = await f.preview();
  const republishCopy = republishPreview.copies[0];
  await f.owner();
  assert.equal(await f.approve(republish.eventId, republishCopy.channelId, republishCopy.previewHash), true);
  await f.service();
  const expiring = await f.claim();
  assert.equal(expiring.eventId, republish.eventId);
  assert.equal(await f.discover(expiring.generation), true);
  assert.equal((await f.arm(expiring)).status, 'armed');
  await db.exec('reset role');
  await db.query(`update public.buffer_destinations
    set lease_started_at=clock_timestamp()-interval '2 minutes',lease_until=clock_timestamp()-interval '1 second'
    where event_id=$1 and channel_id=$2`, [expiring.eventId, expiring.channelId]);
  await f.service();
  assert.ok(await value('select public.recover_buffer_work() as v') > 0);
  await f.owner();
  assert.equal((await f.distribution(first)).events[0].destinations[0].status, 'uncertain');
  await db.exec('reset role');
  // Simulate an otherwise-due row to prove the query fence itself, not only the scheduler.
  await db.query("update public.buffer_destinations set reconcile_at=now()-interval '1 second' where event_id=$1", [expiring.eventId]);
  await f.service();
  const dueUnknown = await value('select public.buffer_work_due() as v');
  const unknownLease = await value('select public.claim_buffer_reconciliation() as v');
  assert.equal(await f.finish({ ...expiring, leaseToken: randomUUID() }, 'rejected'), false);
  const lateRejected = await f.finish(expiring, 'rejected');
  assert.deepEqual({ dueUnknown, unknownLease, lateRejected }, {
    dueUnknown: false, unknownLease: null, lateRejected: true,
  }, 'unknown IDs are not polled; only the original arm can record a definitive late rejection');
  assert.equal(await f.finish(expiring, 'accepted', 'contradictory-provider', 'draft'), false);
  assert.equal(await f.arm(expiring), null);
  await db.exec('reset role');
  const rejected = (await db.query(`select status,error_code,arm_token,reconcile_at
    from public.buffer_destinations where event_id=$1 and channel_id=$2`, [expiring.eventId,expiring.channelId])).rows[0];
  assert.deepEqual(rejected, {status:'error',error_code:'PROVIDER_REJECTED',arm_token:expiring.leaseToken,reconcile_at:null});

  // A known provider identity still receives reconciliation, even on a past revision.
  await db.query("update public.buffer_destinations set reconcile_at=now()-interval '1 second',reconcile_attempts=96 where provider_post_id='provider-1'");
  await f.service();
  let knownLease = await value('select public.claim_buffer_reconciliation() as v');
  const priorCheck = knownLease.checkedAt;
  assert.equal(await value('select public.reconcile_buffer_destination($1,$2,$3,null,null,null) as v',
    [knownLease.eventId,knownLease.channelId,knownLease.leaseToken]), true);
  await db.exec('reset role');
  await db.query("update public.buffer_destinations set reconcile_at=now()-interval '1 second' where provider_post_id='provider-1'");
  await f.service();
  knownLease = await value('select public.claim_buffer_reconciliation() as v');
  assert.equal(knownLease.checkedAt, priorCheck, 'failed read does not look like a successful provider verification');
  assert.equal(knownLease.providerPostId, 'provider-1', 'known posts do not expire after 96 unavailable reads');
  assert.equal(knownLease.reconcileAttempts, 96);
  const reconcile = "select public.reconcile_buffer_destination($1,$2,$3,$4,'sent',null) as v";
  assert.equal(await value(reconcile, [knownLease.eventId,knownLease.channelId,knownLease.leaseToken,'other-provider']), false);
  const scheduled = "select public.reconcile_buffer_destination($1,$2,$3,$4,'scheduled',null) as v";
  assert.equal(await value(scheduled, [knownLease.eventId,knownLease.channelId,knownLease.leaseToken,'provider-1']), true);
  await db.exec('reset role');
  const afterScheduled = (await db.query("select reconcile_attempts,reconcile_at > now()+interval '59 minutes' as deferred from public.buffer_destinations where provider_post_id='provider-1'")).rows[0];
  assert.deepEqual(afterScheduled, { reconcile_attempts: 0, deferred: true }, 'success resets consecutive failures and schedules slower checks');
  await db.query("update public.buffer_destinations set reconcile_at=now()-interval '1 second' where provider_post_id='provider-1'");
  await f.service();
  knownLease = await value('select public.claim_buffer_reconciliation() as v');
  assert.equal(await value(reconcile, [knownLease.eventId,knownLease.channelId,knownLease.leaseToken,'provider-1']), true);

  // A correction can explicitly retry a definite preview failure, but it must
  // reuse the exact event/job and may not erase prior spend or reopen any send.
  const retryPreview = (eventId) => value('select public.owner_retry_buffer_preview($1) as v', [eventId]);
  const failPreview = (lease, code) => value('select public.finish_buffer_preview($1,$2,null,$3,false) as v',
    [lease.job.id, lease.job.lease_token, code]);
  await f.owner();
  const retryArticle = await f.save('buffer-retry');
  await f.publish(retryArticle);
  const retryEvent = (await f.distribution(retryArticle)).events[0];
  assert.equal(await retryPreview(retryEvent.eventId), false, 'a queued preview cannot be reset');
  assert.equal(await retryPreview(expiring.eventId), false, 'armed history cannot be retried');
  await f.service();
  const beforeRetry = await f.claimPreview();
  const reserve = 'select public.reserve_ai_usage($1,$2,500,5000) as v';
  const reservation = await value(reserve, [beforeRetry.job.id, beforeRetry.job.lease_token + ':distribution:preview']);
  assert.equal(await failPreview(beforeRetry, 'PREVIEW_FAILED'), true);
  await f.owner();
  assert.equal((await f.distribution(retryArticle)).events[0].canRetryPreview, false);
  assert.equal(await retryPreview(retryEvent.eventId), false, 'unresolved usage cannot be retried by owner');
  await f.service();
  await value('select public.settle_ai_usage($1,320) as v', [reservation]);
  await f.owner();
  assert.equal((await f.distribution(retryArticle)).events[0].canRetryPreview, true);
  assert.equal(await retryPreview(retryEvent.eventId), true);
  assert.equal((await f.distribution(retryArticle)).events[0].canRetryPreview, false);
  assert.equal(await retryPreview(retryEvent.eventId), false);
  assert.equal((await f.distribution(retryArticle)).events[0].destinations[0].status, 'pending');
  await f.service();
  const afterRetry = await f.claimPreview();
  assert.equal(afterRetry.event.eventId, beforeRetry.event.eventId);
  assert.equal(afterRetry.job.id, beforeRetry.job.id);
  assert.notEqual(afterRetry.job.lease_token, beforeRetry.job.lease_token);
  assert.equal(afterRetry.job.attempts, 1);
  assert.equal(await failPreview(afterRetry, 'AI_UNAVAILABLE'), true);
  assert.equal(await f.claim(), null);
  await f.owner();
  assert.equal(await retryPreview(retryEvent.eventId), false, 'only one explicit additional attempt cycle');
  assert.equal(await value("select actual_microusd::int as v from public.ai_usage_reservations where id=$1 and state='settled'", [reservation]), 320);

  const staleRetryArticle = await f.save('buffer-retry-disabled');
  await f.publish(staleRetryArticle);
  const staleRetryEvent = (await f.distribution(staleRetryArticle)).events[0];
  await f.service();
  assert.equal(await failPreview(await f.claimPreview(), 'AI_UNAVAILABLE'), true);
  await f.owner();
  const retrySettings = await f.settings();
  const selected = retrySettings.channels.filter(c => c.selected).map(c => c.channelId);
  await f.set(retrySettings.generation, false, 'draft', selected);
  assert.equal(await retryPreview(staleRetryEvent.eventId), false, 'disabled event cannot be retried');
  // A successful observation that no longer covers the bound identity must
  // fence old intent even if a later environment rotates back to the old key.
  for (const observedAccount of ['replacement-account', 'fixture-account']) {
    const before = await f.settings();
    const connected = await value("select public.owner_set_buffer_settings($1,true,'draft',$2,'2027-01-01') as v",
      [before.generation, selected]);
    const rotationArticle = await f.save('buffer-rotation-' + observedAccount);
    await f.publish(rotationArticle);
    await f.service();
    await f.preview();
    const pending = await f.claim();
    assert.ok(pending);
    const health = 'select public.store_buffer_health($1,$2,$3,$4,$5,clock_timestamp(),null) as v';
    assert.equal(await value(health, [owner, connected.generation, null, null, 'insufficient_scope']), true);
    await f.owner();
    assert.equal((await f.settings()).enabled, true, 'generic scope error must not reset identity');
    await f.service();
    assert.equal(await value(health, [owner, connected.generation, observedAccount, 'other-org', 'binding_lost']), false);
    assert.equal(await value(health.replace('clock_timestamp()', "(clock_timestamp()-interval '5 seconds')"),
      [owner, connected.generation, observedAccount, 'fixture-org', 'binding_lost']), true,
      'a verified binding loss must fence the same generation even if an overlapping old-key health check returned first');
    assert.equal(await f.arm(pending), null);
    await f.owner();
    const revoked = await f.settings();
    assert.deepEqual([revoked.enabled, revoked.generation, revoked.accountId, revoked.organizationId, revoked.keyExpiry, revoked.channels],
      [false, connected.generation + 1, null, null, null, []]);
    await f.service();
    assert.equal(await f.discover(revoked.generation), true, 'returning to the old provider account needs deliberate re-enable');
    await f.owner();
    assert.equal((await f.settings()).enabled, false);
    assert.equal((await f.settings()).channels.some(channel => channel.selected), false);
    assert.equal(await f.approve(pending.eventId, pending.channelId, pending.previewHash), false);
    await f.service();
    await value('select public.recover_buffer_work() as v');
    assert.equal(await f.claim(), null);
    await f.owner();
  }

  const beforeCooldown = await f.settings();
  await f.set(beforeCooldown.generation, true, 'draft');
  const throttledArticle = await f.save('buffer-throttled');
  await f.publish(throttledArticle);
  await f.service();
  await f.preview();
  const throttled = await f.claim();
  assert.ok(throttled);
  const limit = "select public.store_buffer_health($1,$2,null,null,'rate_limited',clock_timestamp(),null) as v";
  assert.equal(await value(limit, [owner, throttled.generation]), true);
  assert.equal(await f.discover(throttled.generation), true, 'overlapping healthy read cannot erase the cooldown');
  assert.equal(await f.arm(throttled), null, 'cooldown also fences a claimed but not yet armed destination');
  assert.equal(await f.claim(), null, 'a different channel must not burn an attempt during cooldown');
  assert.equal(await value('select public.claim_buffer_reconciliation() as v'), null);
  assert.equal(await value('select public.next_buffer_health_check() as v'), null);
  assert.equal(await value('select public.buffer_work_due() as v'), false);
  await f.owner();
  const cooling = await f.settings();
  assert.equal(cooling.providerHealth, 'rate_limited');
  assert.ok(cooling.rateLimitedUntil);
  await f.service();
  assert.equal(await value('select public.record_operational_diagnostic($1) as v', [JSON.stringify({
    ...diagnostic, diagnosticId: randomUUID(), code: 'PROVIDER_BLOCKED', stage: 'distribution.health',
    eventId: throttled.eventId, destinationId: throttled.destinationId, attempt: throttled.attempts,
  })]), true);
  await f.owner();
  const cooldownHistory = await value('select public.owner_operational_diagnostics(p_event_id => $1) as v', [throttled.eventId]);
  assert.equal(Date.parse(cooldownHistory[0].nextRetryAt), Date.parse(cooling.rateLimitedUntil));
  await db.exec('reset role');
  await db.query("update public.buffer_settings set rate_limited_until=now()-interval '1 second' where owner_id=$1", [owner]);
  await f.service();
  assert.equal(await value('select public.buffer_work_due() as v'), true);
  assert.ok(await f.claim(), 'provider work resumes naturally when cooldown ends');

  await f.role('anon');
  await assert.rejects(retryPreview(retryEvent.eventId), { code: '42501' });
  await assert.rejects(f.settings(), { code: '42501' });
  await assert.rejects(f.distribution(first), { code: '42501' });
  await f.role('authenticated', other);
  await assert.rejects(f.settings(), { code: '42501' });
  await assert.rejects(f.distribution(first), { code: '42501' });
  await db.exec('reset role');
  // Synthetic second owner verifies scoping without changing the single-owner product constraint.
  await db.exec("drop index public.one_site_owner");
  await db.query('insert into public.owners (user_id) values ($1)', [other]);
  await f.role('authenticated', other);
  assert.deepEqual((await f.settings()).channels, []);
  await assert.rejects(f.distribution(first), { code: '42501' });
  assert.equal(await f.approve(updated.eventId, copy.channelId, copy.previewHash), false);
  assert.equal(await retryPreview(retryEvent.eventId), false);
  assert.deepEqual(await value('select public.owner_operational_diagnostics(p_article_id => $1) as v', [first.articleId]), []);
  await db.exec('reset role');
  await db.query("update public.operational_diagnostics set created_at=now()-interval '31 days' where diagnostic_id=$1", [diagnostic.diagnosticId]);
  await f.owner();
  const visible = await value('select public.owner_operational_diagnostics(p_article_id => $1) as v', [first.articleId]);
  assert.ok(!visible.some(d => d.diagnosticId === diagnostic.diagnosticId));
  await assert.rejects(value('select public.prune_operational_diagnostics() as v'), { code: '42501' });
  await f.service();
  assert.equal(await value('select public.prune_operational_diagnostics() as v'), 1);
  assert.equal(await value('select public.prune_operational_diagnostics() as v'), 0);
  for (const role of ['authenticated', 'anon', 'service_role']) {
    await f.role(role, owner);
    await assert.rejects(db.query('update public.buffer_destinations set status = status'), { code: '42501' });
  }
  await db.exec('reset role');
}
