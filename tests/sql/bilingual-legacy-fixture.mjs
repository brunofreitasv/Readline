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

// These tables are intentionally not granted to service_role. Inspect them as the
// disposable DB administrator (as a backup would), never through a public reader.
const editorialArchive = {
  article_pair_reviews: 'source_revision_id, target_revision_id',
  resume_translation_history: 'id',
  settings_drafts: 'owner_id, section',
  settings_translation_history: 'id',
};

async function readEditorialStored(db) {
  const stored = await readStored(db);
  await db.exec('set role service_role');
  try {
    stored.content_translation_requests = await snapshot(db, 'content_translation_requests', 'id');
    stored.ai_usage_months = await snapshot(db, 'ai_usage_months', 'owner_id, month');
    stored.linkedin_connections = await snapshot(db, 'linkedin_connections', 'owner_id');
  } finally {
    await db.exec('reset role');
  }
  for (const [table, order] of Object.entries(editorialArchive)) {
    stored[table] = await snapshot(db, table, order);
  }
  return stored;
}

async function readEditorialAccess(db) {
  return rows(db, `
    select c.relname, c.relrowsecurity, r.role,
           has_table_privilege(r.role, c.oid, 'SELECT') as readable,
           has_table_privilege(r.role, c.oid, 'INSERT') as insertable,
           has_table_privilege(r.role, c.oid, 'UPDATE') as writable,
           has_table_privilege(r.role, c.oid, 'DELETE') as deletable
    from pg_class c cross join (values ('anon'), ('authenticated'), ('service_role')) r(role)
    where c.relnamespace = 'public'::regnamespace and c.relkind = 'r'
    order by c.relname, r.role`);
}

