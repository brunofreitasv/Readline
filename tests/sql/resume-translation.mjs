import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

export async function checkResumeTranslation(db, owner) {
  const auth = () => db.exec(`reset role; set role authenticated; set "request.jwt.claim.sub" = '${owner}'`);
  const service = () => db.exec('reset role; set role service_role');
  const value = async (sql, params = []) => (await db.query(sql, params)).rows[0]?.value;
  const change = (action, revision = 0, content = null, locale = null, id = null, replace = false) => value(
    'select public.change_resume_v2($1,$2,$3,$4,$5,$6) as value',
    [action, revision, content === null ? null : JSON.stringify(content), locale, id, replace]);
  const source = {
    summary: 'Systems',
    experience: [
      { role: 'Lead', organization: 'Fixture', start: '2024-01', highlights: ['Built tools'] },
      { role: 'Engineer', organization: 'Fixture', start: '2022-01', end: '2023-12', highlights: [] },
    ],
    education: [{ qualification: 'Degree', institution: 'University', end: '2021-12' }],
    skills: [{ label: 'Languages', skills: ['C#', 'C#', 'SQL'] }],
  };
  const target = { ...source, summary: 'Sistemas',
    experience: [{ ...source.experience[0], role: 'Líder', highlights: ['Criei ferramentas'] }, source.experience[1]] };
  await auth();
  await assert.rejects(db.query("select public.change_resume('discard',0,null)"), /permission denied/);
  const initial = await change('status');
  const english = await change('promote', initial.revision, null, 'en');
  const saved = await change('save_source', english.revision, source, 'en');
  assert.equal(saved.sourceLocale, 'en');
  assert.equal(saved.activeRequestId, null);
  assert.equal(saved.preparationStatus, 'missing');
  await assert.rejects(change('publish', saved.revision), /REVIEW_REQUIRED/);
  const queued = await change('prepare', saved.revision);
  assert.equal(queued.preparationStatus, 'queued');
  assert.ok(queued.activeRequestId);
  assert.equal((await change('prepare', saved.revision)).activeRequestId, queued.activeRequestId);
  const job = await value('select id as value from public.jobs where content_request_id=$1', [queued.activeRequestId]);
  await assert.rejects(db.query('select public.finish_content_translation_job($1,null,null)', [job]), /permission denied/);
  await service();
  const previous = await value('select to_jsonb(r) as value from public.resume_release r');
  const next = await value('select public.claim_job() as value');
  assert.equal(next.id, job);
  await auth();
  const running = await change('status');
  assert.equal(running.preparationStatus, 'running');
  assert.equal(running.activeRequestId, queued.activeRequestId);
  assert.equal(running.preparedCandidate, null);
  assert.equal('lease_token' in running, false);
  await service();
  await assert.rejects(db.query('select public.finish_content_translation_job($1,$2,$3)',
    [job, owner, JSON.stringify(target)]), /STALE_LEASE/);
  const finish = (payload) => db.query('select public.finish_content_translation_job($1,$2,$3)', [job, next.lease_token, JSON.stringify(payload)]);
  for (const invalid of [
    { ...target, invented: true },
    { ...target, experience: target.experience.slice(0, 1) },
    { ...target, experience: [...target.experience, target.experience[0]] },
    { ...target, experience: [{ ...target.experience[0], organization: 'Other' }, target.experience[1]] },
    { ...target, experience: [{ ...target.experience[0], start: '2024-02' }, target.experience[1]] },
    { ...target, experience: [{ ...target.experience[0], end: '2024-02' }, target.experience[1]] },
    { ...target, education: [{ ...target.education[0], institution: 'Other' }] },
    { ...target, skills: [{ ...target.skills[0], skills: ['Invented'] }] },
  ]) await assert.rejects(finish(invalid), /INVALID_CONTENT/);
  await finish(target);
  assert.deepEqual(await value('select to_jsonb(r) as value from public.resume_release r'), previous);
  await auth();
  const awaiting = await change('status');
  assert.equal(awaiting.revision, saved.revision);
  assert.deepEqual(awaiting.content, saved.content);
  assert.equal(awaiting.preparationStatus, 'running');
  assert.deepEqual(awaiting.preparedCandidate, target);
  await db.exec('begin read only');
  try {
    assert.deepEqual(await change('status'), awaiting, 'status works in a read-only transaction');
  } finally {
    await db.exec('rollback');
  }
  await assert.rejects(change('review', awaiting.revision), /REVIEW_REQUIRED/);
  const applied = await change('apply_candidate', saved.revision, null, null, queued.activeRequestId);
  assert.equal(applied.preparationStatus, 'ready');
  assert.deepEqual(applied.content, { en: source, pt: target });
  assert.equal((await change('apply_candidate', saved.revision, null, null, queued.activeRequestId)).revision, applied.revision);
  const corrected = await change('save_target', applied.revision, { ...target, summary: 'Correção' }, 'pt');
  assert.deepEqual(await change('prepare', corrected.revision), corrected);
  await change('review', corrected.revision);
  const published = await change('publish', corrected.revision);
  assert.deepEqual((await change('publish', corrected.revision)).release, published.release);
  await assert.rejects(change('prepare', corrected.revision, null, null, queued.activeRequestId), /STALE/);
  const edit = await change('save_source', corrected.revision, { ...source, summary: 'Changed' }, 'en');
  assert.equal(edit.preparationStatus, 'needs_confirmation');
  await assert.rejects(change('publish', edit.revision), /REVIEW_REQUIRED/);
  assert.equal((await change('prepare', edit.revision)).activeRequestId, null);
  await assert.rejects(change('apply_candidate', edit.revision, null, null, queued.activeRequestId), /STALE/);
  const replacing = await change('prepare', edit.revision, null, null, null, true);
  assert.equal(replacing.preparationStatus, 'queued');
  await service();
  const failing = await value('select public.claim_job() as value');
  assert.equal(failing.content_request_id, replacing.activeRequestId);
  await db.query("select public.finish_job_step($1,$2,'failed','{}','BUDGET_EXCEEDED')", [failing.id, failing.lease_token]);
  await auth();
  const failed = await change('status');
  assert.equal(failed.preparationStatus, 'failed');
  assert.equal(failed.preparationError, 'BUDGET_EXCEEDED');
  assert.deepEqual(failed.content, edit.content);
  assert.deepEqual(failed.release, published.release);
  assert.equal((await change('prepare', edit.revision)).preparationStatus, 'failed', 'repeat without a retry ID cannot enqueue');
  assert.equal((await change('prepare', edit.revision, null, null, replacing.activeRequestId)).preparationStatus, 'queued');
  const promoted = await change('promote', edit.revision, null, 'pt');
  await assert.rejects(change('apply_candidate', edit.revision, null, null, replacing.activeRequestId), /STALE/);
  assert.equal(promoted.sourceLocale, 'pt');
  assert.equal(promoted.preparationStatus, 'needs_confirmation');
  const reverse = await change('prepare', promoted.revision, null, null, null, true);
  await service();
  const reversedJob = await value('select public.claim_job() as value');
  assert.equal(reversedJob.content_request_id, reverse.activeRequestId);
  await auth();
  const changedPt = await change('save_source', promoted.revision, { ...target, summary: 'Novo original' }, 'pt');
  await assert.rejects(change('apply_candidate', changedPt.revision, null, null, reverse.activeRequestId), /STALE/);
  await service();
  await assert.rejects(db.query('select public.finish_content_translation_job($1,$2,$3)',
    [reversedJob.id,reversedJob.lease_token,JSON.stringify(source)]), /STALE_LEASE/);
  await auth();
  const manual = await change('save_target', changedPt.revision, source, 'en');
  assert.equal(manual.preparationStatus, 'ready');
  assert.deepEqual(manual.release, published.release);
  const latestPt = await change('save_source', manual.revision, { ...target, summary: 'Outro original' }, 'pt');
  const reverseReady = await change('prepare', latestPt.revision, null, null, null, true);
  await service();
  const readyJob = await value('select public.claim_job() as value');
  assert.equal(readyJob.content_request_id, reverseReady.activeRequestId);
  await db.query('select public.finish_content_translation_job($1,$2,$3)', [
    readyJob.id, readyJob.lease_token, JSON.stringify(source),
  ]);
  await auth();
  const reverseApplied = await change('apply_candidate', latestPt.revision, null, null, reverseReady.activeRequestId);
  assert.equal(reverseApplied.sourceLocale, 'pt');
  assert.equal(reverseApplied.preparationStatus, 'ready');
  assert.deepEqual(reverseApplied.content.en, source);
  assert.deepEqual(reverseApplied.release, published.release);
  await change('review', reverseApplied.revision);
  const finalLive = await change('publish', reverseApplied.revision);
  const unpublished = { ...source, summary: 'Unpublished correction, newer than live' };
  const modified = await change('save_target', reverseApplied.revision, unpublished, 'en');
  const revised = await change('save_source', modified.revision, { ...target, summary: 'Novo texto' }, 'pt');
  const install = async (revision, result) => {
    const requested = await change('prepare', revision, null, null, null, true);
    await service();
    const leased = await value('select public.claim_job() as value');
    assert.equal(leased.content_request_id, requested.activeRequestId);
    await db.query('select public.finish_content_translation_job($1,$2,$3)',
      [leased.id, leased.lease_token, JSON.stringify(result)]);
    await auth();
    const preview = await change('status');
    assert.equal(preview.revision, revision);
    assert.deepEqual(preview.preparedCandidate, result);
    return change('apply_candidate', revision, null, null, requested.activeRequestId);
  };
  const regenerated = await install(revised.revision, { ...source, summary: 'Regenerated text' });
  assert.equal(regenerated.history[0].locale, 'en');
  assert.deepEqual(regenerated.history[0].content, unpublished);
  assert.deepEqual(regenerated.release, finalLive.release);
  assert.equal(regenerated.reviewed, false);
  await assert.rejects(change('save_target', modified.revision, unpublished, 'en'), /STALE/);

  // A compatible archived value can be explicitly saved as a manual draft, never approved.
  const recovered = await change('save_target', regenerated.revision, regenerated.history[0].content, 'en');
  assert.deepEqual(recovered.content.en, unpublished);
  assert.equal(recovered.reviewed, false);
  await assert.rejects(change('publish', recovered.revision), /REVIEW_REQUIRED/);

  const newOrg = 'Different company';
  const withNewOrg = (content) => ({
    ...content, experience: [{ ...content.experience[0], organization: newOrg }, content.experience[1]],
  });
  const structureChanged = await change('save_source', recovered.revision, withNewOrg(target), 'pt');
  const second = await install(structureChanged.revision, withNewOrg(source));
  const savedOld = second.history.filter((entry) => entry.content.summary === unpublished.summary);
  assert.equal(savedOld.length, 2, 'repeated regeneration must not replace history rows');
  assert.notEqual(savedOld[0].id, savedOld[1].id);
  await assert.rejects(change('save_target', second.revision, savedOld[0].content, 'en'), /INVALID_RESUME/);
  await assert.rejects(db.query('select * from public.resume_translation_history'), /permission denied/);
  await db.exec(`reset role; set role authenticated; set "request.jwt.claim.sub" = '00000000-0000-4000-8000-000000000002'`);
  await assert.rejects(change('status'), /UNAUTHORIZED/);
  await assert.rejects(db.query('select * from public.resume_translation_history'), /permission denied/);

}

