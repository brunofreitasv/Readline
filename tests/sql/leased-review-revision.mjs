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

  await db.exec('drop index public.one_site_owner'); // Exercise the cross-owner fence as well.
  const [owner, other, article, revision, job, lease, newer] = Array.from({ length: 7 }, () => randomUUID());
  await db.query('insert into public.owners(user_id) values ($1),($2)', [owner, other]);
  await db.query("insert into public.articles(id,owner_id,source_locale) values ($1,$2,'pt')", [article, owner]);
  await db.query(`insert into public.article_revisions(id,article_id,locale,title,slug,body,hash)
    values ($1,$2,'pt','Fixture','fixture','Private fixture body',repeat('a',64)),
           ($3,$2,'pt','Newer Fixture','fixture','New head',repeat('b',64))`, [revision, article, newer]);
  await db.query("insert into public.article_heads(article_id,locale,revision_id) values ($1,'pt',$2)", [article, revision]);
  await db.query(`insert into public.jobs(id,owner_id,revision_id,kind,status,attempts,review_generation,lease_token,lease_until)
    values ($1,$2,$3,'review','running',1,1,$4,clock_timestamp()+interval '5 minutes')`, [job, owner, revision, lease]);

  const read = (role, requestedJob = job, token = lease) => db.transaction(async tx => {
    await tx.exec(`set local role ${role}`);
    return (await tx.query('select public.read_leased_review_revision($1,$2) as revision', [requestedJob, token])).rows[0].revision;
  });
  await assert.rejects(db.transaction(async tx => {
    await tx.exec('set local role service_role');
    return tx.query('select r.id from public.article_revisions r join public.articles a on a.id=r.article_id');
  }), { code: '42501' });
  const grants = await db.query(`select has_table_privilege('service_role','public.articles','select') as article,
    has_table_privilege('service_role','public.article_revisions','select') as revision`);
  assert.deepEqual(grants.rows[0], { article: false, revision: false });
  for (const role of ['anon', 'authenticated']) await assert.rejects(read(role), { code: '42501' });

  const leasedRevision = await read('service_role');
  assert.equal(leasedRevision.id, revision);
  assert.equal(leasedRevision.article_id, article);
  assert.equal(leasedRevision.body, 'Private fixture body');
  assert.equal(leasedRevision.owner_id, undefined);
  const staleLease = { code: '40001', message: 'STALE_LEASE' };
  await assert.rejects(read('service_role', randomUUID()), staleLease);
  await assert.rejects(read('service_role', job, randomUUID()), staleLease);
  await assert.rejects(read('service_role', job, null), staleLease);
  const staleRevision = { code: '40001', message: 'STALE_REVISION' };
  await db.query("update public.article_heads set revision_id=$2 where article_id=$1 and locale='pt'", [article, newer]);
  await assert.rejects(read('service_role'), staleRevision);
  await db.query("update public.article_heads set revision_id=$2 where article_id=$1 and locale='pt'", [article, revision]);
  await db.query('update public.jobs set owner_id=$2 where id=$1', [job, other]);
  await assert.rejects(read('service_role'), staleRevision);
  await db.query('update public.jobs set owner_id=$2 where id=$1', [job, owner]);
  await db.query('update public.articles set deleted_at=now() where id=$1', [article]);
  await assert.rejects(read('service_role'), staleRevision);
  await db.query("update public.jobs set lease_until=clock_timestamp()-interval '1 second' where id=$1", [job]);
  await assert.rejects(read('service_role'), staleLease);

  console.log('Leased review revision checks passed');
} finally {
  await db.close();
}
