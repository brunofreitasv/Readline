import assert from 'node:assert/strict';

export async function checkArticlePreparation(db, owner) {
  const hash = 'a'.repeat(64);
  const targetHash = 'b'.repeat(64);
  const value = async (sql, args) => (await db.query(sql, args)).rows[0].value;
  const role = (name) => db.exec(`reset role; set role ${name}; set "request.jwt.claim.sub" = '${name === 'authenticated' ? owner : ''}'`);
  const save = (article, locale, title, slug, body, root, head, tags = []) => value(
    "select public.save_article_revision_v2($1,$2,$3,$4,$5,$6,$7,$8,$9) as value",
    [article, locale, title, slug, body, tags, locale === 'en' ? hash : targetHash, root, head]);
  const prepare = (s, t, yes = false) => value('select public.prepare_article_translation($1,$2,$3) as value', [s,t,yes]);
  const confirm = async (s, t, targetDigest = targetHash) => {
    await role('service_role');
    try { await db.query('select public.confirm_article_pair($1,$2,$3,$4,$5)', [owner,s,t,hash,targetDigest]); }
    finally { await role('authenticated'); }
  };
  const publish = (id, digest, findings = []) => value('select public.approve_and_publish($1,$2,$3) as value', [id,digest,findings]);
  const countLive = (article) => value('select count(*)::int as value from public.publications where article_id=$1 and withdrawn_at is null', [article]);
  const readHead = (article) => value("select revision_id as value from public.article_heads where article_id=$1 and locale='pt'", [article]);
  const finish = (lease, title, slug, body, tags = []) => db.query('select public.finish_translation_job($1,$2,$3,$4,$5,$6,$7)',
    [lease.id,lease.lease_token,title,slug,body,tags,targetHash]);
  const claim = () => value('select public.claim_job() as value');

  await role('authenticated');
  const source = await save(null,'en','Original','original','Body',null,null);
  const article = await value('select article_id as value from public.article_revisions where id=$1', [source]);
  await assert.rejects(publish(source, hash), /REVIEW_REQUIRED/);
  await assert.rejects(db.query("select public.enqueue_job('translation',$1)",[source]), /INVALID_JOB_KIND/);
  await assert.rejects(db.query('insert into public.article_pair_reviews(article_id) values($1)',[article]), /permission denied/);
  const initial = await prepare(source, null);
  assert.equal(initial.status, 'queued');
  assert.equal((await prepare(source, null)).job.id, initial.job.id);
  assert.equal((await value('select public.read_article_preparation($1,$2) as value',[article,source])).job.id, initial.job.id);
  await assert.rejects(db.query('select public.check_article_translation_job($1,null)',[initial.job.id]), /permission denied/);
  await role('service_role');
  const lease = await claim();
  assert.equal(lease.id, initial.job.id);
  assert.equal(await value('select public.check_article_translation_job($1,$2) as value',[lease.id,lease.lease_token]),null);
  await finish(lease,'Traduzido','original','Texto');
  assert.equal(await countLive(article), 0);
  const candidate = await readHead(article);

  await role('authenticated');
  await assert.rejects(publish(candidate, targetHash), /REVIEW_REQUIRED/);
  await assert.rejects(prepare(source, null), /CONFLICT/);
  await assert.rejects(confirm(source, candidate, hash), /STALE/);
  await confirm(source,candidate);
  const manual = await save(article,'pt','Manual','slug-publico-pt','Texto corrigido',source,candidate);
  assert.equal((await prepare(source, manual)).status,'ready');
  assert.equal((await prepare(source, manual)).job,null);
  assert.equal((await prepare(source, manual)).reviewed,false);
  await assert.rejects(publish(candidate,targetHash), /STALE/);
  await assert.rejects(publish(source,hash), /REVIEW_REQUIRED/);
  await confirm(source,manual);
  await role('service_role');
  const finding = await value("insert into public.review_findings(revision_id,status,quote) values($1,'inconclusive','Texto') returning id as value",[manual]);
  await role('authenticated');
  await assert.rejects(publish(manual,targetHash),/FINDINGS_UNACKNOWLEDGED/);
  const enPublication = await publish(source,hash);
  assert.equal(await countLive(article),1);
  const published = (revision, articleId = article) => value(
    "select (public.read_article_preparation($1,$2))->'published' as value", [articleId, revision]);
  assert.deepEqual(await published(source), { en: source, pt: null });
  const ptPublication = await publish(manual,targetHash,[finding]);
  assert.equal(await countLive(article),2);
  assert.deepEqual(await published(source), { en: source, pt: manual });
  assert.equal(await publish(source,hash),enPublication);

  // Copy metadata while retaining the owner's corrected translation and its live URL.
  const metadata = await save(article,'en','Original','new-original-slug','Body',null,source,['tag']);
  const copied = await prepare(metadata,manual);
  assert.equal(copied.job.payload.copy,true);
  assert.equal(copied.job.payload.copiedManual,true);
  assert.equal(copied.job.payload.targetSlug,'slug-publico-pt');
  await role('service_role');
  const copyLease = await claim();
  assert.equal(copyLease.id,copied.job.id);
  assert.deepEqual(await value('select public.check_article_translation_job($1,$2) as value',[copyLease.id,copyLease.lease_token]), { title:'Manual', body:'Texto corrigido' });
  await assert.rejects(finish(copyLease,'Manual','slug-publico-pt','Changed',['tag']), /INVALID_TRANSLATION/);
  await finish(copyLease,'Manual','slug-publico-pt','Texto corrigido',['tag']);
  assert.equal(await value('select count(*)::int as value from public.ai_usage_reservations where job_id=$1',[copyLease.id]),0);
  const copiedRevision = await readHead(article);
  assert.equal(await value('select revision_id as value from public.publications where id=$1',[ptPublication]),manual);

  await role('authenticated');
  await assert.rejects(publish(metadata,hash),/REVIEW_REQUIRED/);
  const changed = await save(article,'en','Original changed','new-original-slug','New body',null,metadata,['tag']);
  assert.equal((await prepare(changed,copiedRevision)).status,'needs_confirmation');
  assert.equal(await readHead(article),copiedRevision);
  const replaced = await prepare(changed,copiedRevision,true);
  assert.equal(replaced.job.payload.copy,false);
  assert.equal(replaced.job.payload.targetSlug,'slug-publico-pt');
  await role('service_role');
  const oldLease = await claim();
  assert.equal(oldLease.id,replaced.job.id);
  await db.query("update public.jobs set lease_until=clock_timestamp()-interval '1 second' where id=$1",[oldLease.id]);
  await assert.rejects(finish(oldLease,'Novo','slug-publico-pt','Novo texto',['tag']), /STALE_LEASE/);
  assert.equal(await readHead(article),copiedRevision);
  assert.equal(await value('select revision_id as value from public.publications where id=$1',[ptPublication]),manual);
  await role('authenticated');
  await db.query('select public.cancel_job($1)',[oldLease.id]);
  const retry = await prepare(changed,copiedRevision,true);
  await role('service_role');
  const retryLease = await claim();
  assert.equal(retryLease.id,retry.job.id);
  await finish(retryLease,'Novo','slug-publico-pt','Novo texto',['tag']);
  const replacement = await readHead(article);
  await role('authenticated');
  assert.deepEqual((await db.query('select title, slug, body from public.article_revisions where id=$1', [manual])).rows,
    [{ title: 'Manual', slug: 'slug-publico-pt', body: 'Texto corrigido' }]);
  await assert.rejects(confirm(changed, candidate), /STALE/);
  await confirm(changed,replacement);
  assert.equal(await publish(replacement,targetHash),ptPublication);
  assert.equal(await value('select slug as value from public.publications where id=$1',[ptPublication]),'slug-publico-pt');
  assert.equal(await value('select revision_id as value from public.publications where id=$1',[enPublication]),source);
  const readTargetSlug = () => value("select public.read_article_target_publication_slug($1,'pt') as value", [article]);
  const saveExplicit = (expected) => value(
    "select public.save_article_explicit_target_slug($1,'pt','Novo','novo-endereco','Novo texto',array['tag'],$2,$3,$4) as value",
    [article, targetHash, changed, expected]);
  await assert.rejects(saveExplicit(candidate), /CONFLICT/);
  const renamed = await saveExplicit(replacement);
  const hasOverride = (id) => value('select explicit_target_slug as value from public.article_revisions where id=$1', [id]);
  assert.equal(await hasOverride(replacement), false);
  assert.equal(await hasOverride(renamed), true);
  const edited = await save(article,'pt','Novo','novo-endereco','Novo texto editado',changed,renamed,['tag']);
  assert.equal(await hasOverride(edited), true);
  assert.equal(await readTargetSlug(), 'slug-publico-pt');
  await assert.rejects(publish(edited,targetHash), /REVIEW_REQUIRED/);

  // A source metadata edit must not erase an explicitly renamed, unpublished target.
  const renamedMetadata = await save(article,'en','Original changed','new-original-slug','New body',null,changed,['tag','updated']);
  const renamedCopy = await prepare(renamedMetadata,edited);
  assert.equal(renamedCopy.job.payload.copy,true);
  assert.equal(renamedCopy.job.payload.targetSlug,'novo-endereco');
  await role('service_role');
  const renamedCopyLease = await claim();
  assert.equal(renamedCopyLease.id,renamedCopy.job.id);
  await assert.rejects(finish(renamedCopyLease,'Novo','slug-publico-pt','Novo texto editado',['tag','updated']), /INVALID_TRANSLATION/);
  await finish(renamedCopyLease,'Novo','novo-endereco','Novo texto editado',['tag','updated']);
  const renamedCopyRevision = await readHead(article);
  assert.equal(await hasOverride(renamedCopyRevision), true);

  // An explicitly authorized replacement after a prose edit keeps the URL intent too.
  await role('authenticated');
  assert.equal(await readTargetSlug(), 'slug-publico-pt');
  const renamedSource = await save(article,'en','Original changed again','new-original-slug','New article body',null,renamedMetadata,['tag','updated']);
  assert.equal((await prepare(renamedSource,renamedCopyRevision)).status,'needs_confirmation');
  const renamedRegen = await prepare(renamedSource,renamedCopyRevision,true);
  assert.equal(renamedRegen.job.payload.copy,false);
  assert.equal(renamedRegen.job.payload.targetSlug,'novo-endereco');
  await role('service_role');
  const renamedRegenLease = await claim();
  assert.equal(renamedRegenLease.id,renamedRegen.job.id);
  await finish(renamedRegenLease,'Nova tradução','novo-endereco','Novo corpo',['tag','updated']);
  const renamedRegenRevision = await readHead(article);
  assert.equal(await hasOverride(renamedRegenRevision), true);
  await role('authenticated');
  assert.equal(await readTargetSlug(), 'slug-publico-pt');
  await assert.rejects(publish(renamedRegenRevision,targetHash), /REVIEW_REQUIRED/);
  await confirm(renamedSource,renamedRegenRevision);
  assert.equal(await publish(renamedRegenRevision,targetHash),ptPublication);
  assert.equal(await readTargetSlug(), 'novo-endereco');
  await db.query("select public.unpublish_article($1,'pt')",[article]);
  assert.equal(await countLive(article),1);
  assert.equal(await readTargetSlug(), 'novo-endereco');
  await role('anon');
  await assert.rejects(readTargetSlug(), /permission denied/);
  await role('authenticated');
  await db.exec("set \"request.jwt.claim.sub\" = '00000000-0000-4000-8000-000000000999'");
  assert.equal(await readTargetSlug(),null);
  await assert.rejects(saveExplicit(renamedRegenRevision), /UNAUTHORIZED/);
  await role('authenticated');
  await db.query("select public.unpublish_article($1,'en')",[article]);
  await assert.rejects(publish(source,hash),/STALE/);
  assert.equal(await countLive(article),0);
  await db.exec('reset role');
  console.log('PASS: article preparation, no-provider metadata copy, exact pair reviews, manual replacement, stable live URL and expired lease');
}
