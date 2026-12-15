import assert from 'node:assert/strict';

const value = async (db, query, params = []) => (await db.query(query, params)).rows[0]?.value;
const change = (db, section, action = 'status', revision = 0, content = null, locale = null, id = null, replace = false) =>
  value(db, 'select public.change_settings_draft($1,$2,$3,$4,$5,$6,$7) as value',
    [section, action, revision, content === null ? null : JSON.stringify(content), locale, id, replace]);

export async function checkLegacySettingsTranslation(db, { owner }) {
  await db.exec(`reset role; set role authenticated; set "request.jwt.claim.sub" = '${owner}'; begin read only`);
  try {
    const publicRow = await value(db, 'select to_jsonb(s) as value from public.site_settings s');
    const profile = await change(db, 'profile');
    const identity = await change(db, 'identity');
    assert.deepEqual(profile.localized.en, { title: publicRow.title_en, bio: publicRow.bio_en });
    assert.equal(identity.localized.pt.slogan, publicRow.slogan_pt);
    assert.equal(identity.shared.site_title, publicRow.site_title);
    assert.equal(identity.preparationStatus, 'ready');
    assert.equal(profile.activeRequestId, null);
  } finally { await db.exec('rollback; reset role'); }
}

export async function checkSettingsTranslation(db, { owner, other }) {
  const role = (name, id = '') => db.exec(`reset role; set role ${name}; set "request.jwt.claim.sub" = '${id}'`);
  const auth = () => role('authenticated', owner);
  const run = (...args) => change(db, ...args);
  const live = () => value(db, 'select to_jsonb(s) as value from public.site_settings s');
  const claim = () => value(db, 'select public.claim_job() as value');
  const finish = (job, target) => db.query('select public.finish_content_translation_job($1,$2,$3)',
    [job.id, job.lease_token, JSON.stringify(target)]);
  await auth();
  assert.equal(await live(), undefined);
  const profile = await run('profile');
  const identity = await run('identity');
  assert.deepEqual(profile.localized.pt, { title: 'Caderno técnico', bio: '' });
  assert.equal(identity.localized.en.slogan, 'Engineering at the frontier.');
  assert.equal(await live(), undefined);
  assert.deepEqual((await db.query('select * from public.settings_drafts')).rows, []);
  assert.equal((await run('profile', 'prepare', profile.revision)).activeRequestId, null);
  const links = { github_url: 'https://github.com/fixture', linkedin_url: 'https://www.linkedin.com/in/fixture/' };
  const shared = await run('profile', 'save_shared', profile.revision, links);
  assert.equal(shared.activeRequestId, null);
  assert.equal((await live()).github_url, links.github_url);
  assert.equal((await live()).site_title, identity.shared.site_title);
  await assert.rejects(run('profile', 'save_shared', shared.revision, { ...links, title: 'No' }), /INVALID_SETTINGS/);
  await assert.rejects(run('profile', 'save_shared', shared.revision,
    { ...links, github_url: `https://github.com/${'x'.repeat(200)}` }), /INVALID_SETTINGS/);
  await assert.rejects(run('identity', 'save_source', identity.revision,
    { localized: { slogan: 'Two\nlines' } }, 'pt'), /INVALID_SETTINGS/);
  const english = await run('profile', 'promote', shared.revision, null, 'en');
  const original = { title: 'Synthetic English profile', bio: 'Creates tools' };
  const target = { title: 'Perfil em português', bio: 'Cria ferramentas' };
  const privateLinks = { ...links, github_url: 'https://github.com/other-fixture' };
  const saved = await run('profile', 'save_source', english.revision, { localized: original, shared: privateLinks }, 'en');
  const before = await live();
  await assert.rejects(run('profile', 'save_shared', saved.revision, privateLinks), /REVIEW_REQUIRED/);
  await assert.rejects(run('profile', 'save_source', english.revision, { localized: original }, 'en'), /STALE/);
  await assert.rejects(run('profile', 'publish', saved.revision), /REVIEW_REQUIRED/);
  const siteShared = { site_title: 'Test journal', browser_title: 'Test browser' };
  const draftIdentity = await run('identity', 'save_source', identity.revision,
    { localized: { slogan: 'Testando' }, shared: siteShared }, 'pt');
  const noReplace = await run('profile', 'prepare', saved.revision);
  assert.equal(noReplace.preparationStatus, 'needs_confirmation');
  assert.equal(noReplace.activeRequestId, null);
  const queued = await run('profile', 'prepare', saved.revision, null, null, null, true);
  const queuedShared = { ...privateLinks, linkedin_url: 'https://www.linkedin.com/in/queued-fixture/' };
  const updatedQueued = await run('profile', 'save_source', saved.revision, { localized: original, shared: queuedShared }, 'en');
  assert.equal(updatedQueued.revision, saved.revision + 1);
  assert.equal(updatedQueued.sourceVersion, saved.sourceVersion);
  assert.equal(updatedQueued.activeRequestId, queued.activeRequestId, 'shared-only edits preserve the queued request');
  assert.equal(updatedQueued.preparationStatus, 'queued');
  const repeating = await run('profile', 'prepare', updatedQueued.revision);
  assert.equal(repeating.activeRequestId, queued.activeRequestId);
  assert.equal(await value(db, 'select count(*)::int as value from public.jobs where content_request_id=$1', [queued.activeRequestId]), 1);
  assert.equal(await value(db, 'select count(*)::int as value from public.ai_usage_reservations u join public.jobs j on j.id=u.job_id where j.content_request_id=$1', [queued.activeRequestId]), 0);
  await role('service_role');
  const leased = await claim();
  assert.equal(leased.content_request_id, queued.activeRequestId);
  assert.deepEqual(await value(db, 'select source as value from public.content_translation_requests where id=$1', [queued.activeRequestId]), original);
  await db.query("select public.finish_job_step($1,$2,'failed','{}','BUDGET_EXCEEDED')", [leased.id, leased.lease_token]);
  await auth();
  const failed = await run('profile');
  assert.equal(failed.preparationStatus, 'failed');
  assert.equal(failed.preparationError, 'BUDGET_EXCEEDED');
  assert.equal((await run('profile', 'prepare', updatedQueued.revision)).preparationStatus, 'failed');
  assert.equal((await run('profile', 'prepare', updatedQueued.revision, null, null, queued.activeRequestId)).preparationStatus, 'queued');
  await role('service_role');
  const reLeased = await claim();
  const metered = await value(db, 'select public.reserve_ai_usage($1,$2,500,100000) as value',
    [reLeased.id, `${reLeased.lease_token}:content_translation`]);
  await auth();
  const running = await run('profile');
  assert.equal(running.preparationStatus, 'running');
  assert.equal(running.activeRequestId, queued.activeRequestId);
  assert.equal(running.preparedCandidate, null);
  assert.equal('lease_token' in running, false);
  await role('service_role');
  await assert.rejects(finish(reLeased, { ...target, github_url: links.github_url }), /INVALID_CONTENT/);
  await db.query('select public.settle_metered_ai_usage($1,321,123,45,0)', [metered]);
  await finish(reLeased, target);
  await auth();
  const preview = await run('profile');
  assert.equal(preview.revision, updatedQueued.revision);
  assert.deepEqual(preview.localized, saved.localized);
  assert.deepEqual(preview.preparedCandidate, target);
  assert.deepEqual(await live(), before);
  assert.equal(preview.preparationStatus, 'ready');
  await db.exec('begin read only');
  try { assert.deepEqual(await run('profile'), preview); } finally { await db.exec('rollback'); }
  const finalLinks = { ...queuedShared, github_url: 'https://github.com/ready-fixture' };
  const updatedReady = await run('profile', 'save_source', preview.revision, { localized: original, shared: finalLinks }, 'en');
  assert.equal(updatedReady.activeRequestId, queued.activeRequestId);
  assert.equal(updatedReady.preparationStatus, 'ready');
  assert.deepEqual(updatedReady.preparedCandidate, target);
  assert.equal((await run('profile', 'prepare', updatedReady.revision)).activeRequestId, queued.activeRequestId);
  assert.equal(await value(db, 'select count(*)::int as value from public.jobs where content_request_id=$1', [queued.activeRequestId]), 2);
  assert.deepEqual(await value(db, `select jsonb_build_object('reservations',count(*),'value',sum(u.actual_microusd)) as value
    from public.ai_usage_reservations u join public.jobs j on j.id=u.job_id where j.content_request_id=$1`, [queued.activeRequestId]),
  { reservations: 1, value: 321 });
  await assert.rejects(run('profile', 'review', updatedReady.revision), /REVIEW_REQUIRED/);
  await assert.rejects(run('identity', 'apply_candidate', draftIdentity.revision, null, null, queued.activeRequestId), /STALE/);
  await assert.rejects(run('profile', 'apply_candidate', preview.revision, null, null, queued.activeRequestId), /STALE/);
  const installed = await run('profile', 'apply_candidate', updatedReady.revision, null, null, queued.activeRequestId);
  assert.equal(installed.history[0].content.title, 'Caderno técnico');
  assert.equal((await run('profile', 'apply_candidate', updatedReady.revision, null, null, queued.activeRequestId)).revision, installed.revision);
  assert.equal((await run('profile', 'review', installed.revision)).reviewed, true);
  const publishedLinks = { ...finalLinks, linkedin_url: 'https://www.linkedin.com/in/review-fixture/' };
  const applied = await run('profile', 'save_source', installed.revision, { localized: original, shared: publishedLinks }, 'en');
  assert.equal(applied.reviewed, false);
  await assert.rejects(run('profile', 'publish', installed.revision), /STALE/);
  await assert.rejects(run('profile', 'review', installed.revision), /STALE/);
  await assert.rejects(run('profile', 'apply_candidate', updatedReady.revision, null, null, queued.activeRequestId), /STALE/);
  await assert.rejects(run('profile', 'publish', applied.revision), /REVIEW_REQUIRED/);
  assert.deepEqual(await live(), before);
  await run('profile', 'review', applied.revision);
  await run('profile', 'publish', applied.revision);
  assert.deepEqual(await live(), { ...before, title_en: original.title, bio_en: original.bio,
    title_pt: target.title, bio_pt: target.bio, ...publishedLinks });
  const profileLive = await live();
  const identityJob = await run('identity', 'prepare', draftIdentity.revision, null, null, null, true);
  await role('service_role');
  const identityWorker = await claim();
  assert.equal(identityWorker.content_request_id, identityJob.activeRequestId);
  await finish(identityWorker, { slogan: 'Testing' });
  await auth();
  const pair = await run('identity', 'apply_candidate', draftIdentity.revision, null, null, identityJob.activeRequestId);
  await run('identity', 'review', pair.revision);
  await run('identity', 'publish', pair.revision);
  assert.deepEqual(await live(), { ...profileLive, ...siteShared, slogan_pt: 'Testando', slogan_en: 'Testing' });
  const manualTarget = { title: 'Tradução manual', bio: '' };
  const manual = await run('profile', 'save_target', applied.revision, manualTarget, 'pt');
  const revised = await run('profile', 'save_source', manual.revision,
    { localized: { ...original, title: 'Updated' }, shared: privateLinks }, 'en');
  const first = await run('profile', 'prepare', revised.revision, null, null, null, true);
  await role('service_role');
  const staleJob = await claim();
  await auth();
  const corrected = await run('profile', 'save_target', revised.revision, target, 'pt');
  await role('service_role');
  await assert.rejects(finish(staleJob, target), /STALE_LEASE/);
  await auth();
  await assert.rejects(run('profile', 'apply_candidate', corrected.revision, null, null, first.activeRequestId), /STALE/);
  let regenerating = corrected;
  for (const [title, translated] of [['Another original','Outra tradução'], ['Last original','Última tradução']]) {
    const edited = await run('profile', 'save_source', regenerating.revision,
      { localized: { ...original, title }, shared: privateLinks }, 'en');
    const request = await run('profile', 'prepare', edited.revision, null, null, null, true);
    await role('service_role');
    await finish(await claim(), { ...target, title: translated });
    await auth();
    regenerating = await run('profile', 'apply_candidate', edited.revision, null, null, request.activeRequestId);
  }
  assert.ok(regenerating.history.some((item) => item.content.title === 'Tradução manual' && item.locale === 'pt'));
  assert.ok(regenerating.history.some((item) => item.content.title === 'Outra tradução' && item.locale === 'pt'));
  assert.equal(regenerating.reviewed, false);
  const recorded = regenerating.history.find((item) => item.content.title === 'Tradução manual');
  const finalLive = await live();
  await assert.rejects(run('profile', 'save_target', regenerating.revision, recorded.content, 'en'), /INVALID_SETTINGS/);
  const recovered = await run('profile', 'save_target', regenerating.revision, recorded.content, recorded.locale);
  assert.deepEqual(recovered.localized.pt, manualTarget);
  assert.equal(recovered.reviewed, false);
  await assert.rejects(run('profile', 'publish', recovered.revision), /REVIEW_REQUIRED/);
  assert.deepEqual(await live(), finalLive);
  await assert.rejects(db.query("update public.site_settings set site_title='Owner bypass'"), /permission denied/);
  await assert.rejects(db.query("insert into public.site_settings(singleton,site_title) values(true,'Legacy save') " +
    "on conflict(singleton) do update set site_title=excluded.site_title"), /permission denied/);
  await assert.rejects(db.query("update public.settings_drafts set revision=0"), /permission denied/);
  await role('authenticated', other);
  assert.deepEqual((await db.query('select * from public.settings_drafts')).rows, []);
  await assert.rejects(db.query('select * from public.settings_translation_history'), /permission denied/);
  await assert.rejects(run('profile'), /UNAUTHORIZED/);
  await role('anon');
  await assert.rejects(run('profile'), /permission denied/);
  assert.deepEqual(await live(), finalLive);
}

