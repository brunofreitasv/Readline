import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const db = new PGlite();
try {
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role bypassrls;
    create schema auth;
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
    $$;
    grant usage on schema auth to anon, authenticated, service_role;
  `);
  const migrations = 'supabase/migrations';
  for (const name of readdirSync(migrations).filter(name => name.endsWith('.sql')).sort()) {
    await db.exec(readFileSync(`${migrations}/${name}`, 'utf8'));
  }

  const [owner, article, revision] = Array.from({ length: 3 }, () => randomUUID());
  await db.query('insert into public.owners(user_id) values ($1)', [owner]);
  await db.query("insert into public.articles(id,owner_id,source_locale) values ($1,$2,'pt')", [article, owner]);
  await db.query("insert into public.article_revisions(id,article_id,locale,title,slug,body,hash) values ($1,$2,'pt','Fixture','fixture','First. **Second.**',repeat('a',64))", [revision, article]);
  await db.query("insert into public.article_heads(article_id,locale,revision_id) values ($1,'pt',$2)", [article, revision]);

  const rpc = (role, statement, params = [], userId = owner) => db.transaction(async tx => {
    await tx.exec('set local role ' + role);
    if (role === 'authenticated') await tx.query("select set_config('request.jwt.claim.sub',$1,true)", [userId]);
    return (await tx.query(statement, params)).rows[0]?.result;
  });
  const asOwner = (...args) => rpc('authenticated', ...args);
  const asWorker = (...args) => rpc('service_role', ...args);
  await db.query("insert into public.publications(article_id,revision_id,locale,title,slug,body,tags,hash) values ($1,$2,'pt','Fixture','fixture','Private text','{}',repeat('a',64))", [article, revision]);
  const remove = intent => asOwner('select public.request_article_removal($1,$2) as result', [article,intent]);
  const publicCount = () => rpc('anon',"select count(*)::int as result from public.publications where slug='fixture'");
  const publicArchive = () => rpc('anon',"select public.read_unified_public_archive('all','','',0,50,false) as result");
  assert.equal(await publicCount(),1);
  assert.equal((await publicArchive()).items.some(item=>item.slug==='fixture'),true);
  await assert.rejects(asOwner('select public.request_article_removal($1,$2) as result',[article,'archive'],randomUUID()),{message:'UNAUTHORIZED'});
  assert.equal(await remove('archive'),'archived');
  assert.equal(await publicCount(),0);
  assert.equal((await publicArchive()).items.some(item=>item.slug==='fixture'),false);
  assert.equal(await remove('archive'),'archived');
  assert.equal(await asOwner('select count(*)::int as result from public.owner_studio_article_index() where id=$1',[article]),0);
  assert.equal(await asOwner('select count(*)::int as result from public.owner_studio_archived_index() where id=$1',[article]),1);
  assert.equal(await asOwner('select public.restore_archived_article($1) as result',[article]),'draft');
  assert.equal(await publicCount(),0);
  assert.equal(await remove('delete'),'deletion_pending');
  assert.equal(await remove('archive'),'deletion_pending');
  await assert.rejects(asOwner('select public.restore_archived_article($1) as result',[article]),{message:'RESTORE_BLOCKED'});
  const [event,destination,arm] = [randomUUID(),randomUUID(),randomUUID()];
  const pubId = (await db.query('select id from public.publications where article_id=$1',[article])).rows[0].id;
  await db.query("insert into public.publication_outbox(event_id,article_id,publication_id,revision_id,publication_version,published_at,slug,snapshot,invalidated_at) values ($1,$2,$3,$4,1,now(),'fixture','{}',now())",[event,article,pubId,revision]);
  await db.query("insert into public.buffer_destinations(destination_id,event_id,owner_id,account_id,organization_id,channel_id,service,channel_name,generation,mode,requires_approval,status,preview_text,preview_hash,arm_token,armed_at,lease_token,lease_started_at,lease_until) values ($1,$2,$3,'acct','org','test-x','twitter','Test X',1,'draft',false,'armed','Fixture',repeat('a',64),$4,now(),$4,now(),now()+interval '1 minute')",[destination,event,owner,arm]);
  const claim = () => asWorker('select public.claim_article_removal() as result');
  const finish = (work,result) => asWorker('select public.finish_article_removal($1,$2,$3,$4,$5) as result',
    [work.articleId,work.token,work.target?.destinationId ?? null,work.target?.postId ?? null,result]);
  const exists = async () => (await db.query('select exists(select 1 from public.articles where id=$1) as result',[article])).rows[0].result;
  const work = await claim();
  assert.equal(work.target.postId,null);
  assert.equal(await claim(),null);
  assert.equal(await finish(work,'pending'),false);
  assert.equal(await exists(),true);
  assert.equal(await asWorker(
    "select public.finish_buffer_destination($1,'test-x',$2,'accepted','post-1','scheduled',null,clock_timestamp()+interval '1 hour',null) as result",
    [event,arm]),true);
  await db.query('update public.article_removals set next_check=now() where article_id=$1',[article]);
  const scheduled = await claim();
  assert.equal(scheduled.target.postId,'post-1');
  await assert.rejects(asOwner('select public.finish_article_removal($1,$2,$3,$4,$5) as result',[article,scheduled.token,destination,'post-1','cancelled']),{code:'42501'});
  await assert.rejects(db.query('delete from public.buffer_destinations where destination_id=$1',[destination]),{message:'IMMUTABLE_BUFFER_DESTINATION'});
  await assert.rejects(db.query('delete from public.publication_outbox where event_id=$1',[event]),{message:'IMMUTABLE_PUBLICATION_EVENT'});
  assert.equal(await finish(scheduled,'cancelled'),true);
  assert.equal(await exists(),false);
  assert.equal((await db.query('select count(*)::int as n from public.publication_outbox where article_id=$1',[article])).rows[0].n,0);
  assert.equal((await db.query('select count(*)::int as n from public.article_revisions where article_id=$1',[article])).rows[0].n,0);
  const legacy = randomUUID(), empty = randomUUID();
  await db.query("insert into public.articles(id,owner_id,source_locale,deleted_at) values ($1,$3,'pt',now()),($2,$3,'pt',null)", [legacy,empty,owner]);
  await assert.rejects(asOwner('select public.restore_archived_article($1) as result',[legacy]),{message:'NOT_FOUND'});
  assert.equal(await asOwner("select public.request_article_removal($1,'delete') as result",[empty]),'deletion_pending');
  const noBuffer = await claim();
  assert.equal(noBuffer.target,null);
  assert.equal(await finish(noBuffer,null),true);
  assert.equal(await asOwner("select (public.owner_article_removal($1)->>'finished')::boolean as result",[empty]),true);
  const portable = randomUUID();
  await db.query("insert into public.articles(id,owner_id,source_locale,deleted_at,archived_at) values ($1,$2,'pt',now(),now())",[portable,owner]);
  assert.equal(await asOwner("select (public.owner_article_removal($1)->>'receiptsUnavailable')::boolean as result",[portable]),true);
  await assert.rejects(asOwner("select public.request_article_removal($1,'delete') as result",[portable]),{message:'REMOVAL_RECEIPTS_UNAVAILABLE'});
  console.log('Article lifecycle SQL checks passed.');
} finally {
  await db.close();
}