export async function checkLegacyResumeTranslation(db, fixture, reviewedDraft) {
  await db.exec(`reset role; set role authenticated; set "request.jwt.claim.sub" = '${fixture.owner}'`);
  const current = (await db.query("select public.change_resume_v2('status',0) as value")).rows[0].value;
  const before = fixture.stored.resume_draft[0];
  assert.equal(current.sourceLocale, 'pt');
  assert.equal(current.sourceVersion, before.portuguese_revision);
  assert.equal(current.translationSourceVersion, reviewedDraft ? before.portuguese_revision : null);
  assert.equal(current.reviewed, reviewedDraft);
  assert.deepEqual(current.content, before.content);
  const prepared = (await db.query("select public.change_resume_v2('prepare',$1) as value", [before.revision])).rows[0].value;
  assert.equal(prepared.preparationStatus, reviewedDraft ? 'ready' : 'needs_confirmation');
  assert.equal(prepared.activeRequestId, null);
  assert.deepEqual(prepared.content, current.content);
  assert.deepEqual(prepared.release, current.release);
  await db.exec('reset role');
}

export async function checkCanonicalResume(db, { owner, other }) {
  const setRole = (role, id = '') => db.exec(`reset role; set role ${role}; set "request.jwt.claim.sub" = '${id}'`);
  const change = async (action, revision = null, content = null, locale = null, publishedAt = null) => (await db.query(
    'select public.change_resume_v3($1,$2,$3,$4,$5) as state', [action, revision, content, locale, publishedAt],
  )).rows[0].state;
  const snapshot = async () => (await db.query('select content,source_locale,canonical_only,source_revision,withdrawn_at from public.resume_release')).rows;
  const cv = (summary) => ({ summary, experience: [], education: [], skills: [] });

  await setRole('authenticated', other);
  await assert.rejects(change('status'), /UNAUTHORIZED/);
  await assert.rejects(change('publish', 0), /UNAUTHORIZED/);
  await setRole('anon');
  await assert.rejects(change('status'), /permission denied/);
  await assert.rejects(db.query('select content from public.resume_draft'), /permission denied/);
  await setRole('service_role');
  await assert.rejects(change('status'), /permission denied/);
  await setRole('authenticated', owner);
  await db.exec('begin read only');
  const initial = await change('status');
  await db.exec('rollback');
  assert.equal(initial.sourceLocale, 'en');
  assert.equal(initial.revision, 0);
  assert.equal(initial.release, null);
  await assert.rejects(change('publish', initial.revision), /INVALID_RESUME/);
  await assert.rejects(change('prepare', initial.revision), /INVALID_ACTION/);
  await assert.rejects(db.query("select public.change_resume_v2('prepare',0)"), /permission denied/);
  await assert.rejects(change('save', initial.revision, cv('Wrong language'), 'pt'), /INVALID_RESUME/);
  await assert.rejects(change('save', initial.revision, { ...cv('Invalid'), surprise: true }, 'en'), /INVALID_RESUME/);
  await assert.rejects(change('save', initial.revision, { ...cv('Invalid'), experience: [
    { role: 'Lead', organization: 'Fixture', start: '2024-01', end: '2023-12', highlights: [] },
  ] }, 'en'), /INVALID_RESUME/);
  const saved = await change('save', initial.revision, cv('Systems engineer'), 'en');
  await assert.rejects(change('publish', initial.revision), /STALE/);
  await assert.rejects(change('publish', saved.revision, cv('Not the saved revision')), /INVALID_RESUME/);
  await assert.rejects(change('save', initial.revision, cv('Stale content'), 'en'), /STALE/);
  await setRole('anon');
  assert.deepEqual(await snapshot(), [], 'saved draft must remain private');
  await setRole('authenticated', owner);
  const live = await change('publish', saved.revision);
  assert.deepEqual((await change('publish', saved.revision)).release, live.release);
  assert.equal(live.release.canonicalOnly, true);
  const pt = await change('choose_language', saved.revision, null, 'pt');
  assert.equal(pt.sourceLocale, 'pt');
  assert.deepEqual(pt.content, cv(''), 'blank alternate is a manual draft, not a translation');
  assert.deepEqual(pt.alternate, { locale: 'en', content: cv('Systems engineer') });
  await assert.rejects(change('publish', saved.revision), /STALE/);
  await assert.rejects(change('publish', pt.revision), /INVALID_RESUME/);
  const ptSaved = await change('save', pt.revision, cv('Currículo em português'), 'pt');
  await setRole('anon');
  const stillLive = (await snapshot())[0];
  assert.equal(stillLive.source_locale, 'en');
  assert.equal(stillLive.canonical_only, true);
  assert.deepEqual(stillLive.content, { en: cv('Systems engineer') });
  await setRole('authenticated', owner);
  const ptLive = await change('publish', ptSaved.revision);
  assert.equal(ptLive.release.sourceLocale, 'pt');
  await assert.rejects(change('withdraw', live.release.revision, null, null, live.release.publishedAt), /STALE/);
  const enAgain = await change('choose_language', ptSaved.revision, null, 'en');
  assert.deepEqual(enAgain.content, cv('Systems engineer'), 'use the meaningful existing alternate');
  assert.ok(enAgain.history.some((entry) => entry.content.summary === 'Currículo em português'));
  const discarded = await change('discard', enAgain.revision);
  assert.deepEqual(discarded.content, cv(''));
  assert.deepEqual(discarded.alternate.content, cv('Currículo em português'));
  assert.deepEqual(discarded.release, ptLive.release);
  assert.ok(discarded.history.some((entry) => entry.content.summary === 'Systems engineer'));
  assert.equal((await change('discard', discarded.revision)).revision, discarded.revision);
  const withdrawn = await change('withdraw', ptLive.release.revision, null, null, ptLive.release.publishedAt);
  assert.deepEqual((await change('withdraw', ptLive.release.revision, null, null, ptLive.release.publishedAt)).release, withdrawn.release);
  await setRole('anon');
  assert.deepEqual(await snapshot(), []);
  await setRole('authenticated', owner);
  const again = await change('save', discarded.revision, cv('Systems engineer, revised'), 'en');
  const republished = await change('publish', again.revision);
  await change('withdraw', republished.release.revision, null, null, republished.release.publishedAt);
  await assert.rejects(change('publish', again.revision), /WITHDRAWN/);
  const newRevision = await change('save', again.revision, again.content, 'en');
  assert.equal(newRevision.revision, again.revision + 1);
  await change('publish', newRevision.revision);
  await setRole('service_role');
  assert.equal((await db.query("select count(*)::int as count from public.content_translation_requests where subject='resume'")).rows[0].count, 0);
  await db.exec('reset role');
}