const readV3 = (db, name) => value(db, 'select public.read_settings_section_v3($1) as value', [name]);
const saveV3 = (db, section, revision, locale, localized, shared) =>
  value(db, 'select public.save_settings_section_v3($1,$2,$3,$4,$5) as value', [
    section, revision, locale, JSON.stringify(localized), JSON.stringify(shared),
  ]);
const setRole = (db, role, owner = '') =>
  db.exec(`reset role; set role ${role}; set "request.jwt.claim.sub" = '${owner}'`);
const getLive = (db) => value(db, 'select to_jsonb(s) as value from public.site_settings s');

export async function checkCanonicalSettingsUpgrade(db, { owner }, { ids }) {
  const before = await getLive(db);
  assert.equal(before.profile_source_locale, null);
  assert.equal(before.identity_source_locale, null);
  const job = await value(db, `select to_jsonb(t) as value from (
    select j.status, r.invalidated_at is not null as retired
    from public.content_translation_requests r join public.jobs j on j.content_request_id=r.id
    where r.id=$1) t`, [ids.profileRequest]);
  assert.deepEqual(job, { status: 'cancelled', retired: true });
  await setRole(db, 'authenticated', owner);
  const profile = await readV3(db, 'profile');
  assert.deepEqual(profile, {
    section: 'profile', revision: 0, sourceLocale: 'pt', isPublished: false,
    localized: (await value(db, "select localized as value from public.settings_drafts where section='profile'")),
    shared: (await value(db, "select shared as value from public.settings_drafts where section='profile'")),
  });
  const identity = await readV3(db, 'identity');
  assert.equal(identity.sourceLocale, 'en', 'keep the meaningful recorded original language');
  assert.equal(identity.isPublished, false);
  assert.deepEqual(await getLive(db), before, 'owner read cannot change public legacy data');
  await setRole(db, 'service_role');
  await assert.rejects(db.query(`select public.create_content_translation_request($1,'identity','pt',0,0,'{"slogan":"Texto"}')`, [owner]), /SETTINGS_TRANSLATION_RETIRED/);
  await db.exec('reset role');
}

