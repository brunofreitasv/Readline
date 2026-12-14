import assert from 'node:assert/strict';

export async function checkArticleDirection(db, { owner, other }) {
  const as = (role, id = '') => db.exec(`reset role; set role ${role}; set "request.jwt.claim.sub" = '${id}'`);
  const value = async (sql, args) => (await db.query(sql, args)).rows[0].value;
  const hash = 'd'.repeat(64);
  const save = (article, locale, source = null, head = null) => value(
    "select public.save_article_revision_v2($1,$2,'Title','direction-test','Body',array[]::text[],$3,$4,$5) as value",
    [article, locale, hash, source, head],
  );
  const revision = (id) => value("select to_jsonb(r) as value from public.article_revisions r where id=$1", [id]);
  const promote = (article, locale, original, chosen) => value(
    'select public.promote_article_source($1,$2,$3,$4,$5) as value', [article, locale, original, chosen, hash],
  );
  const finish = (job, lease) => db.query('select public.finish_translation_job($1,$2,$3,$4,$5,$6,$7)',
    [job.id, lease.lease_token, 'Título', 'direction-test', 'Conteúdo', [], hash]);
  const publish = (id) => db.query('select public.approve_and_publish($1,$2)', [id, hash]);

  await as('authenticated', owner);
  const en = await save(null, 'en');
  const enOriginal = await revision(en);
  const article = enOriginal.article_id;
  assert.equal(enOriginal.source_revision_id, null);
  assert.equal(await value('select source_locale as value from public.articles where id=$1', [article]), 'en');
  const foreign = await save(null, 'en');
  await assert.rejects(save(article, 'pt', foreign), /INVALID_TRANSLATION_SOURCE/);
  await assert.rejects(save(article, 'pt'), /INVALID_TRANSLATION_SOURCE/);
  await assert.rejects(save(article, 'en', en, en), /INVALID_TRANSLATION_SOURCE/);
  const pt = await save(article, 'pt', en);
  assert.equal((await revision(pt)).source_revision_id, en);
  assert.equal((await revision(pt)).source_pt_revision_id, null);
  await assert.rejects(save(article, 'pt', pt, pt), /INVALID_TRANSLATION_SOURCE/);
  await assert.rejects(save(article, 'pt', en), /CONFLICT/);
  await as('service_role');
  await db.query('select public.confirm_article_pair($1,$2,$3,$4,$4)', [owner,en,pt,hash]);
  await as('authenticated', owner);
  await publish(en);
  await publish(pt);
  assert.equal(await value("select source_revision_id as value from public.publications where revision_id=$1", [pt]), en);
  await assert.rejects(db.query('update public.articles set source_locale=\'pt\' where id=$1', [article]), /permission denied/);
  await assert.rejects(db.query("insert into public.articles(owner_id,source_locale) values($1,'pt')", [owner]), /permission denied/);
  await assert.rejects(db.query("insert into public.article_revisions(article_id,locale,title,slug,body,hash) values($1,'pt','Fake','fake','Fake',$2)", [article, hash]), /permission denied/);
  await assert.rejects(db.query("update public.article_heads set revision_id=$1 where article_id=$2 and locale='en'", [en, article]), /permission denied/);
  await assert.rejects(db.query("select public.save_article_revision(null,'pt','Title','old','Body',array[]::text[],$1,null,null)", [hash]), /permission denied/);

  const newerEn = await save(article, 'en', null, en);
  await publish(pt); // exact already-live snapshot is an idempotent no-op
  await db.query("select public.unpublish_article($1,'pt')", [article]);
  await assert.rejects(publish(pt), /STALE/);
  await assert.rejects(save(article, 'pt', en, pt), /INVALID_TRANSLATION_SOURCE/);
  await assert.rejects(promote(article, 'pt', en, pt), /CONFLICT/);
  await assert.rejects(promote(article, 'pt', newerEn, foreign), /CONFLICT/);
  const newPt = await promote(article, 'pt', newerEn, pt);
  assert.notEqual(newPt, pt);
  assert.equal((await revision(newPt)).source_revision_id, null);
  assert.equal((await revision(pt)).source_revision_id, en);
  assert.equal(await value('select source_locale as value from public.articles where id=$1', [article]), 'pt');
  await assert.rejects(publish(newerEn), /STALE/);
  const promotedEn = await promote(article, 'en', newPt, newerEn);
  assert.equal((await revision(promotedEn)).source_revision_id, null);
  assert.equal(await value('select source_locale as value from public.articles where id=$1', [article]), 'en');
  assert.equal(await value("select revision_id as value from public.publications where article_id=$1 and locale='en'", [article]), en);

  // Worker provenance is resolved against the locked persisted direction and both exact heads.
  const enqueue = (source, expected) => value("select public.prepare_article_translation($1,$2,true)->'job' as value", [source, expected]);
  const job = await enqueue(promotedEn, newPt);
  await assert.rejects(enqueue(newPt, promotedEn), /STALE_TRANSLATION/);
  await assert.rejects(db.query('select public.finish_translation_job($1,$2,$3,$4,$5,$6,$7)', [job.id, null, 'Título', 'direction-test', 'Conteúdo', [], hash]), /permission denied/);
  await as('service_role');
  const lease = await value('select public.claim_job() as value');
  assert.equal(lease.id, job.id);
  assert.deepEqual(lease.payload, { sourceLocale: 'en', targetLocale: 'pt',
    expectedTargetRevisionId: newPt, targetSlug: 'direction-test', copy: false, copiedManual: false });
  await finish(job, lease);
  const translated = await value("select revision_id as value from public.article_heads where article_id=$1 and locale='pt'", [article]);
  assert.equal((await revision(translated)).source_revision_id, promotedEn);
  await as('authenticated', owner);
  await assert.rejects(enqueue(promotedEn, newPt), /CONFLICT/);
  await assert.rejects(enqueue(promotedEn, null), /CONFLICT/);

  // A concurrent correction, source save or promotion fences a leased worker.
  for (const race of ['target correction', 'source save', 'promotion']) {
    // Each case needs its own article so prior transitions cannot influence it.
    await as('authenticated', owner);
    const original = await save(null, 'en');
    const isolatedArticle = (await revision(original)).article_id;
    const oldOriginal = original;
    const target = await save(isolatedArticle, 'pt', oldOriginal);
    const next = await value("select public.save_article_revision_v2($1,'en','New title','direction-test','Body',array[]::text[],$2,null,$3) as value", [isolatedArticle, hash, oldOriginal]);
    const pending = await enqueue(next, target);
    await as('service_role');
    const running = await value('select public.claim_job() as value');
    assert.equal(running.id, pending.id);
    await as('authenticated', owner);
    const newHead = race === 'target correction' ? await save(isolatedArticle, 'pt', next, target)
      : race === 'promotion' ? await promote(isolatedArticle, 'pt', next, target) : target;
    if (race === 'source save') await save(isolatedArticle, 'en', null, next);
    await as('service_role');
    await assert.rejects(finish(pending, running), race === 'target correction' ? /CONFLICT/ : /STALE_TRANSLATION/);
    assert.equal(await value("select revision_id as value from public.article_heads where article_id=$1 and locale='pt'", [isolatedArticle]), newHead);
    await as('authenticated', owner);
    await db.query('select public.cancel_job($1)', [pending.id]);
  }

  // A review accepted on a current PT target preserves its EN provenance.
  await as('service_role');
  const finding = await value("insert into public.review_findings(revision_id,status,quote,suggestion) values($1,'inconclusive','Conteúdo','Texto corrigido') returning id as value", [translated]);
  await as('authenticated', owner);
  const corrected = await value("select public.decide_review_finding($1,'accepted','Texto corrigido',$2) as value", [finding, hash]);
  assert.equal((await revision(corrected)).source_revision_id, promotedEn);
  assert.equal((await revision(corrected)).source_pt_revision_id, null);
  await as('service_role');
  const staleFinding = await value("insert into public.review_findings(revision_id,status,quote,suggestion) values($1,'inconclusive','Texto corrigido','Mais texto') returning id as value", [corrected]);
  await as('authenticated', owner);
  await save(article, 'en', null, promotedEn);
  await assert.rejects(db.query("select public.decide_review_finding($1,'accepted','Mais texto',$2)", [staleFinding, hash]), /INVALID_TRANSLATION_SOURCE/);
  assert.equal(await value('select decision as value from public.review_findings where id=$1', [staleFinding]), null);
  const disposable = (await revision(foreign)).article_id;
  await db.query('select public.soft_delete_article($1)', [disposable]);
  assert.ok(await value('select deleted_at as value from public.articles where id=$1', [disposable]));
  await assert.rejects(save(disposable, 'en', null, foreign), /NOT_FOUND/);

  await as('authenticated', other);
  await assert.rejects(save(null, 'en'), /UNAUTHORIZED/);
  await assert.rejects(promote(article, 'pt', promotedEn, translated), /UNAUTHORIZED/);
  await as('anon');
  await assert.rejects(save(null, 'en'), /permission denied/);
  await assert.rejects(promote(article, 'pt', promotedEn, translated), /permission denied/);
  await db.exec('reset role');
  console.log('PASS: EN-first, exact provenance, both promotions, worker direction, active-publication stability and directional ACLs');
}

