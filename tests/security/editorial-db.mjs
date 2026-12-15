import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

// The HTTP adapter intentionally implements only the exact endpoints needed
// for this browser contract. Mutations use the actual migrated SQL, not a JS
// reimplementation of the editor. This is not real PostgREST/Auth.
export async function startEditorialDb(ownerId, otherId, article = null) {
  const db = new PGlite();
  const migrations = readdirSync('supabase/migrations').filter((file) => file.endsWith('.sql')).sort();
  try {
    await db.exec(`
      create role anon; create role authenticated; create role service_role bypassrls;
      create schema auth;
      create function auth.uid() returns uuid language sql stable as $uid$
        select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
      $uid$;
      grant usage on schema auth to anon, authenticated, service_role;
      alter default privileges in schema public grant all on tables to service_role;
    `);
    for (const file of migrations) {
      if (file.startsWith('0022_')) {
        await db.query('insert into public.owners(user_id) values($1)', [ownerId]);
        await db.exec(`
          insert into public.site_settings(singleton,title_pt,title_en,bio_pt,bio_en,slogan_pt,slogan_en)
          values(true,'Perfil público de teste','Legacy English title','Bio publicada PT','Legacy EN bio','Slogan público PT','Old slogan EN');
          update public.resume_draft set content=jsonb_build_object(
            'pt',jsonb_build_object('summary','Currículo antigo PT','experience','[]'::jsonb,'education','[]'::jsonb,'skills','[]'::jsonb),
            'en',jsonb_build_object('summary','Original English CV','experience','[]'::jsonb,'education','[]'::jsonb,'skills','[]'::jsonb)
          ), source_locale='en' where singleton;
        `);
      }
      await db.exec(readFileSync('supabase/migrations/' + file, 'utf8'));
    }
    if (article) {
      const body = 'Primeira frase. Segunda frase. A informação não tem fonte suficiente.';
      const hash = createHash('sha256').update(JSON.stringify({ articleId: article.article_id, locale: article.locale,
        title: article.title, slug: article.slug, body, tags: article.tags, sourceRevisionId: null })).digest('hex');
      await db.query('insert into public.articles(id, owner_id) values($1,$2)', [article.article_id, ownerId]);
      await db.query(`insert into public.article_revisions(id,article_id,locale,title,slug,body,tags,hash)
        values($1,$2,$3,$4,$5,$6,$7,$8)`, [article.id,article.article_id,article.locale,article.title,article.slug,body,article.tags,hash]);
      await db.query("insert into public.article_heads(article_id,locale,revision_id) values($1,'pt',$2)", [article.article_id,article.id]);
      const job = randomUUID();
      await db.query(`insert into public.jobs(id,owner_id,revision_id,kind,status,review_generation,checkpoint)
        values($1,$2,$3,'review','succeeded',1,$4)`, [job,ownerId,article.id,JSON.stringify({
          version: 2, nextPhase: 'done', editorialStatus: 'completed', factualStatus: 'completed', calls: [],
        })]);
      await db.query(`insert into public.review_findings(job_id,revision_id,quote,suggestion,status,category,phase,editorial_category,outcome,explanation,evidence)
        values($1,$2,'Primeira frase.','Primeira edição.','inconclusive','opinion','editorial','clarity','suggestion','Clarificar o texto.','[]'),
        ($1,$2,'Segunda frase.','','inconclusive','opinion','editorial','repetition','suggestion','Remover repetição.','[]'),
        ($1,$2,'A informação não tem fonte suficiente.',null,'inconclusive','fact','factual',null,'insufficient','O trecho não cobre toda a afirmação.',$3)`,
        [job,article.id,JSON.stringify([{ title: 'Fonte sintética', url: 'https://example.test/source', relation: 'qualifies',
          provenance: 'tavily_snippet', consultedAt: '2026-01-01T00:00:00.000Z', excerpt: 'Um trecho literal de uma resposta de busca.' }])]);
      await db.query("update public.site_settings set linkedin_url='https://www.linkedin.com/in/fixture/' where singleton");
    }
    return {
      close: () => db.close(),
      async outbox(operation, arguments_) {
        const calls = {
          claim: 'select public.claim_publication_event() as value',
          prepare: 'select public.prepare_publication_event($1,$2,$3) as value',
          finish: 'select public.finish_publication_event($1,$2,$3) as value',
          current: 'select public.publication_event_is_current($1) as value',
        };
        if (!Object.hasOwn(calls, operation)) throw Error('Unknown fixture outbox operation');
        return db.transaction(async tx => {
          await tx.exec('set local role service_role');
          return (await tx.query(calls[operation], arguments_)).rows[0].value;
        });
      },
      async finishDelivery(outcome) {
        return db.transaction(async (tx) => {
          await tx.exec('set local role service_role');
          const claim = (await tx.query('select public.claim_publication_event() as value')).rows[0].value;
          if (!claim) throw Error('No eligible fixture publication');
          const { event: { eventId }, leaseToken, slug } = claim;
          const canonical = 'https://example.test/pt/artigos/' + slug;
          const prepared = (await tx.query('select public.prepare_publication_event($1,$2,$3) as value',
            [eventId, leaseToken, canonical])).rows[0].value;
          if (!prepared) throw Error('Could not prepare fixture publication');
          const finished = (await tx.query('select public.finish_publication_event($1,$2,$3) as value',
            [eventId, leaseToken, outcome])).rows[0].value;
          if (!finished) throw Error('Could not finish fixture publication');
          return eventId;
        });
      },
      async query(role, sql, params = []) {
        if (!['owner', 'other', 'anonymous'].includes(role)) throw new Error('Invalid editorial fixture role');
        return db.transaction(async (tx) => {
          await tx.exec(role === 'anonymous' ? 'set local role anon' : 'set local role authenticated');
          await tx.query("select set_config('request.jwt.claim.sub',$1,true)", [
            role === 'owner' ? ownerId : role === 'other' ? otherId : '',
          ]);
          return (await tx.query(sql, params)).rows;
        });
      },
    };
  } catch (error) {
    await db.close();
    throw error;
  }
}