export async function checkCanonicalSettings(db, { owner, other }) {
  await setRole(db, 'authenticated', owner);
  const start = await readV3(db, 'profile');
  const identity = await readV3(db, 'identity');
  const updated = { title: 'Perfil v3', bio: 'Biografia v3' };
  const github = { ...start.shared, github_url: 'https://github.com/canonical-fixture' };
  assert.equal(start.sourceLocale, 'pt');
  assert.equal(start.revision, 0);
  const before = await getLive(db);
  await assert.rejects(saveV3(db, 'profile', start.revision, 'pt', updated, { ...github, github_url: 'https://github.com.evil.test/foo' }), /INVALID_SETTINGS/);
  assert.deepEqual(await getLive(db), before);
  const originalRequest = { title: ` ${updated.title} `, bio: updated.bio };
  const sharedRequest = { ...github, github_url: ` ${github.github_url} ` };
  const released = await saveV3(db, 'profile', start.revision, 'pt', originalRequest, sharedRequest);
  assert.deepEqual(released, { ...start, revision: 1, isPublished: true, localized: { ...start.localized, pt: updated }, shared: github });
  const publicRow = await getLive(db);
  assert.equal(publicRow.profile_source_locale, 'pt');
  assert.deepEqual(publicRow.profile_canonical, updated);
  assert.equal(publicRow.title_en, start.localized.en.title);
  assert.equal(publicRow.title_pt, start.localized.pt.title, 'public legacy locale slots remain frozen');
  assert.deepEqual(await readV3(db, 'identity'), identity);
  const ownerArchive = () => value(db, "select public.read_settings_history_v3('profile') as value");
  const initialArchive = await ownerArchive();
  assert.deepEqual(await saveV3(db, 'profile', start.revision, 'pt', originalRequest, sharedRequest), released,
    'a lost response can be retried once the intended publication is already current');
  assert.deepEqual(await saveV3(db, 'profile', released.revision, 'pt', updated, github), released,
    'an unchanged current token remains a successful no-op');
  assert.deepEqual(await getLive(db), publicRow, 'replay does not rewrite public data or advance its token');
  assert.deepEqual(await ownerArchive(), initialArchive, 'replay does not write another archive record or timestamp');
  await assert.rejects(saveV3(db, 'profile', start.revision, 'pt', { ...updated, bio: 'Divergent' }, github), /STALE/);
  await assert.rejects(saveV3(db, 'profile', start.revision, 'pt', updated, { ...github, github_url: '' }), /STALE/);
  await assert.rejects(saveV3(db, 'profile', start.revision, 'en', updated, github), /STALE/);
  await assert.rejects(change(db, 'profile'), { code: '42501' });
  await saveV3(db, 'identity', identity.revision, 'en', { slogan: 'English source' }, identity.shared);
  const afterIdentity = await getLive(db);
  assert.deepEqual(afterIdentity, { ...publicRow, identity_source_locale: 'en', identity_canonical: { slogan: 'English source' }, identity_revision: 1 });
  const english = { title: 'English profile', bio: '' };
  await saveV3(db, 'profile', released.revision, 'en', english, github);
  await assert.rejects(saveV3(db, 'profile', start.revision, 'en', english, github), /STALE/,
    'identical values with an older token are not acknowledged as this publication');
  await assert.rejects(saveV3(db, 'profile', start.revision, 'pt', originalRequest, sharedRequest), /STALE/,
    'an intervening publication fences the original retry');
  assert.deepEqual((await readV3(db, 'profile')).localized.pt, updated, 'a previous canonical locale can be recovered without fabricating a translation');
  const recovery = await value(db, "select public.read_settings_history_v3('profile') as value");
  const archived = recovery.history.find((entry) => entry.snapshot?.sourceLocale === 'pt').snapshot;
  assert.deepEqual(archived, { sourceLocale: 'pt', content: updated, shared: github });
  const frozen = await getLive(db);
  await setRole(db, 'authenticated', other);
  await assert.rejects(saveV3(db, 'profile', 2, 'pt', updated, github), /UNAUTHORIZED/);
  await assert.rejects(readV3(db, 'profile'), /UNAUTHORIZED/);
  await assert.rejects(db.query("select public.read_settings_history_v3('profile')"), /UNAUTHORIZED/);
  await setRole(db, 'anon');
  await assert.rejects(readV3(db, 'profile'), { code: '42501' });
  await assert.rejects(db.query('select * from public.settings_translation_history'), { code: '42501' });
  assert.deepEqual(await getLive(db), frozen);
  await db.exec('reset role');
  assert.deepEqual((await db.query("select id from public.content_translation_requests where subject in ('profile','identity')")).rows, []);
}