export async function checkCanonicalResumeUpgrade(db, owner) {
  const role = (role, id = '') => db.exec(`reset role; set role ${role}; set "request.jwt.claim.sub" = '${id}'`);
  await role('authenticated', owner);
  const state = (await db.query("select public.change_resume_v3('status',null) as state")).rows[0].state;
  assert.equal(state.sourceLocale, 'pt', 'keep meaningful PT instead of choosing the English default');
  assert.equal(state.content.summary, 'Fonte privada do currículo');
  assert.equal(state.alternate.content.summary, 'Updated unpublished English résumé');
  assert.equal(state.release.canonicalOnly, false);
  const frozen = (await db.query('select content from public.resume_release')).rows[0].content;
  assert.notDeepEqual(frozen.pt, state.content);
  assert.notDeepEqual(frozen.en, state.alternate.content);
  assert.deepEqual(state.release.content, frozen, 'the owner can read the exact frozen legacy pair');
  // The historical pair may exist at the same revision as the latest draft.
  // Set it up without changing either payload, then exercise a delayed action.
  await db.exec('reset role');
  await db.query("update public.resume_release set source_revision=$1,published_at='2100-01-01T00:00:00Z'", [state.revision]);
  await role('authenticated', owner);
  const oldRelease = (await db.query("select public.change_resume_v3('status')->'release' as release")).rows[0].release;
  assert.ok(state.history.some((entry) => entry.content.summary === 'Unpublished manual correction'));
  await assert.rejects(db.query("select public.change_resume_v2('status',0)"), /permission denied/);
  await db.query("select public.change_resume_v3('publish',$1)", [state.revision]);
  const release = (await db.query('select content, canonical_only from public.resume_release')).rows[0];
  assert.deepEqual(release, { content: { pt: state.content }, canonical_only: true });
  const after = (await db.query("select public.change_resume_v3('status',null) as state")).rows[0].state;
  assert.deepEqual(after.alternate, state.alternate);
  assert.equal(after.release.revision, oldRelease.revision);
  const { rows: [{ later }] } = await db.query('select $1::timestamptz > $2::timestamptz as later',
    [after.release.publishedAt, oldRelease.publishedAt]);
  assert.ok(later, 'the new release has a strictly newer identity even when the clock is behind the old release');
  assert.deepEqual(after.release.content, { pt: state.content });
  await assert.rejects(db.query("select public.change_resume_v3('withdraw',$1)", [oldRelease.revision]), /INVALID_RESUME/);
  const withdraw = (timestamp) => db.query("select public.change_resume_v3('withdraw',$1,null,null,$2) as state",
    [oldRelease.revision, timestamp]);
  await assert.rejects(withdraw(oldRelease.publishedAt), /STALE/);
  const replay = (await db.query("select public.change_resume_v3('publish',$1)->'release' as release", [state.revision])).rows[0].release;
  assert.deepEqual(replay, after.release, 'replaying an active canonical publish preserves the exact identity');
  const newlyWithdrawn = (await withdraw(after.release.publishedAt)).rows[0].state.release;
  assert.ok(newlyWithdrawn.withdrawnAt);
  assert.deepEqual(newlyWithdrawn.content, after.release.content);
  assert.deepEqual((await withdraw(after.release.publishedAt)).rows[0].state.release, newlyWithdrawn);
  await role('anon');
  assert.deepEqual((await db.query('select content from public.resume_release')).rows, []);
  await assert.rejects(db.query("select public.change_resume_v3('status')"), /permission denied/);
  await role('authenticated', '00000000-0000-4000-8000-000000000002');
  assert.deepEqual((await db.query('select content from public.resume_release')).rows, []);
  await assert.rejects(db.query("select public.change_resume_v3('status')"), /UNAUTHORIZED/);
  // A snapshot withdrawn before this migration remains private and readable.
  await db.exec('reset role');
  await db.query('update public.resume_release set content=$1,canonical_only=false', [frozen]);
  await role('authenticated', owner);
  const priorWithdrawal = (await db.query("select public.change_resume_v3('status')->'release' as release")).rows[0].release;
  assert.ok(priorWithdrawal.withdrawnAt);
  assert.deepEqual(priorWithdrawal.content, frozen);
  assert.ok(after.history.some((entry) => entry.locale === 'en' && entry.content.summary !== state.alternate.content.summary));
  await db.exec('reset role');
}

