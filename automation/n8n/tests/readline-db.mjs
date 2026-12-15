import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';

// The harness has already started a disposable localhost PostgreSQL cluster.
// Bootstrap the small Auth/roles contract used by these migrations, not PostgREST.
export async function startReadlineDb({ sql, connect }) {
  await sql.query('create database readline_fixture');
  const admin = connect('postgres', 'readline_fixture');
  const owner = connect('postgres', 'readline_fixture');
  const service = connect('postgres', 'readline_fixture');
  const anon = connect('postgres', 'readline_fixture');
  const clients = [admin, owner, service, anon];
  const close = () => Promise.all(clients.map(client => client.end()));
  const uid = randomUUID();
  try {
    for (const client of clients) await client.connect();
    await admin.query(`
      create role anon; create role authenticated; create role service_role bypassrls;
      create schema auth;
      create function auth.uid() returns uuid language sql stable as $uid$
        select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
      $uid$;
      grant usage on schema auth to anon, authenticated, service_role;
      alter default privileges in schema public grant all on tables to service_role;
    `);
    const root = new URL('../../../supabase/migrations/', import.meta.url);
    const migrations = (await readdir(root)).filter(name => name.endsWith('.sql')).sort();
    assert.deepEqual(migrations.map(name => Number(name.slice(0, 4))), Array.from({ length: 28 }, (_, i) => i + 1));
    for (const name of migrations) await admin.query(await readFile(new URL(name, root), 'utf8'));
    await admin.query('insert into public.owners(user_id) values($1)', [uid]);
    await owner.query('set role authenticated');
    await owner.query("select set_config('request.jwt.claim.sub',$1,false)", [uid]);
    await service.query('set role service_role');
    await anon.query('set role anon');

    const one = async (client, query, parameters) => (await client.query(query, parameters)).rows[0]?.value;
    const ownerValue = (query, args) => one(owner, query, args);
    const serviceValue = (query, args) => one(service, query, args);
    const current = eventId => serviceValue('select public.publication_event_is_current($1) as value', [eventId]);
    const save = async ({ articleId = '', revisionId: head = null, title, body, slug, tags }) => {
      const locale = 'pt';
      const hash = createHash('sha256').update(JSON.stringify({
        articleId, locale, title, slug, body, tags, sourceRevisionId: null,
      })).digest('hex');
      const revisionId = await ownerValue(
        'select public.save_article_revision_v2($1,$2,$3,$4,$5,$6,$7,null,$8) as value',
        [articleId || null, locale, title, slug, body, tags, hash, head]);
      const id = articleId || await ownerValue('select article_id as value from public.article_revisions where id=$1', [revisionId]);
      return { articleId: id, revisionId, hash, title, body, slug, tags };
    };
    return {
      close, current, save,
      publish: async ({ revisionId, hash, articleId }) => {
        const lifecycle = await ownerValue('select public.owner_publication_lifecycle($1) as value', [articleId]);
        return ownerValue('select public.approve_and_publish_review_v3($1,$2,$3,null,null,$4) as value', [revisionId, hash, [], lifecycle.lifecycleToken]);
      },
      withdraw: articleId => owner.query("select public.unpublish_article($1,'pt')", [articleId]),
      status: articleId => ownerValue('select public.owner_publication_outbox_status($1) as value', [articleId]),
      publishedBody: articleId => one(anon, 'select body as value from public.publications where article_id=$1 and withdrawn_at is null', [articleId]),
      // Advance the test's eligibility clock without waiting on the 30s backoff.
      makeDue: eventId => admin.query("update public.publication_outbox set available_at=now() where event_id=$1 and status='pending'", [eventId]),
      gateway: {
        claim: () => serviceValue('select public.claim_publication_event() as value'),
        prepare: (...args) => serviceValue('select public.prepare_publication_event($1,$2,$3) as value', args),
        finish: (...args) => serviceValue('select public.finish_publication_event($1,$2,$3) as value', args),
      },
    };
  } catch (error) {
    await close();
    throw error;
  }
}