export async function seedEditorialCheckpoint(db, legacy, { reviewedDraft }) {
  const setRole = (role) => db.exec(`reset role; set role ${role}; set "request.jwt.claim.sub" = '${role === 'authenticated' ? legacy.owner : ''}'`);
  const { article, pt, withdrawn, en, unrelated } = legacy.ids;
  const save = (articleId, locale, slug, hash, source = null, head = null) =>
    value(db, 'select public.save_article_revision_v2($1,$2,$3,$3,$4,array[]::text[],$5,$6,$7) as value',
      [articleId, locale, slug, 'Synthetic text for ' + slug, hash, source, head]);
  const publish = (id, hash) => value(db, 'select public.approve_and_publish($1,$2) as value', [id, hash]);
  const confirm = (source, target, sourceHash, targetHash) => db.query('select public.confirm_article_pair($1,$2,$3,$4,$5)',
    [legacy.owner, source, target, sourceHash, targetHash]);
  const articleFor = (id) => value(db, 'select article_id as value from public.article_revisions where id=$1', [id]);
  const prepare = (source, target = null) => value(db, "select public.prepare_article_translation($1,$2,true)->'job' as value", [source, target]);
  const claim = () => value(db, 'select public.claim_job() as value');
  const reserve = (job) => value(db, 'select public.reserve_ai_usage($1,$2,500,100000) as value', [job.id, `${job.lease_token}:checkpoint`]);
  const resume = (action, rev, content = null, locale = null, replace = false) =>
    value(db, 'select public.change_resume_v2($1,$2,$3,$4,null,$5) as value', [action, rev, content, locale, replace]);
  const setting = (section, action, rev, content = null, locale = null, replace = false) =>
    value(db, 'select public.change_settings_draft($1,$2,$3,$4,$5,null,$6) as value',
      [section, action, rev, content, locale, replace]);

  await setRole('authenticated');
  const enHash = '1'.repeat(64);
  const ptHash = '2'.repeat(64);
  const enOriginal = await save(null, 'en', 'english-original', enHash);
  const enArticle = await articleFor(enOriginal);
  const ptEdition = await save(enArticle, 'pt', 'edicao-portuguesa', ptHash, enOriginal);
  const nextPt = await save(article, 'pt', 'original', ptHash, null, pt);
  const nextEnDraft = await save(article, 'en', 'hand-edited', enHash, nextPt, en);
  const missing = await save(null, 'pt', 'nao-publicado', enHash);
  const missingArticle = await articleFor(missing);
  // 0017 needs a reviewed pair to publish the original, but the target may stay private.
  const sourceOnly = await save(null, 'pt', 'somente-original', ptHash);
  const sourceOnlyArticle = await articleFor(sourceOnly);
  const privateCounterpart = await save(sourceOnlyArticle, 'en', 'private-counterpart', enHash, sourceOnly);
  await setRole('service_role');
  await confirm(enOriginal, ptEdition, enHash, ptHash);
  await confirm(nextPt, nextEnDraft, ptHash, enHash);
  await confirm(sourceOnly, privateCounterpart, ptHash, enHash);
  await setRole('authenticated');
  const enLive = await publish(enOriginal, enHash);
  const ptEditionLive = await publish(ptEdition, ptHash);
  const nextPtLive = await publish(nextPt, ptHash);
  const sourceOnlyLive = await publish(sourceOnly, ptHash);

  // Claim the intended jobs without altering or executing the existing queued review.
  await setRole('service_role');
  const reviewSchedule = await value(db, 'select available_at::text as value from public.jobs where id=$1', [unrelated]);
  await db.query("update public.jobs set available_at='infinity' where id=$1", [unrelated]);
  const shareOrigin = 'https://legacy.example.test';
  const shareUrl = shareOrigin + '/en/articles/english-original';
  await setRole('authenticated');
  const adaptation = await value(db, "select public.enqueue_job('adaptation_linkedin',$1) as value", [enOriginal]);
  await setRole('service_role');
  const adaptLease = await claim();
  assert.equal(adaptLease.id, adaptation.id);
  const settled = await reserve(adaptLease);
  await db.query('select public.settle_metered_ai_usage($1,320,125,40,0)', [settled]);
  const channel = await value(db, "select public.worker_create_channel_version($1,$2,'Fixture LinkedIn version',$3,$4) as value",
    [adaptation.id, adaptLease.lease_token, enHash, shareUrl]);
  await db.query("insert into public.linkedin_connections(owner_id,member_urn,encrypted_token,expires_at,scopes) values($1,'urn:li:person:test','synthetic-checkpoint',now()+interval '1 hour',array['w_member_social'])", [legacy.owner]);
  const send = await value(db, "select public.approve_linkedin($1,$2,$3,'urn:li:person:test',$4,'202610') as value",
    [legacy.owner, channel, enHash, shareOrigin]);
  const sendLease = await claim();
  assert.equal(sendLease.id, send.id);
  await db.query('select public.begin_linkedin_send($1,$2,$3)', [send.id, sendLease.lease_token, shareOrigin]);
  await db.query("update public.jobs set lease_until=now()-interval '1 second' where id=$1", [send.id]);
  assert.equal(await claim(), null);
  await setRole('authenticated');
  const leasedJob = await prepare(missing);
  await setRole('service_role');
  const lease = await claim();
  assert.equal(lease.id, leasedJob.id);
  const leasedReservation = await reserve(lease);
  await db.query('update public.jobs set available_at=$2 where id=$1', [unrelated, reviewSchedule]);

  await setRole('authenticated');
  const queuedTranslation = await prepare(withdrawn);
  const queuedAdaptation = await value(db, "select public.enqueue_job('adaptation_substack',$1) as value", [nextPt]);
  const cv = await resume('status', 0);
  const cvManual = await resume('save_target', cv.revision,
    { ...cv.content.en, summary: 'Updated unpublished English résumé' }, 'en');
  const cvEdited = await resume('save_source', cvManual.revision,
    { ...cv.content.pt, summary: 'Fonte privada do currículo' }, 'pt');
  const cvFinal = reviewedDraft
    ? await resume('review', (await resume('save_target', cvEdited.revision, cvManual.content.en, 'en')).revision)
    : await resume('prepare', cvEdited.revision, null, null, true);
  const profile = await setting('profile', 'status', 0);
  const profileManual = await setting('profile', 'save_target', profile.revision,
    { title: 'Private editor', bio: 'Unpublished profile' }, 'en');
  const profileEdited = await setting('profile', 'save_source', profileManual.revision,
    { localized: { title: 'Perfil privado', bio: 'Rascunho local' } }, 'pt');
  const profilePending = await setting('profile', 'prepare', profileEdited.revision, null, null, true);
  const identity = await setting('identity', 'status', 0);
  await setting('identity', 'promote', identity.revision, null, 'en');
  await db.exec('reset role');

  const stored = await readEditorialStored(db);
  const publicRows = await readPublic(db);
  const access = await readEditorialAccess(db);
  const ids = { ...legacy.ids, enArticle, enOriginal, ptEdition, enLive, ptEditionLive, nextPt, nextPtLive,
    nextEnDraft, sourceOnlyLive, privateCounterpart, missing, missingArticle, leasedJob: leasedJob.id, leasedReservation,
    queuedTranslation: queuedTranslation.id, queuedAdaptation: queuedAdaptation.id, send: send.id, settled,
    cvRequest: cvFinal.activeRequestId, profileRequest: profilePending.activeRequestId };
  checkEditorialCheckpointCoverage({ ids, stored, publicRows, reviewedDraft });
  return { ids, stored, publicRows, access };
}

