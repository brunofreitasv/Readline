import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

export async function checkPublicationOutbox(db, { owner, other }) {
  await db.exec('begin');
  try {
    const role = (name, user = '') => db.exec(`reset role; set role ${name}; set "request.jwt.claim.sub" = '${user}'`);
    const value = async (sql, args) => (await db.query(sql, args)).rows[0]?.value;
    const ownerRole = () => role('authenticated', owner);
    const service = () => role('service_role');
    const hash = 'a'.repeat(64);
    const save = (article, expected, body, tags = ['one', 'two'], slug = 'outbox-original') => value(
      "select public.save_article_revision_v2($1,'pt','Original',$5,$2,$4,$3,null,$6) as value",
      [article, body, hash, tags, slug, expected]);
    const preview = (article) => value('select public.owner_publication_lifecycle($1) as value', [article]);
    const publish = async (revision, digest = hash, job = null, status = null, lifecycle = null) => {
      const article = await value('select article_id as value from public.article_revisions where id=$1', [revision]);
      const token = lifecycle ?? (await preview(article)).lifecycleToken;
      return value('select public.approve_and_publish_review_v3($1,$2,$3,$4,$5,$6) as value', [revision, digest, [], job, status, token]);
    };
    const status = (article) => value('select public.owner_publication_outbox_status($1) as value', [article]);
    const current = (event) => value('select public.publication_event_is_current($1) as value', [event]);
    const retry = (event) => value('select public.retry_publication_event($1) as value', [event]);
    const claim = () => value('select public.claim_publication_event() as value');
    const prepare = (event, lease, url) => value('select public.prepare_publication_event($1,$2,$3) as value', [event, lease, url]);
    const finish = (event, lease, outcome) => value('select public.finish_publication_event($1,$2,$3) as value', [event, lease, outcome]);
    const count = () => value('select count(*)::int as value from public.publication_outbox');
    const countPrivileged = async () => { await db.exec('reset role'); const n = await count(); await service(); return n; };
    const rejects = async (fn, reason) => {
      await db.exec('savepoint expected_failure');
      try { await assert.rejects(fn, reason); }
      finally { await db.exec('rollback to expected_failure; release expected_failure'); }
    };
    await db.query('insert into public.owners(user_id) values ($1) on conflict do nothing', [owner]);
    await ownerRole();
    const first = await save(null, null, 'Only the approved article.');
    const article = await value('select article_id as value from public.article_revisions where id=$1', [first]);
    const initial = await preview(article);
    assert.equal(initial.wasPublished, false);
    assert.match(initial.lifecycleToken, /^[a-f0-9]{64}$/);
    await rejects(() => value('select public.approve_and_publish_review_v2($1,$2,$3,null,null)', [first, hash, []]), { code: '42501' });
    await rejects(() => publish(first, 'b'.repeat(64)), /STALE/);
    assert.equal(await status(article), null);
    await db.exec('reset role; savepoint event_insert_failure');
    await db.exec(`create function public.test_decline_outbox_insert() returns trigger language plpgsql as $$
      begin raise exception 'TEST_EVENT_INSERT_FAILED'; end $$;
      create trigger test_decline_outbox_insert before insert on public.publication_outbox
      for each row execute function public.test_decline_outbox_insert();`);
    await ownerRole();
    await rejects(() => publish(first), /TEST_EVENT_INSERT_FAILED/);
    assert.equal(await value('select count(*)::int as value from public.publications where article_id=$1', [article]), 0);
    assert.equal(await value('select count(*)::int as value from public.publication_approvals where article_id=$1', [article]), 0);
    await db.exec('rollback to event_insert_failure; release event_insert_failure');
    await ownerRole();
    await db.exec('savepoint rollback_publish');
    await publish(first);
    assert.equal((await status(article)).status, 'pending');
    await db.exec('rollback to rollback_publish; release rollback_publish');
    assert.equal(await status(article), null);
    const publicationId = await publish(first);
    const firstEvent = (await status(article)).eventId;
    const draft = await save(article, first, 'Private draft material.');
    assert.equal(await publish(first, hash, null, null, initial.lifecycleToken), publicationId, 'late identical live retry is a no-op');
    assert.equal((await status(article)).eventId, firstEvent);
    const queuedReview = await value("select public.enqueue_job('review',$1) as value", [draft]);
    await rejects(() => publish(draft), /REVIEW_ACTIVE/);
    await db.query('select public.cancel_job($1)', [queuedReview.id]);
    await rejects(() => publish(draft), /REVIEW_STALE/);
    await rejects(count, { code: '42501' });
    await rejects(claim, { code: '42501' });
    await rejects(() => current(firstEvent), { code: '42501' });
    await role('authenticated', other);
    await rejects(() => preview(article), { code: '42501' });
    await rejects(() => status(article), { code: '42501' });
    await rejects(() => retry(firstEvent), { code: '42501' });
    await role('anon');
    await rejects(count, { code: '42501' });
    await rejects(() => preview(article), { code: '42501' });
    await rejects(() => status(article), { code: '42501' });
    await service();
    assert.equal(await countPrivileged(), 1);
    assert.equal(await current(firstEvent), true);
    assert.equal(await current(randomUUID()), false);
    const original = await claim();
    const url = 'https://blog.example/pt/artigos/outbox-original';
    assert.equal(original.event.eventId, firstEvent);
    assert.equal(original.event.eventType, 'article.published');
    assert.equal(original.event.publicationId, publicationId);
    assert.equal(original.event.revisionId, first);
    assert.equal(original.event.bodyMarkdown, 'Only the approved article.');
    assert.equal(original.event.publicationVersion, 1);
    assert.equal(await claim(), null);
    assert.equal(await prepare(firstEvent, randomUUID(), url), null);
    assert.equal((await prepare(firstEvent, original.leaseToken, url)).canonicalUrl, url);
    assert.equal(await finish(firstEvent, original.leaseToken, 'WEBHOOK_UNCERTAIN'), true);
    assert.equal(await claim(), null, 'retry has positive backoff');
    await db.exec('reset role; update public.publication_outbox set available_at=now()');
    await service();
    const second = await claim();
    assert.notEqual(second.leaseToken, original.leaseToken);
    assert.equal(await finish(firstEvent, original.leaseToken, 'accepted'), false);
    assert.equal((await prepare(firstEvent, second.leaseToken, 'https://changed.example/pt/artigos/outbox-original')).canonicalUrl, url);
    assert.equal(await finish(firstEvent, second.leaseToken, 'accepted'), true);
    await ownerRole();
    assert.equal((await status(article)).status, 'accepted');
    assert.equal(await retry(firstEvent), false);
    const preUpdate = (await preview(article)).lifecycleToken;
    assert.equal(await publish(draft, hash, queuedReview.id, 'cancelled', preUpdate), publicationId);
    const update = (await status(article)).eventId;
    assert.notEqual(update, firstEvent);
    await service();
    assert.equal(await current(firstEvent), false);
    const updatedLease = await claim();
    assert.equal(updatedLease.event.eventType, 'article.updated');
    assert.equal(updatedLease.event.publicationVersion, 2);
    await ownerRole();
    await db.query("select public.unpublish_article($1,'pt')", [article]);
    assert.equal(await status(article), null);
    assert.equal(await retry(update), false);
    await service();
    assert.equal(await current(update), false);
    assert.equal(await prepare(update, updatedLease.leaseToken, url), null);
    assert.equal(await finish(update, updatedLease.leaseToken, 'accepted'), false);
    await ownerRole();
    await rejects(() => publish(draft, hash, queuedReview.id, 'cancelled', preUpdate), /PUBLICATION_STALE/);
    assert.equal(await status(article), null, 'an earlier publish approval cannot undo withdrawal');
    const withdrawn = await preview(article);
    assert.notEqual(withdrawn.lifecycleToken, preUpdate);
    assert.equal(withdrawn.publishedRevisionId, null);
    assert.equal(withdrawn.publishedSlug, null);
    assert.equal(withdrawn.wasPublished, true);
    assert.equal(await publish(draft, hash, queuedReview.id, 'cancelled', withdrawn.lifecycleToken), publicationId);
    const republished = (await status(article)).eventId;
    await service();
    assert.equal(await current(republished), true);
    assert.equal(await current(update), false);
    const last = await claim();
    assert.equal(last.event.publicationVersion, 3);
    assert.equal(last.event.eventType, 'article.updated');
    await rejects(() => db.query("update public.publication_outbox set snapshot='{}'"), { code: '42501' });
    await db.exec('reset role');
    await rejects(() => db.query("update public.publication_outbox set snapshot='{}'"), /IMMUTABLE/);
    await service();
    assert.equal(await finish(republished, last.leaseToken, 'INVALID_PUBLICATION_EVENT'), true);
    await ownerRole();
    assert.equal((await status(article)).status, 'failed');
    assert.equal(await retry(republished), true);
    assert.equal(await retry(republished), false);
    await service();
    for (let attempt = 1; attempt <= 5; attempt++) {
      const leased = await claim();
      assert.equal(leased.event.eventId, republished);
      assert.notEqual(leased.leaseToken, last.leaseToken);
      await db.exec("reset role; update public.publication_outbox set lease_until=now() - interval '1 minute' where status='delivering'");
      await service();
      assert.equal(await finish(republished, leased.leaseToken, 'accepted'), false);
    }
    assert.equal(await claim(), null, 'the expired fifth lease is reaped, not claimed a sixth time');
    await ownerRole();
    assert.equal((await status(article)).status, 'failed');
    assert.equal(await countPrivileged(), 3);

    // Restore/import uses direct writes, not the explicit owner RPC. It must
    // not produce an event and a later re-publication is not a first send.
    await ownerRole();
    const legacy = await save(null, null, 'Legacy public text', ['old', null], 'legacy-restore');
    const legacyArticle = await value('select article_id as value from public.article_revisions where id=$1', [legacy]);
    await db.exec('reset role');
    await db.query(`insert into public.publications(article_id,revision_id,locale,title,slug,body,tags,hash)
      select article_id,id,locale,title,slug,body,tags,hash from public.article_revisions where id=$1`, [legacy]);
    assert.equal(await countPrivileged(), 3);
    await ownerRole();
    assert.equal(await status(legacyArticle), null);
    const restored = await preview(legacyArticle);
    await publish(legacy, hash, null, null, restored.lifecycleToken);
    assert.equal(await status(legacyArticle), null);
    await db.query("select public.unpublish_article($1,'pt')", [legacyArticle]);
    await rejects(() => publish(legacy, hash, null, null, restored.lifecycleToken), /PUBLICATION_STALE/);
    const withdrawnLegacy = await preview(legacyArticle);
    assert.equal(withdrawnLegacy.wasPublished, true);
    assert.equal(withdrawnLegacy.publishedSlug, null);
    await role('anon');
    assert.equal(await value('select count(*)::int as value from public.publications where article_id=$1', [legacyArticle]), 0);
    await ownerRole();
    await publish(legacy, hash, null, null, withdrawnLegacy.lifecycleToken);
    const legacyEventId = (await status(legacyArticle)).eventId;
    await role('anon');
    assert.equal(await value('select body as value from public.publications where article_id=$1', [legacyArticle]), 'Legacy public text');
    await service();
    const legacyEvent = await claim();
    assert.equal(legacyEvent.event.eventId, legacyEventId);
    assert.equal(legacyEvent.event.eventType, 'article.updated');
    assert.equal(legacyEvent.event.publicationVersion, 1);
    assert.deepEqual(legacyEvent.event.tags, ['old', null]);
    assert.equal(await countPrivileged(), 4);
  } finally {
    await db.exec('rollback');
  }
}