export async function checkResumeLeaseRetirement(db, owner, migrate) {
  const value = async (sql, params = []) => (await db.query(sql, params)).rows[0]?.value;
  await db.exec('begin');
  try {
    await db.query('insert into public.owners(user_id) values($1)', [owner]);
    await db.exec(`set local role authenticated; set "request.jwt.claim.sub" = '${owner}'`);
    const content = { summary: 'Fonte em português sem texto em inglês', experience: [], education: [], skills: [] };
    const saved = await value("select public.change_resume_v2('save_source',0,$1,'pt') as value", [content]);
    const queued = await value("select public.change_resume_v2('prepare',$1) as value", [saved.revision]);
    await db.exec('set local role service_role');
    const job = await value('select public.claim_job() as value');
    assert.equal(job.content_request_id, queued.activeRequestId);
    const reservation = await value('select public.reserve_ai_usage($1,$2,300,1000) as value', [job.id, `${job.lease_token}:resume`]);
    await db.exec('reset role');
    // The migration now owns its transaction. Commit the legacy fixture
    // before upgrading; the caller supplies a dedicated disposable database.
    await db.exec('commit');
    await migrate();
    await db.exec('begin');
    await db.exec('set local role service_role');
    const retired = await value("select jsonb_build_array(status,lease_token,lease_until) as value from public.jobs where id=$1", [job.id]);
    assert.deepEqual(retired, ['cancelled', null, null]);
    const metered = await value("select jsonb_build_array(state,actual_microusd,estimated_microusd) as value from public.ai_usage_reservations where id=$1", [reservation]);
    assert.deepEqual(metered, ['uncertain', null, 300]);
    await db.exec('savepoint stale_worker');
    await assert.rejects(db.query('select public.finish_content_translation_job($1,$2,$3)', [job.id, job.lease_token, content]), /STALE_LEASE/);
    await db.exec('rollback to savepoint stale_worker');
    await db.exec('savepoint retired_request');
    await assert.rejects(db.query("select public.create_content_translation_request($1,'resume','pt',1,1,$2)", [owner, content]), /RESUME_TRANSLATION_RETIRED/);
    await db.exec('rollback to savepoint retired_request');
    assert.ok(await value("select public.create_content_translation_request($1,'identity','pt',1,1,$2) as value", [owner, { slogan: 'Fixture' }]));
    await db.exec(`set local role authenticated; set "request.jwt.claim.sub" = '${owner}'`);
    const state = await value("select public.change_resume_v3('status') as value");
    assert.equal(state.sourceLocale, 'pt');
    assert.deepEqual(state.content, content);
    assert.equal(state.alternate, null);
  } finally {
    await db.exec('rollback');
  }
}