// Verify the setup against literals and known identities before comparing any successor DB.
function checkEditorialCheckpointCoverage({ ids, stored, publicRows, reviewedDraft }) {
  const find = (table, id) => stored[table].find((row) => row.id === id);
  assert.deepEqual([...new Set(stored.articles.map((article) => article.source_locale))].sort(),
    ['en', 'pt'], '0017 fixture must cover both original languages');
  assert.ok(!stored.article_heads.some((head) => head.article_id === ids.missingArticle && head.locale === 'en'));
  assert.deepEqual(publicRows.articles.map(({ id, slug, hash }) => [id, slug, hash]), [
    [ids.enLive, 'english-original', '1'.repeat(64)],
    [ids.enPublication, 'hand-edited', correctedHash],
    [ids.ptEditionLive, 'edicao-portuguesa', '2'.repeat(64)],
    [ids.nextPtLive, 'original', '2'.repeat(64)],
    [ids.sourceOnlyLive, 'somente-original', '2'.repeat(64)],
  ]);
  assert.equal(find('publications', ids.ptEditionLive).source_revision_id, ids.enOriginal, 'current edition');
  assert.equal(find('publications', ids.enPublication).source_revision_id, ids.pt, 'stale manual edition stays live');
  assert.equal(find('article_revisions', ids.nextEnDraft).source_revision_id, ids.nextPt);
  assert.ok(find('publications', ids.withdrawnPublication).withdrawn_at);
  assert.ok(!stored.publications.some((row) => row.revision_id === ids.privateCounterpart));
  const paths = ['/pt/artigos/', '/en/articles/'];
  assert.deepEqual(publicRows.archive.map(({ items }, index) => items.map(({ slug }) => paths[index] + slug).sort()), [
    ['/pt/artigos/edicao-portuguesa', '/pt/artigos/original', '/pt/artigos/somente-original'],
    ['/en/articles/english-original', '/en/articles/hand-edited'],
  ]);
  for (const [id, status] of [[ids.leasedJob, 'running'], [ids.queuedTranslation, 'queued'],
    [ids.unrelated, 'queued'], [ids.queuedAdaptation, 'queued'], [ids.send, 'uncertain']]) {
    assert.equal(find('jobs', id).status, status);
  }
  assert.equal(find('ai_usage_reservations', ids.leasedReservation).state, 'reserved');
  assert.equal(find('ai_usage_reservations', ids.reservation).state, 'uncertain');
  assert.equal(find('ai_usage_reservations', ids.settled).actual_microusd, 320);
  assert.equal(stored.linkedin_publications[0].job_id, ids.send);
  assert.ok(stored.linkedin_publications[0].send_intended_at);
  assert.equal(stored.linkedin_publications[0].external_id, null);
  assert.equal(stored.manual_channel_publications[0].version_id, ids.channel);
  assert.equal(stored.resume_translation_history[0].content.summary, 'Unpublished manual correction');
  const [resumeDraft] = stored.resume_draft;
  assert.notDeepEqual(resumeDraft.content, stored.resume_release[0].content);
  assert.equal(resumeDraft.reviewed_revision, reviewedDraft ? resumeDraft.revision : null);
  assert.equal(ids.cvRequest === null, reviewedDraft);
  assert.equal(stored.settings_translation_history[0].content.bio, settings.bio_en);
  assert.deepEqual(stored.settings_drafts.map((row) => [row.section, row.source_locale]), [['identity','en'], ['profile','pt']]);
  assert.deepEqual(publicRows.settings, [settings]);
  for (const [id, subject] of [[ids.cvRequest, 'resume'], [ids.profileRequest, 'profile']]) {
    if (id === null) continue; // reviewed résumé variant has no pending résumé translation
    assert.equal(find('content_translation_requests', id).subject, subject);
    assert.equal(stored.jobs.find((job) => job.content_request_id === id).status, 'queued');
  }
}

