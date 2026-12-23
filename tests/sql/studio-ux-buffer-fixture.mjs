import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

// Share the real owner publish and preview-worker setup between PGlite and
// native PostgreSQL concurrency checks.
export async function seedBufferPreviewRaceFixture(db, owner, asOwner, asWorker) {
  const editArticle = randomUUID();
  const editRevision = randomUUID();
  await db.query("insert into public.articles(id,owner_id,source_locale) values ($1,$2,'pt')", [editArticle, owner]);
  await db.query(`insert into public.article_revisions(id,article_id,locale,title,slug,body,hash)
    values ($1,$2,'pt','Manual recovery','manual-recovery','Content.',repeat('a',64))`, [editRevision, editArticle]);
  await db.query("insert into public.article_heads(article_id,locale,revision_id) values ($1,'pt',$2)", [editArticle, editRevision]);

  const lifecycle = await asOwner('select public.owner_publication_lifecycle($1) as result', [editArticle]);
  const requirements = await asOwner('select public.owner_publication_requirements($1) as result', [editRevision]);
  const effects = await asWorker('select public.owner_publication_effects($1,$2,$3) as result', [owner, editArticle, 'live']);
  const attestation = await asWorker('select public.attest_publication_effects($1,$2,$3,$4) as result',
    [owner, editRevision, effects.token, 'live']);
  const release = await asOwner(`select public.approve_and_publish_review_v5($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) as result`,
    [editRevision, 'a'.repeat(64), [], null, null, lifecycle.lifecycleToken, requirements.gap,
      requirements.token, effects.token, attestation]);
  assert.ok(release);

  const event = (await asOwner('select public.owner_article_distribution($1) as result', [editArticle])).events[0];
  assert.ok(event?.eventId);
  await db.query("update public.jobs set available_at=now()-interval '1 day' where publication_event_id=$1", [event.eventId]);
  const generation = await asWorker('select public.claim_buffer_preview() as result');
  assert.equal(generation.event.eventId, event.eventId);
  assert.equal(await asWorker('select public.finish_buffer_preview($1,$2,$3,$4,false,$5,$6,$7) as result',
    [generation.job.id, generation.job.lease_token, null, 'INVALID_PREVIEW', 'hook_too_long', 'test-x', 'hook']), true);
  return { editArticle, editRevision, editEvent: event.eventId, generation };
}