export async function editorialEndpoint(db, role, method, path, args) {
  if (method === 'GET' && path === '/rest/v1/site_settings') {
    return db.query(role, 'select * from public.site_settings where singleton');
  }
  if (method === 'GET' && path === '/rest/v1/resume_release') {
    return db.query(role, 'select content,source_locale,canonical_only,published_at from public.resume_release where singleton and withdrawn_at is null');
  }
  if (method !== 'POST') return undefined;
  const contracts = {
    '/rest/v1/rpc/read_settings_section_v4': ['select public.read_settings_section_v4($1) as value', [args?.p_section]],
    '/rest/v1/rpc/read_settings_recovery_v4': ['select public.read_settings_recovery_v4($1) as value', [args?.p_section]],
    '/rest/v1/rpc/save_settings_section_v4': ['select public.save_settings_section_v4($1,$2,$3,$4) as value',
      [args?.p_section, args?.p_expected_revision, args?.p_content, args?.p_shared]],
    '/rest/v1/rpc/change_resume_v4': ['select public.change_resume_v4($1,$2,$3,$4) as value',
      [args?.p_action, args?.p_revision, args?.p_content, args?.p_release_published_at]],
  };
  const contract = contracts[path];
  if (!contract) return undefined;
  const [sql, parameters] = contract;
  const [row] = await db.query(role, sql, parameters.map((value) => value ?? null));
  return row.value;
}

export async function editorialArticleEndpoint(db, role, method, url, args) {
  const path = url.pathname;
  const params = url.searchParams;
  const eq = field => params.get(field)?.replace(/^eq\./, '') ?? null;
  if (method === 'GET') {
    if (path === '/rest/v1/article_revisions') {
      return eq('id') ? db.query(role, 'select * from public.article_revisions where id=$1', [eq('id')])
        : db.query(role, 'select * from public.article_revisions where article_id=$1 order by created_at desc', [eq('article_id')]);
    }
    if (path === '/rest/v1/articles' && eq('id')) return db.query(role, 'select * from public.articles where id=$1', [eq('id')]);
    if (path === '/rest/v1/article_heads') return db.query(role, `select h.*,to_jsonb(r) as revision from public.article_heads h
      join public.article_revisions r on r.id=h.revision_id where h.article_id=$1 and h.locale=$2`, [eq('article_id'),eq('locale')]);
    if (path === '/rest/v1/publications') return db.query(role, `select * from public.publications where
      ($1::uuid is null or article_id=$1) and ($2::text is null or slug=$2) and ($3::text is null or locale=$3)
      and ($4::boolean is false or withdrawn_at is null)`, [eq('article_id'),eq('slug'),eq('locale'),params.get('withdrawn_at')==='is.null']);
    if (path === '/rest/v1/jobs' && eq('revision_id')) return db.query(role, `select * from public.jobs where revision_id=$1
      and kind='review' order by review_generation desc limit 1`, [eq('revision_id')]);
    if (path === '/rest/v1/review_findings' && eq('revision_id')) return db.query(role, `select *,editorial_category as "editorialCategory",job_id as "jobId"
      from public.review_findings where revision_id=$1 and ($2::uuid is null or job_id=$2)
      and ($3::uuid[] is null or id=any($3)) and ($4::uuid is null or job_id is distinct from $4)
      order by created_at ${params.get('order')?.startsWith('created_at.desc') ? 'desc' : 'asc'},id limit $5`,
      [eq('revision_id'),eq('job_id'),params.get('id')?.slice(4,-1).split(',') ?? null,
        /job_id\.neq\.([0-9a-f-]{36})/.exec(params.get('or') ?? '')?.[1] ?? null, params.get('limit') ?? null]);
  }
  if (method !== 'POST') return undefined;
  const contracts = {
    enqueue_job: ['select public.enqueue_job($1,$2,$3) as value', ['kind','revision_id','payload']],
    cancel_job: ['select public.cancel_job($1) as value',['job_id']],
    apply_editorial_suggestions: ['select public.apply_editorial_suggestions($1,$2,$3,$4,$5) as value',
      ['revision_id','expected_hash','finding_ids','new_body','new_hash']],
    owner_publication_lifecycle: ['select public.owner_publication_lifecycle($1) as value',['article_id']],
    approve_and_publish_review_v3: ['select public.approve_and_publish_review_v3($1,$2,$3,$4,$5,$6) as value',
      ['revision_id','expected_hash','acknowledged_finding_ids','expected_review_job_id','expected_review_status','expected_lifecycle_token']],
    unpublish_article: ['select public.unpublish_article($1,$2) as value',['article_id','locale']],
    owner_publication_outbox_status: ['select public.owner_publication_outbox_status($1) as value',['article_id']],
    retry_publication_event: ['select public.retry_publication_event($1) as value',['event_id']],
    save_article_revision_v2: ['select public.save_article_revision_v2($1,$2,$3,$4,$5,$6,$7,$8,$9) as value',
      ['article_id','locale','title','slug','body','tags','hash','source_revision_id','expected_head_id']],
  };
  const contract = contracts[path.split('/').at(-1)];
  if (!contract) return undefined;
  const [sql, keys] = contract;
  const [row] = await db.query(role, sql, keys.map(key => args['p_' + key] ?? null));
  return row.value ?? null;
}