// Successors may retire obsolete work, but must not rewrite the request's inputs
// or generated result, discard an uncertain charge, or touch unrelated work.
export async function assertEditorialCheckpointPreserved(db, fixture) {
  const stored = await readEditorialStored(db);
  const obsolete = new Set([fixture.ids.leasedJob, fixture.ids.queuedTranslation]);
  const pendingContent = new Set([fixture.ids.cvRequest, fixture.ids.profileRequest].filter(Boolean));
  const jobs = new Map(stored.jobs.map((job) => [job.id, job]));
  const requests = new Map(stored.content_translation_requests.map((request) => [request.id, request]));
  for (const [table, expected] of Object.entries(fixture.stored)) {
    const actual = stored[table];
    assert.equal(actual.length, expected.length, `${table}: 0017 row count changed`);
    for (const [i, before] of expected.entries()) {
      const after = legacyProjection(actual[i], before);
      const allowed = { ...before };
      if (table === 'jobs' && after.status === 'cancelled'
        && (obsolete.has(before.id) || pendingContent.has(before.content_request_id))) {
        assert.ok(['queued', 'running'].includes(before.status));
        assert.equal(after.lease_token, null);
        assert.equal(after.lease_until, null);
        assert.ok(after.updated_at >= before.updated_at);
        Object.assign(allowed, { status: 'cancelled', lease_token: null, lease_until: null,
          updated_at: after.updated_at, error_code: after.error_code });
      }
      if (table === 'ai_usage_reservations' && before.id === fixture.ids.leasedReservation
        && jobs.get(before.job_id)?.status === 'cancelled') {
        allowed.state = 'uncertain';
      }
      if (table === 'content_translation_requests' && pendingContent.has(before.id) && after.invalidated_at !== null) {
        assert.ok(after.invalidated_at >= before.created_at);
        assert.equal(stored.jobs.find((job) => job.content_request_id === before.id).status, 'cancelled');
        allowed.invalidated_at = after.invalidated_at;
      }
      if (['settings_drafts', 'resume_draft'].includes(table) && pendingContent.has(before.active_request_id)
        && requests.get(before.active_request_id)?.invalidated_at) {
        // Retaining the invalidated pointer for history or clearing it are both safe.
        if (after.active_request_id === null) allowed.active_request_id = null;
      }
      assert.deepEqual(after, allowed, `${table}: 0017 row ${before.id ?? i} changed`);
    }
  }
  assert.deepEqual(await readPublic(db), fixture.publicRows, '0017 anonymous public projection changed');

  const access = await readEditorialAccess(db);
  for (const { relname, relrowsecurity } of access) assert.ok(relrowsecurity, `RLS disabled on ${relname}`);
  const byRoleAndTable = new Map(access.map((entry) => [`${entry.role}:${entry.relname}`, entry]));
  for (const before of fixture.access) {
    const after = byRoleAndTable.get(`${before.role}:${before.relname}`);
    assert.deepEqual(after, before, `0017 table ACL changed: ${before.role} on ${before.relname}`);
  }
  // Verify actual RLS on populated records, not just the catalog flag or grant.
  try {
    for (const role of ['anon', 'authenticated']) {
      await db.exec(`reset role; set role ${role}; set "request.jwt.claim.sub" = '00000000-0000-4000-8000-000000000002'`);
      for (const table of Object.keys(fixture.stored).filter((name) => !['publications', 'site_settings', 'resume_release'].includes(name))) {
        const query = db.query(`select count(*)::int as count from public.${table}`);
        if (byRoleAndTable.get(`${role}:${table}`).readable) {
          assert.deepEqual((await query).rows, [{ count: 0 }],
            `${role} can read private 0017 records from ${table}`);
        } else {
          await assert.rejects(query, { code: '42501' });
        }
      }
    }
  } finally {
    await db.exec('reset role; set "request.jwt.claim.sub" = \'\'');
  }
}