export async function checkCanonicalResumeRestore(db, owner) {
  await db.exec('begin');
  try {
    await db.query('insert into public.owners(user_id) values($1)', [owner]);
    await db.query("select set_config('readline.restore_owner',$1,true),set_config('readline.restore_format','published-editions',true)", [owner]);
    await db.exec(readFileSync('scripts/restore-guard.sql', 'utf8'));
    const result = { summary: 'Previously prepared; never published', experience: [], education: [], skills: [] };
    const { rows: [request] } = await db.query(`insert into public.content_translation_requests
      (owner_id,subject,source_locale,source_version,expected_draft_revision,source,result)
      values ($1,'resume','pt',1,1,public.empty_resume()->'pt',$2) returning id`, [owner, result]);
    await db.query('insert into public.resume_draft(source_locale,active_request_id) values ($1,$2)', ['pt', request.id]);
    await db.exec(readFileSync('scripts/restore-cleanup.sql', 'utf8'));
    const { rows: [kept] } = await db.query('select result,invalidated_at from public.content_translation_requests where id=$1', [request.id]);
    assert.deepEqual(kept.result, result);
    assert.ok(kept.invalidated_at);
    assert.deepEqual((await db.query('select active_request_id from public.resume_draft')).rows, [{ active_request_id: null }]);
    assert.deepEqual((await db.query('select count(*)::int as count from public.jobs')).rows, [{ count: 0 }]);
  } finally {
    await db.exec('rollback');
  }
}
