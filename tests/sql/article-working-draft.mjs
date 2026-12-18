import assert from 'node:assert/strict';
export async function checkWorkingDraft(db) {
  const owner = '10000000-0000-4000-8000-000000000001';
  const other = '10000000-0000-4000-8000-000000000002';
  const id = '10000000-0000-4000-8000-000000000034';
  const request = (body, token = null, head = null, checkpoint = false) => db.query(
    'select public.save_working_article($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) as result',
    [id, 'pt', 'Rascunho privado', 'rascunho-privado', body, [], 'a'.repeat(64), head, token, checkpoint]);
  const read = async () => (await db.query('select body, token from public.article_working_drafts where article_id=$1',[id])).rows;
  await db.exec(`insert into public.owners (user_id) values ('${owner}'), ('${other}') on conflict do nothing;`);
  try {
    await db.exec(`set role authenticated; set "request.jwt.claim.sub" = '${owner}'`);
    const first = (await request('primeira pausa')).rows[0].result;
    assert.ok(first.token);
    assert.equal(first.revisionId, null);
    const second = (await request('segunda pausa', first.token)).rows[0].result;
    assert.notEqual(second.token, first.token);
    assert.equal((await read())[0].body, 'segunda pausa');
    assert.equal((await db.query('select id from public.article_revisions where article_id=$1',[id])).rows.length,0);
    await assert.rejects(request('aba antiga', first.token), /CONFLICT/);
    await db.exec(`set "request.jwt.claim.sub" = '${other}'`);
    assert.deepEqual(await read(), []);
    await assert.rejects(request('outro dono', second.token), /UNAUTHORIZED/);
    await db.exec('reset role; set role anon');
    await assert.rejects(read(), /permission denied/);
    await assert.rejects(request('anônimo'), /permission denied/);
    await db.exec(`reset role; set role authenticated; set "request.jwt.claim.sub" = '${owner}'`);
    const saved = (await request('versão exata', second.token, null, true)).rows[0].result;
    assert.equal(saved.token, null);
    assert.ok(saved.revisionId);
    assert.deepEqual(await read(), []);
    const same = (await request('versão exata', null, saved.revisionId, true)).rows[0].result;
    assert.equal(same.revisionId, saved.revisionId);
    assert.equal((await db.query('select body from public.article_revisions where article_id=$1',[id])).rows[0].body,'versão exata');
    await assert.rejects(request('head antigo', null, null), /CONFLICT/);
    const nextDraft = (await request('nova alteração', null, saved.revisionId)).rows[0].result;
    assert.equal(nextDraft.revisionId, null);
    // Older Studio clients and editorial apply may still create revisions; the newer head must fence an outdated writer.
    const newer = await db.query("select public.save_article_revision_v2($1,'pt','Rascunho privado','rascunho-privado','outro checkpoint','{}',$2,null,$3)",[id,'b'.repeat(64),saved.revisionId]);
    assert.equal(newer.rows.length,1);
    await assert.rejects(request('atrasado', nextDraft.token, saved.revisionId), /CONFLICT/);
    assert.equal((await read())[0].body,'nova alteração');
  } finally {
    await db.exec('reset role; reset "request.jwt.claim.sub"');
  }
  console.log('PASS: autosave is private and mutable; checkpoints are exact, deduplicated and fenced');
}
