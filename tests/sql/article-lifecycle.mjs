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
  const [event,destination,arm] = [randomUUID(),randomUUID(),randomUUID()];
  const pubId = (await db.query('select id from public.publications where article_id=$1',[article])).rows[0].id;
  await db.query("insert into public.publication_outbox(event_id,article_id,publication_id,revision_id,publication_version,published_at,slug,snapshot,invalidated_at) values ($1,$2,$3,$4,1,now(),'fixture','{}',now())",[event,article,pubId,revision]);
  await db.query("insert into public.buffer_destinations(destination_id,event_id,owner_id,account_id,organization_id,channel_id,service,channel_name,generation,mode,requires_approval,status,preview_text,preview_hash,arm_token,armed_at,lease_token,lease_started_at,lease_until) values ($1,$2,$3,'acct','org','test-x','twitter','Test X',1,'draft',false,'armed','Fixture',repeat('a',64),$4,now(),$4,now(),now()+interval '1 minute')",[destination,event,owner,arm]);
  assert.equal(await remove('delete'),'deletion_pending');
  assert.equal(await remove('archive'),'deletion_pending');
  await assert.rejects(asOwner('select public.restore_archived_article($1) as result',[article]),{message:'RESTORE_BLOCKED'});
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
  await db.query("update public.buffer_destinations set removal_checked_at=now()-interval '31 seconds' where destination_id=$1",[destination]);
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
  // Two missing historical receipts must never hold up the active queue or private restoration.
  const restored = randomUUID(), rev = randomUUID(), pub = randomUUID();
  await db.query("insert into public.articles(id,owner_id,source_locale) values ($1,$2,'pt')",[restored,owner]);
  await db.query("insert into public.article_revisions(id,article_id,locale,title,slug,body,hash) values ($1,$2,'pt','Queue','queue','Draft',repeat('b',64))",[rev,restored]);
  await db.query("insert into public.article_heads(article_id,locale,revision_id) values ($1,'pt',$2)",[restored,rev]);
  await db.query("insert into public.publications(id,article_id,revision_id,locale,title,slug,body,tags,hash) values ($1,$2,$3,'pt','Queue','queue','Draft','{}',repeat('b',64))",[pub,restored,rev]);
  async function seedPost(version,post,status,dueAt) {
    const id=randomUUID(), eventId=randomUUID();
    await db.query("insert into public.publication_outbox(event_id,article_id,publication_id,revision_id,publication_version,published_at,slug,snapshot) values ($1,$2,$3,$4,$5,now(),'queue','{}')",[eventId,restored,pub,rev,version]);
    await db.query("insert into public.buffer_destinations(destination_id,event_id,owner_id,account_id,organization_id,channel_id,service,channel_name,generation,mode,requires_approval,status,preview_text,preview_hash,arm_token,armed_at,provider_post_id,due_at,provider_status) values ($1,$2,$3,'acct','org','test-x','twitter','Test X',1,'draft',false,$5,'Preview',repeat('a',64),gen_random_uuid(),now(),$4,$6,$5)",[id,eventId,owner,post,status,dueAt]);
    return id;
  }
  await seedPost(1,'old-1','scheduled','2023-01-01T00:00:00Z');
  await seedPost(2,'old-2','scheduled','2023-01-02T00:00:00Z');
  await seedPost(3,'scheduled','scheduled','2099-01-01T00:00:00Z');
  assert.equal(await asOwner("select public.request_article_removal($1,'archive') as result",[restored]),'archived');
  // Execute the real scheduled SQL with local Vault and HTTP stubs. No reviews,
  // Buffer enable marker or network access: removal work alone must emit a wake.
  await db.exec(`
    create schema cron;
    create schema vault;
    create schema net;
    create table vault.decrypted_secrets(name text, decrypted_secret text);
    create table cron.job_command(command text);
    create table net.attempted_wakes(url text);
    create function cron.schedule(text,text,text) returns integer language sql as $$
      insert into cron.job_command values($3) returning 1
    $$;
    create function net.http_post(url text,headers jsonb,body jsonb,timeout_milliseconds integer)
      returns integer language sql as $$ insert into net.attempted_wakes values($1) returning 1 $$;
    insert into vault.decrypted_secrets values
      ('blog_worker_url','https://example.test/api/internal/worker'),('blog_worker_secret',repeat('x',32));
  `);
  await db.exec(readFileSync('scripts/configure-worker.sql','utf8').replace(/^create extension .*;$/gm,''));
  const scheduledCommand=(await db.query('select command from cron.job_command')).rows[0].command;
  await db.exec(scheduledCommand);
  const wakeCount=async ()=>(await db.query('select count(*)::int as n from net.attempted_wakes')).rows[0].n;
  assert.equal(await wakeCount(),1);
  const activePost=await claim();
  assert.equal(activePost.target.postId,'scheduled');
  assert.equal(await finish(activePost,'cancelled'),false);
  const oldA=await claim();
  assert.match(oldA.target.postId,/^old-/);
  assert.equal(await asOwner("select (public.owner_article_removal($1)->>'canRestore')::boolean as result",[restored]),true);
  assert.equal(await asOwner('select public.restore_archived_article($1) as result',[restored]),'draft');
  assert.equal(await asOwner('select count(*)::int as result from public.owner_studio_archived_index() where id=$1',[restored]),0);
  assert.equal(await rpc('anon',"select count(*)::int as result from public.publications where slug='queue'"),0);
  const newPost=await seedPost(4,'new-publication','scheduled','2099-02-01T00:00:00Z');
  assert.equal(await finish(oldA,'needs_verification'),false);
  const oldB=await claim();
  assert.match(oldB.target.postId,/^old-/);
  assert.notEqual(oldA.target.postId,oldB.target.postId);
  assert.equal(await finish(oldB,'manual_network_removal'),false);
  assert.equal(await claim(),null);
  // Simulate the next automatic check after the old target's own cooldown.
  await db.query("update public.buffer_destinations set removal_checked_at=now()-interval '6 minutes' where destination_id=$1",[oldA.target.destinationId]);
  await db.query("update public.article_removals set next_check=now() where article_id=$1",[restored]);
  assert.equal(await asWorker('select public.article_removal_work_due() as result'),true);
  const nextOld = await claim();
  assert.equal(nextOld.target.postId,oldA.target.postId);
  assert.equal(await finish(nextOld,'manual_network_removal'),true);
  assert.equal(await asOwner("select public.owner_article_removal($1) as result",[restored]),null);
  assert.equal((await db.query("select status,removal_result from public.buffer_destinations where destination_id=$1",[newPost])).rows[0].removal_result,null);
  assert.equal(await asWorker('select public.article_removal_work_due() as result'),false);
  await db.exec(scheduledCommand);
  assert.equal(await wakeCount(),1);
  // An explicit later archive takes a fresh snapshot including the newly published version.
  assert.equal(await asOwner("select public.request_article_removal($1,'archive') as result",[restored]),'archived');
  const newArchive=await claim();
  assert.equal(newArchive.target.destinationId,newPost);
  assert.equal(await finish(newArchive,'cancelled'),true);
  await assert.rejects(asOwner('select public.article_removal_work_due() as result'),{code:'42501'});
  // Manual attestations are scoped to a verified, exact, unresolved receipt.
  const first = await seedPost(5,'first-ambiguous','scheduled','2023-02-01T00:00:00Z');
  const second = await seedPost(6,'second-ambiguous','scheduled','2023-02-02T00:00:00Z');
  const unknown = await seedPost(7,'unknown','scheduled','2023-02-01T00:00:00Z');
  const sending = await seedPost(8,'sending','sending','2023-02-01T00:00:00Z');
  const sent = await seedPost(9,'sent','sent','2023-02-01T00:00:00Z');
  // Fresh armed send without any provider receipt.
  const unknownEvent=randomUUID(), unknownId=randomUUID();
  await db.query("insert into public.publication_outbox(event_id,article_id,publication_id,revision_id,publication_version,published_at,slug,snapshot) values ($1,$2,$3,$4,10,now(),'queue','{}')",[unknownEvent,restored,pub,rev]);
  await db.query("insert into public.buffer_destinations(destination_id,event_id,owner_id,account_id,organization_id,channel_id,service,channel_name,generation,mode,requires_approval,status,preview_text,preview_hash,arm_token,armed_at) values ($1,$2,$3,'acct','org','test-x','twitter','Test X',1,'draft',false,'uncertain','Fixture',repeat('a',64),gen_random_uuid(),now())",[unknownId,unknownEvent,owner]);
  await db.query("update public.buffer_destinations set removal_result='needs_verification' where destination_id=any($1::uuid[])",[[first,second,sending,sent,unknownId]]);
  const confirmSql='select public.confirm_buffer_removal_absence($1,$2,$3) as result';
  const attest=(id, receipt)=>asOwner(confirmSql,[restored,id,receipt]);
  assert.equal(await attest(first,'first-ambiguous'),false); // Archive isn't a deletion request.
  assert.equal(await asOwner("select public.request_article_removal($1,'delete') as result",[restored]),'deletion_pending');
  await db.query("update public.article_removals set through_version=4 where article_id=$1",[restored]);
  assert.equal(await attest(first,'first-ambiguous'),false);
  assert.equal((await asOwner('select public.owner_article_removal($1) as result',[restored])).channels.some(c=>c.id===first),false);
  await db.query("update public.article_removals set through_version=10 where article_id=$1",[restored]);
  await assert.rejects(rpc('anon',confirmSql,[restored,first,'first-ambiguous']),{code:'42501'});
  await assert.rejects(asWorker(confirmSql,[restored,first,'first-ambiguous']),{code:'42501'});
  const otherOwner=randomUUID();
  assert.equal(await asOwner(confirmSql,[restored,first,'first-ambiguous'],otherOwner),false);
  assert.equal(await asOwner(confirmSql,[randomUUID(),first,'first-ambiguous']),false);
  for (const [id,receipt] of [[first,'wrong-id'],[unknownId,'no-receipt'],[sending,'sending'],[sent,'sent'],
    [unknown,'unknown']]) assert.equal(await attest(id,receipt),false);
  const detail = () => asOwner('select public.owner_article_removal($1) as result',[restored]);
  const initial = (await detail()).channels;
  assert.equal(initial.find(c => c.id===first).verificationPostId,'first-ambiguous');
  assert.equal(initial.find(c => c.id===first).publicationVersion,5);
  assert.ok(initial.find(c => c.id===first).publishedAt);
  assert.equal(initial.find(c => c.id===sending).verificationPostId,null);
  await db.query("update public.buffer_destinations set lease_token=gen_random_uuid(),lease_started_at=clock_timestamp(),lease_until=clock_timestamp()+interval '1 minute' where destination_id=$1",[first]);
  assert.equal(await attest(first,'first-ambiguous'),false);
  await db.query("update public.buffer_destinations set lease_until=clock_timestamp()-interval '1 second',lease_started_at=clock_timestamp()-interval '1 minute',reconcile_at=clock_timestamp() where destination_id=$1",[first]);
  await db.query("update public.article_removals set lease_token=gen_random_uuid(),lease_until=clock_timestamp()+interval '1 minute' where article_id=$1",[restored]);
  assert.equal(await attest(first,'first-ambiguous'),false);
  await db.query("update public.article_removals set lease_until=null,lease_token=null,next_check=clock_timestamp()+interval '5 minutes' where article_id=$1",[restored]);
  assert.equal(await attest(first,'first-ambiguous'),true);
  assert.equal(await attest(first,'first-ambiguous'),false);
  const firstState=(await detail()).channels.find(c=>c.id===first);
  assert.equal(firstState.state,'verified_by_owner');
  assert.ok(firstState.verifiedAt);
  assert.equal(firstState.verificationPostId,null);
  assert.equal((await detail()).channels.find(c=>c.id===second).state,'needs_verification');
  assert.equal((await db.query("select reconcile_at,lease_token from public.buffer_destinations where destination_id=$1",[first])).rows[0].reconcile_at,null);
  assert.equal(await asWorker('select public.article_removal_work_due() as result'),true);
  assert.equal(await attest(second,'second-ambiguous'),true);
  // Simulate already resolved other sends, then verify the real finalizer skips both confirmations.
  await db.query("update public.buffer_destinations set removal_result='manual_network_removal' where destination_id=any($1::uuid[])",[[unknown,sending,sent,unknownId]]);
  const final = await claim();
  assert.equal(final.target,null);
  assert.equal(await finish(final,null),true);
  assert.equal((await detail()).finished,true);
  assert.equal((await db.query("select count(*)::int n from public.articles where id=$1",[restored])).rows[0].n,0);
  console.log('Article lifecycle SQL checks passed.');
} finally {
  await db.close();
}
