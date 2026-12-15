import assert from 'node:assert/strict';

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
