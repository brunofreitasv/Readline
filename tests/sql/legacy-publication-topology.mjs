import assert from 'node:assert/strict';

const owner = '00000000-0000-4000-8000-000000000011';
const other = '00000000-0000-4000-8000-000000000012';
const ptHash = 'a'.repeat(64);
const enHash = 'b'.repeat(64);
const promotedHash = 'c'.repeat(64);
const role = (db, name, user = '') => db.exec(`reset role; set role ${name}; set "request.jwt.claim.sub" = '${user}'`);
const value = async (db, sql, args = []) => (await db.query(sql,args)).rows[0]?.value;
const publicRows = async (db, articleId) => (await db.query(`select id,article_id,locale,revision_id,source_revision_id,
  title,slug,body,tags,hash,published_at::text from public.publications
  where article_id=$1 and withdrawn_at is null order by locale`,[articleId])).rows;
const publish = (db, id, hash) => value(db,'select public.approve_and_publish($1,$2) as value',[id,hash]);

export async function seedLegacyPublicationTopology(db) {
  await db.query('insert into public.owners(user_id) values ($1)',[owner]);
  await role(db,'authenticated',owner);
  const pt = await value(db,`select public.save_article_revision_v2(null,'pt','Original PT','original-pt',
    'Conteúdo original','{release}',$1,null,null) as value`,[ptHash]);
  const articleId = await value(db,'select article_id as value from public.article_revisions where id=$1',[pt]);
  const en = await value(db,`select public.save_article_revision_v2($1,'en','Linked English','linked-en',
    'Linked English content','{release}',$2,$3,null) as value`,[articleId,enHash,pt]);
  await role(db,'service_role');
  await db.query('select public.confirm_article_pair($1,$2,$3,$4,$5)',[owner,pt,en,ptHash,enHash]);
  await role(db,'authenticated',owner);
  await publish(db,pt,ptHash);
  await publish(db,en,enHash);
  const snapshot = await publicRows(db,articleId);
  assert.deepEqual(snapshot.map(({locale,revision_id,source_revision_id}) => [locale,revision_id,source_revision_id]),
    [['en',en,pt],['pt',pt,null]], '0017 initially has one PT original and one linked EN translation');
  const promoted = await value(db,"select public.promote_article_source($1,'en',$2,$3,$4) as value",[articleId,pt,en,promotedHash]);
  const draft = await value(db,'select to_jsonb(r) as value from public.article_revisions r where id=$1',[promoted]);
  assert.equal(draft.source_revision_id,null);
  assert.equal(draft.locale,'en');
  assert.equal(await value(db,'select source_locale as value from public.articles where id=$1',[articleId]),'en');
  assert.deepEqual(await publicRows(db,articleId),snapshot,'0017 draft promotion must not publish either locale');
  await db.exec('reset role');
  return { articleId, snapshot, draft };
}

