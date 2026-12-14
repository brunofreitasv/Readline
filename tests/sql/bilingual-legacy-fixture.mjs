import assert from 'node:assert/strict';

const legacyOwner = '00000000-0000-4000-8000-000000000012';
const originalHash = 'a'.repeat(64);
const generatedHash = 'b'.repeat(64);
const correctedHash = 'c'.repeat(64);
const canonical = 'https://legacy.example.test/en/articles/hand-edited';
const correctedBody = 'English text corrected by the editor.';
const settings = {
  title_pt: 'Editora', title_en: 'Editor', bio_pt: 'Bio revisada', bio_en: 'Hand-edited biography',
  site_title: 'Arquivo', browser_title: 'Editorial Archive',
  slogan_pt: 'Notas técnicas', slogan_en: 'Editorial notes',
};

const rows = async (db, sql, args) => (await db.query(sql, args)).rows;
const value = async (db, sql, args) => (await rows(db, sql, args))[0].value;
const asOwner = (db) => db.exec(`set role authenticated; set "request.jwt.claim.sub" = '${legacyOwner}'`);
const asAnon = (db) => db.exec(`set role anon; set "request.jwt.claim.sub" = ''`);
const snapshot = async (db, table, order) => (await rows(db,
  `select to_jsonb(t) as value from public.${table} t order by ${order}`)).map((row) => row.value);

// Compare every pre-existing field, but allow additive migration columns.
const legacyProjection = (actual, expected) =>
  Object.fromEntries(Object.keys(expected).map((key) => [key, actual[key]]));

const tables = {
  articles: 'id',
  article_revisions: 'id',
  article_heads: 'article_id, locale',
  publications: 'id',
  publication_approvals: 'id',
  review_findings: 'id',
  channel_versions: 'id',
  channel_version_heads: 'revision_id, channel',
  manual_channel_publications: 'version_id',
  linkedin_publications: 'job_id',
  resume_draft: 'singleton',
  resume_release: 'singleton',
  site_settings: 'singleton',
  jobs: 'id',
  ai_usage_reservations: 'id',
};

async function readStored(db) {
  await db.exec('set role service_role');
  try {
    const stored = {};
    for (const [table, order] of Object.entries(tables)) stored[table] = await snapshot(db, table, order);
    return stored;
  } finally {
    await db.exec('reset role');
  }
}

async function readPublic(db) {
  await asAnon(db);
  try {
    return {
      articles: await rows(db, `select id, article_id, revision_id, locale, slug, title, body, hash, published_at
        from public.publications order by locale, slug`),
      archive: await Promise.all(['pt', 'en'].map((locale) =>
        value(db, "select public.read_blog_archive($1,'blog','','',0,24,true) as value", [locale]))),
      resume: await rows(db, 'select content, source_revision, published_at from public.resume_release'),
      settings: await rows(db, `select ${Object.keys(settings).join(', ')} from public.site_settings`),
    };
  } finally {
    await db.exec('reset role');
  }
}

