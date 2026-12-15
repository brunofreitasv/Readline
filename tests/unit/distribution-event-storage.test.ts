import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { expect, it } from 'vitest';
import { parsePublicationEvent } from '@/features/distribution/event-schema';
import published from '../../automation/n8n/fixtures/article-published.json';

it('accepts the exact approved snapshot returned by the owner publication RPC', async () => {
  const db = new PGlite();
  const owner = '00000000-0000-4000-8000-000000000009';
  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create role service_role bypassrls;
      create schema auth;
      create function auth.uid() returns uuid language sql stable as
        $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
      grant usage on schema auth to anon, authenticated, service_role;
      alter default privileges in schema public grant all on tables to service_role;
    `);
    // Pin this compatibility regression to the last pre-outbox schema.
    for (const file of readdirSync('supabase/migrations').filter((file) =>
      /^00[0-2][0-9]_.*\.sql$/.test(file) && file.slice(0, 4) <= '0025').sort()) {
      await db.exec(readFileSync('supabase/migrations/' + file, 'utf8'));
    }
    await db.query('insert into public.owners(user_id) values ($1)', [owner]);
    await db.exec(`set role authenticated; set "request.jwt.claim.sub" = '${owner}'`);
    const title = '🌱'.repeat(1_000);
    const bodyMarkdown = '🌿'.repeat(100_000);
    const tags = ['', ' ', 'first\nsecond'];
    const contentHash = 'b1'.repeat(32);
    await expect(db.query(
      "select public.save_article_revision_v2(null,'pt',$1,'Not--Normalized',$2,$3::text[],$4,null,null) as id",
      [title, bodyMarkdown, tags, contentHash],
    )).rejects.toMatchObject({ constraint: 'article_valid_slug' });
    const { rows: [revision] } = await db.query<{ id: string }>(
      "select public.save_article_revision_v2(null,'pt',$1,'jardim',$2,$3::text[],$4,null,null) as id",
      [title, bodyMarkdown, tags, contentHash],
    );
    const { rows: [release] } = await db.query<{ id: string }>(
      'select public.approve_and_publish($1,$2) as id', [revision.id, contentHash],
    );
    const { rows: [row] } = await db.query<{ payload: object }>(`
      select jsonb_build_object('articleId', article_id, 'revisionId', revision_id,
        'publicationId', id, 'publishedAt', published_at, 'contentHash', hash,
        'locale', locale, 'title', title, 'bodyMarkdown', body, 'tags', tags,
        'canonicalUrl', 'https://public.example/pt/artigos/' || slug) as payload
      from public.publications where id = $1 and withdrawn_at is null
    `, [release.id]);
    const envelope = { ...published, ...row.payload };
    const event = parsePublicationEvent(envelope, 'https://public.example');
    expect(event).toEqual(envelope);
    expect(event).toMatchObject({ title, bodyMarkdown, tags, contentHash });
  } finally {
    await db.close();
  }
}, 30_000);