export async function checkLegacyPublicationTopologyUpgrade(db,{articleId,snapshot,draft}) {
  const original = snapshot.find(({locale}) => locale==='pt');
  const linked = snapshot.find(({locale}) => locale==='en');
  const status = () => value(db,'select public.read_published_translation($1) as value',[articleId]);
  const withdrawEdition = (s) => db.query("select public.change_published_translation($1,'withdraw',$2,$3,$4)",
    [articleId,s.revision_id,s.id,s.published_at]);
  const request = (s) => db.query('select public.request_published_translation($1,$2,$3,$4,$5,$6,true)',
    [articleId,s.id,s.revision_id,s.hash,s.published_at,original.revision_id]);
  await role(db,'anon');
  assert.deepEqual(await publicRows(db,articleId),snapshot,'upgrade preserves the exact public rows including URLs and provenance');
  await assert.rejects(status(),{code:'42501'});
  await assert.rejects(withdrawEdition(original),{code:'42501'});
  await role(db,'authenticated',other);
  await assert.rejects(status(),/UNAUTHORIZED/);
  await assert.rejects(withdrawEdition(original),/UNAUTHORIZED/);
  await role(db,'authenticated',owner);
  const outcomes = await Promise.allSettled([
    status(),withdrawEdition(original),request(linked),
  ]);
  assert.deepEqual(outcomes.map((result) => result.status==='fulfilled'
    ? result.value?.sourceConflict ?? 'mutation accepted' : result.reason.message),
  [true,'PUBLICATION_SOURCE_CONFLICT','PUBLICATION_SOURCE_CONFLICT'],
  'the real live original is not an edition even with its exact withdrawal token');
  assert.equal(outcomes[0].value.edition,null);
  assert.equal(outcomes[0].value.source,null);
  assert.deepEqual(await publicRows(db,articleId),snapshot);
  assert.deepEqual(await value(db,'select to_jsonb(r) as value from public.article_revisions r where id=$1',[draft.id]),draft);

  await publish(db,draft.id,promotedHash);
  const afterPublish = await publicRows(db,articleId);
  assert.deepEqual(afterPublish[1],original,'publishing the promoted original does not automatically remove the other live original');
  assert.equal(afterPublish[0].revision_id,draft.id);
  assert.equal(afterPublish[0].source_revision_id,null);
  assert.equal((await status()).sourceConflict,true,'two independent public originals cannot be treated as an original and a translation');
  await assert.rejects(withdrawEdition(original),/PUBLICATION_SOURCE_CONFLICT/);
  await assert.rejects(request(afterPublish[0]),/PUBLICATION_SOURCE_CONFLICT/);
  await db.query("select public.unpublish_article($1,'en')",[articleId]);
  assert.deepEqual(await publicRows(db,articleId),[]);
  await publish(db,draft.id,promotedHash);
  assert.equal((await status()).sourceConflict,false,'deliberate whole withdrawal followed by original publication restores the usual workflow');
  const recovered = await publicRows(db,articleId);
  assert.deepEqual(recovered.map(({locale,revision_id}) => [locale,revision_id]),[['en',draft.id]]);
  await role(db,'anon');
  assert.deepEqual(await publicRows(db,articleId),recovered);
}

export async function checkLegacyPublicationTopologyRetirement(db,{articleId,snapshot,draft}) {
  await role(db,'authenticated',owner);
  await assert.rejects(publish(db,draft.id,promotedHash), /PUBLICATION_SOURCE_CONFLICT/);
  // Each condition independently prevents the overwrite, not only their
  // conjunction as in the historical case.
  for (const temporarilyHidden of snapshot) {
    await role(db,'service_role');
    await db.query("update public.publications set withdrawn_at=now() where id=$1",[temporarilyHidden.id]);
    await role(db,'authenticated',owner);
    await assert.rejects(publish(db,draft.id,promotedHash), /PUBLICATION_SOURCE_CONFLICT/);
    await role(db,'service_role');
    await db.query("update public.publications set withdrawn_at=null where id=$1",[temporarilyHidden.id]);
  }

  await role(db,'anon');
  assert.deepEqual(await publicRows(db,articleId),snapshot,'blocked publish must not touch either public URL or snapshot');
  await role(db,'authenticated',owner);
  assert.equal(await value(db,'select count(*)::int as value from public.publication_approvals where revision_id=$1',[draft.id]),0);
  await db.query("select public.unpublish_article($1,'en')",[articleId]);
  assert.deepEqual(await publicRows(db,articleId),[]);
  // A new publication is still explicit after withdrawal. A historical
  // translation in the reused locale must survive as a private archive.
  await publish(db,draft.id,promotedHash);
  const live = await publicRows(db,articleId);
  assert.deepEqual(live.map(({locale,revision_id,source_revision_id}) => [locale,revision_id,source_revision_id]),[['en',draft.id,null]]);
  const archived = await value(db,'select snapshot as value from public.article_edition_archive where article_id=$1',[articleId]);
  const previous = snapshot.find(({locale}) => locale==='en');
  for (const key of Object.keys(previous).filter((key) => key !== 'published_at')) assert.deepEqual(archived[key],previous[key],key);
  assert.equal(Date.parse(archived.published_at),Date.parse(previous.published_at));
  assert.ok(archived.withdrawn_at);
  await role(db,'anon');
  assert.deepEqual(await publicRows(db,articleId),live);
  await assert.rejects(db.query('select snapshot from public.article_edition_archive where article_id=$1',[articleId]),{code:'42501'});
  await db.exec('reset role');
}