export async function seedLegacyBilingual(db, { reviewedDraft = false } = {}) {
  await db.query('insert into public.owners(user_id) values ($1)', [legacyOwner]);
  await asOwner(db);
  const save = (article, locale, title, slug, body, hash, source = null, head = null) =>
    value(db, 'select public.save_article_revision($1,$2,$3,$4,$5,array[]::text[],$6,$7,$8) as value',
      [article, locale, title, slug, body, hash, source, head]);
  const publish = (id, hash, acknowledged = []) =>
    value(db, 'select public.approve_and_publish($1,$2,$3) as value', [id, hash, acknowledged]);
  const articleFor = (id) => value(db, 'select article_id as value from public.article_revisions where id=$1', [id]);
  const enqueue = (kind, revision) => value(db, 'select public.enqueue_job($1,$2) as value', [kind, revision]);
  const claim = () => value(db, 'select public.claim_job() as value');
  const pt = await save(null, 'pt', 'Original', 'original', 'Texto original.', originalHash);
  const article = await articleFor(pt);
  await db.exec('set role service_role');
  const finding = (await rows(db, `insert into public.review_findings(revision_id,status,quote,explanation)
    values($1,'inconclusive','Texto original.','Synthetic finding') returning id`, [pt]))[0].id;
  await asOwner(db);
  const ptPublication = await publish(pt, originalHash, [finding]);
  const completed = await enqueue('translation', pt);
  await db.exec('set role service_role');
  const translationLease = await claim();
  assert.equal(translationLease.id, completed.id);
  const settledReservation = await value(db, 'select public.reserve_ai_usage($1,$2,300,1000) as value',
    [completed.id, `${translationLease.lease_token}:legacy-completed`]);
  await db.query('select public.settle_metered_ai_usage($1,240,120,50,0)', [settledReservation]);
  await db.query(`select public.finish_translation_job($1,$2,'First translation','first-translation',
    'Generated draft.',array[]::text[],$3)`, [completed.id, translationLease.lease_token, generatedHash]);
  await asOwner(db);
  const generated = await value(db, "select revision_id as value from public.article_heads where article_id=$1 and locale='en'", [article]);
  const en = await save(article, 'en', 'Hand edited', 'hand-edited', correctedBody, correctedHash, pt, generated);
  const enPublication = await publish(en, correctedHash);
  const channel = await value(db, "select public.create_channel_version($1,'substack','Reviewed social copy',$2,$3) as value",
    [en, 'd'.repeat(64), canonical]);
  await db.query('select public.record_manual_channel_publication($1,$2)', [channel, 'https://social.example.test/archive']);

  const withdrawn = await save(null, 'pt', 'Retirado', 'retirado', 'Texto retirado.', 'e'.repeat(64));
  const withdrawnArticle = await articleFor(withdrawn);
  const withdrawnPublication = await publish(withdrawn, 'e'.repeat(64));
  await db.query("select public.unpublish_article($1,'pt')", [withdrawnArticle]);

  const running = await enqueue('translation', pt);
  await db.exec('set role service_role');
  const runningLease = await claim();
  assert.equal(runningLease.id, running.id);
  const reservation = await value(db, 'select public.reserve_ai_usage($1,$2,500,1000) as value',
    [running.id, `${runningLease.lease_token}:legacy`]);
  await asOwner(db);
  const pending = await enqueue('translation', withdrawn);
  const unrelated = await enqueue('review', pt);

  const empty = { experience: [], education: [], skills: [] };
  const releasedResume = {
    pt: { ...empty, summary: 'Currículo publicado' },
    en: { ...empty, summary: 'Reviewed English résumé' },
  };
  const changeResume = (action, revision, content = null) =>
    value(db, 'select public.change_resume($1,$2,$3) as value', [action, revision, content]);
  const first = await changeResume('save', 0, releasedResume);
  assert.equal((await changeResume('review', first.revision)).reviewed, true);
  await changeResume('publish', first.revision);
  const later = await changeResume('save', first.revision, {
    ...releasedResume, en: { ...empty, summary: 'Unpublished manual correction' },
  });
  assert.equal(later.reviewed, false);
  if (reviewedDraft) assert.equal((await changeResume('review', later.revision)).reviewed, true);
  await db.query(`insert into public.site_settings(${Object.keys(settings).join(', ')})
    values($1,$2,$3,$4,$5,$6,$7,$8)`, Object.values(settings));
  await db.exec('reset role');

  const stored = await readStored(db);
  const publicRows = await readPublic(db);
  assert.deepEqual(publicRows.articles.map(({ id, slug, hash }) => ({ id, slug, hash })), [
    { id: enPublication, slug: 'hand-edited', hash: correctedHash },
    { id: ptPublication, slug: 'original', hash: originalHash },
  ]);
  assert.equal(publicRows.articles[0].body, correctedBody);
  assert.deepEqual(publicRows.archive.map(({ items }) => items.map(({ id }) => id)),
    [[ptPublication], [enPublication]]);
  assert.equal(stored.article_revisions.find((row) => row.id === generated).hash, generatedHash);
  assert.ok(stored.publications.find((row) => row.id === withdrawnPublication).withdrawn_at);
  assert.equal(stored.channel_versions[0].blog_url, canonical);
  assert.equal(stored.jobs.find((row) => row.id === pending.id).status, 'queued');
  assert.equal(stored.jobs.find((row) => row.id === running.id).status, 'running');
  assert.equal(stored.jobs.find((row) => row.id === completed.id).status, 'succeeded');
  const reviewJob = stored.jobs.find((row) => row.id === unrelated.id);
  assert.equal(reviewJob.kind, 'review');
  assert.equal(reviewJob.status, 'queued');
  assert.equal(stored.ai_usage_reservations.find((row) => row.id === reservation).state, 'reserved');
  const settled = stored.ai_usage_reservations.find((row) => row.id === settledReservation);
  assert.equal(settled.state, 'settled');
  assert.equal(settled.actual_microusd, 240);
  assert.equal(stored.resume_draft[0].reviewed_revision, reviewedDraft ? later.revision : null);
  assert.deepEqual(publicRows.resume.map((row) => row.content), [releasedResume]);
  assert.deepEqual(publicRows.settings, [settings]);
  return {
    owner: legacyOwner,
    ids: { article, pt, en, generated, ptPublication, enPublication, finding, channel,
      withdrawnArticle, withdrawn, withdrawnPublication, pending: pending.id, running: running.id,
      completed: completed.id, unrelated: unrelated.id, reservation, settledReservation },
    stored, publicRows,
  };
}

export async function assertLegacyBilingualPreserved(db, fixture) {
  const obsolete = new Set([fixture.ids.pending, fixture.ids.running]);
  const stored = await readStored(db);
  for (const table of Object.keys(tables)) {
    const actual = stored[table];
    const expected = fixture.stored[table];
    assert.equal(actual.length, expected.length, `${table}: legacy row count changed`);
    for (const [i, before] of expected.entries()) {
      const after = legacyProjection(actual[i], before);
      if (table === 'jobs' && obsolete.has(before.id) && after.status === 'cancelled') {
        assert.equal(before.kind, 'translation');
        assert.equal(after.lease_token, null);
        assert.equal(after.lease_until, null);
        assert.ok(after.updated_at >= before.updated_at);
        // Cancellation may clear the lease and update status bookkeeping, never job identity or work history.
        assert.deepEqual(after, {
          ...before, status: 'cancelled', lease_token: null, lease_until: null,
          updated_at: after.updated_at, error_code: after.error_code,
        }, `jobs: cancelled legacy translation ${before.id}`);
      } else if (table === 'ai_usage_reservations' && before.id === fixture.ids.reservation) {
        const status = stored.jobs.find((job) => job.id === before.job_id)?.status;
        assert.deepEqual(after, { ...before, state: status === 'cancelled' ? 'uncertain' : 'reserved' },
          'legacy reservation must be retained, and marked uncertain if the leased job is cancelled');
      } else {
        assert.deepEqual(after, before, `${table}: legacy row ${before.id ?? i} changed`);
      }
    }
  }
  // Check archive and direct public reads under RLS, not just service-role snapshots.
  assert.deepEqual(await readPublic(db), fixture.publicRows, 'anonymous public projection changed');
}