export async function checkSettingsLeaseRetirement(db, owner, migrate) {
  await db.exec('begin');
  try {
    await db.query('insert into public.owners(user_id) values($1)', [owner]);
    await db.exec(`set local role authenticated; set "request.jwt.claim.sub" = '${owner}'`);
    const profile = await change(db, 'profile', 'save_source', 0, { localized: { title: 'Fila', bio: '' } }, 'pt');
    const queued = await change(db, 'profile', 'prepare', profile.revision, null, null, null, true);
    await db.exec('set local role service_role');
    const lease = await value(db, 'select public.claim_job() as value');
    assert.equal(lease.content_request_id, queued.activeRequestId);
    const settled = await value(db, 'select public.reserve_ai_usage($1,$2,100,1000) as value', [lease.id, `${lease.lease_token}:settled`]);
    await db.query('select public.settle_metered_ai_usage($1,80,10,5,0)', [settled]);
    const pending = await value(db, 'select public.reserve_ai_usage($1,$2,200,1000) as value', [lease.id, `${lease.lease_token}:pending`]);
    await db.exec('reset role');
    await migrate();
    await db.exec('set local role service_role');
    assert.deepEqual(await value(db, "select jsonb_build_array(status,lease_token,lease_until) as value from public.jobs where id=$1", [lease.id]), ['cancelled',null,null]);
    assert.deepEqual(await value(db, "select jsonb_build_array(state,actual_microusd,estimated_microusd) as value from public.ai_usage_reservations where id=$1", [pending]),
      ['uncertain',null,200]);
    assert.deepEqual(await value(db, "select jsonb_build_array(state,actual_microusd,estimated_microusd) as value from public.ai_usage_reservations where id=$1", [settled]),
      ['settled',80,100]);
    await db.exec('savepoint stale_settings_lease');
    await assert.rejects(db.query('select public.finish_content_translation_job($1,$2,$3)', [lease.id, lease.lease_token, { title: 'Popup', bio: '' }]), /STALE_LEASE/);
    await db.exec('rollback to savepoint stale_settings_lease');
  } finally {
    await db.exec('rollback');
  }
}