export async function checkLegacyDirectionUpgrade(db, fixture) {
  const read = async (sql, args) => (await db.query(sql, args)).rows[0];
  assert.equal((await read('select source_locale from public.articles where id=$1', [fixture.ids.article])).source_locale, 'pt');
  for (const [table, id] of [['article_revisions', fixture.ids.en], ['publications', fixture.ids.enPublication]]) {
    assert.equal((await read(`select source_revision_id from public.${table} where id=$1`, [id])).source_revision_id, fixture.ids.pt);
  }
  for (const id of [fixture.ids.pending, fixture.ids.running]) {
    assert.deepEqual(await read('select status,lease_token,lease_until from public.jobs where id=$1', [id]),
      { status: 'cancelled', lease_token: null, lease_until: null });
  }
  assert.equal((await read('select state from public.ai_usage_reservations where id=$1', [fixture.ids.reservation])).state, 'uncertain');
  const previous = fixture.stored.jobs.find((job) => job.id === fixture.ids.running);
  await db.exec('set role service_role');
  try {
    await assert.rejects(db.query("select public.finish_translation_job($1,$2,'Old','old','Old',array[]::text[],$3)",
      [previous.id, previous.lease_token, 'a'.repeat(64)]), /STALE_LEASE/);
  } finally {
    await db.exec('reset role');
  }
}
