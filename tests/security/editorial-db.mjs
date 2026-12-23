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
      // Seed recorded diagnostics through the same validation boundary used by the worker.
      const retryAt = new Date(Date.now() + 60_000).toISOString();
      await db.query("update public.jobs set status='queued', attempts=1, available_at=$2 where id=$1", [job,retryAt]);
      for (let i = 0; i < 21; i++) {
        const result = await db.query('select public.record_operational_diagnostic($1) as recorded', [JSON.stringify({
          diagnosticId: randomUUID(), runId: randomUUID(), jobId: job, workflow: 'review', stage: 'review.gemini',
          outcome: i === 20 ? 'retry' : 'failed',
          code: i === 20 ? 'PROVIDER_RATE_LIMITED' : 'PROVIDER_UNAVAILABLE',
          durationMs: i + 10, ...(i === 20 ? { attempt: 1, nextRetryAt: retryAt } : {}),
        })]);
        if (!result.rows[0]?.recorded) throw new Error('Diagnostic fixture rejected');
      }
      const publicationDiag = await db.query('select public.record_operational_diagnostic($1) as recorded', [JSON.stringify({
        diagnosticId: randomUUID(), runId: randomUUID(), revisionId: article.id,
        workflow: 'publication', stage: 'publication.validate', outcome: 'blocked', code: 'REVIEW_ACTIVE',
      })]);
      if (!publicationDiag.rows[0]?.recorded) throw new Error('Publication diagnostic fixture rejected');
      await db.query("update public.jobs set status='succeeded', attempts=0 where id=$1", [job]);
      await db.query("update public.site_settings set linkedin_url='https://www.linkedin.com/in/fixture/' where singleton");
    }
    return {
      close: () => db.close(),
      async seedAmbiguousRemoval() {
        const [id, revision, pub] = Array.from({ length: 3 }, () => randomUUID());
        const now = new Date().toISOString();
        const hash = 'a'.repeat(64);
        await db.query("insert into public.articles(id,owner_id,source_locale,archived_at,deleted_at) values ($1,$2,'pt',$3,$3)",[id,ownerId,now]);
        await db.query("insert into public.article_revisions(id,article_id,locale,title,slug,body,hash) values ($1,$2,'pt','Confirmação por envio','removal-fixture','Fixture',$3)",[revision,id,hash]);
        await db.query("insert into public.article_heads(article_id,locale,revision_id) values ($1,'pt',$2)",[id,revision]);
        await db.query("insert into public.publications(id,article_id,revision_id,locale,title,slug,body,tags,hash,withdrawn_at) values ($1,$2,$3,'pt','Confirmação por envio','removal-fixture','Fixture','{}',$4,$5)",[pub,id,revision,hash,now]);
        await db.query("insert into public.article_removals(article_id,owner_id,intent,through_version,next_check) values ($1,$2,'delete',2,clock_timestamp()+interval '5 minutes')",[id,ownerId]);
        for (const version of [1,2]) {
          const event = randomUUID();
          await db.query("insert into public.publication_outbox(event_id,article_id,publication_id,revision_id,publication_version,published_at,slug,snapshot,invalidated_at) values ($1,$2,$3,$4,$5,clock_timestamp(),'removal-fixture','{}',clock_timestamp())",[event,id,pub,revision,version]);
          await db.query(`insert into public.buffer_destinations(event_id,owner_id,account_id,organization_id,channel_id,service,channel_name,generation,mode,requires_approval,status,preview_text,preview_hash,arm_token,armed_at,provider_post_id,provider_status,removal_result,removal_checked_at)
            values ($1,$2,'fixture-account','fixture-org','fixture-x','twitter','X de teste',1,'draft',false,'scheduled','Fixture',$3,gen_random_uuid(),clock_timestamp(),$4,'scheduled','needs_verification',clock_timestamp())`,[event,ownerId,hash,'fixture-receipt-'+version]);
        }
        return id;
      },
      async completeEditorialDraft(articleId, editorialCounts) {
        const result = await db.query(`select j.id,j.revision_id from public.jobs j join public.article_heads h on h.revision_id=j.revision_id
          where h.article_id=$1 and j.review_scope='editorial' and j.status='queued'`, [articleId]);
        if (result.rows.length !== 1) throw new Error('Expected a queued editorial-only review');
        const { id, revision_id: revisionId } = result.rows[0];
        await db.query(`update public.jobs set status='succeeded',checkpoint=$2 where id=$1`,
          [id, JSON.stringify({ version: 2, nextPhase: 'done', editorialStatus: 'completed', factualStatus: 'not_started', calls: [], ...(editorialCounts ? { editorialCounts } : {}) })]);
        if (editorialCounts?.accepted === 0) return;
        await db.query(`insert into public.review_findings(job_id,revision_id,quote,suggestion,status,category,phase,editorial_category,outcome,explanation,evidence)
          values($1,$2,'Primeira frase.','Frase inicial.','inconclusive','opinion','editorial','clarity','suggestion','Clarificar.','[]'),
          ($1,$2,'Segunda frase.','Última frase.','inconclusive','opinion','editorial','repetition','suggestion','Evitar a repetição.','[]')`, [id, revisionId]);
      },
      async completeFactual(articleId) {
        const result = await db.query(`update public.jobs j set status='succeeded',
          checkpoint='{"version":2,"nextPhase":"done","factualStatus":"completed","editorialStatus":"not_started","calls":[]}'
          from public.article_heads h where h.article_id=$1 and h.revision_id=j.revision_id
          and j.review_scope='factual' and j.status='queued' returning j.id`, [articleId]);
        if (result.rows.length !== 1) throw new Error('Expected a queued factual review');
      },
      async getFactualJob(articleId) {
        const { rows } = await db.query(`select r.body,j.payload from public.jobs j join public.article_revisions r on r.id=j.revision_id
          where r.article_id=$1 and j.review_scope='factual' order by j.review_generation desc limit 1`, [articleId]);
        return rows[0] ?? null;
      },
      async setBufferMode(mode) {
        await db.query(`insert into public.buffer_settings(owner_id,enabled,mode,account_id,organization_id,generation)
          values($1,true,$2,'fixture-account','fixture-org',1)
          on conflict(owner_id) do update set enabled=true,mode=excluded.mode,account_id='fixture-account',
            organization_id='fixture-org',generation=buffer_settings.generation+1`, [ownerId,mode]);
        await db.query(`insert into public.buffer_channels(owner_id,channel_id,service,name,health,can_publish,can_read,checked_at,selected)
          values($1,'fixture-x','twitter','X de teste','healthy',true,true,now(),true) on conflict(owner_id,channel_id) do nothing`, [ownerId]);
      },
      async rejectDistribution() {
        if (!article) throw new Error('Article fixture required');
        const rejected = await db.query(`update public.buffer_destinations d set status='error', error_code='PROVIDER_REJECTED',
          arm_token=gen_random_uuid(), armed_at=clock_timestamp(), attempts=1
          from public.publication_outbox o where o.event_id=d.event_id and o.article_id=$1
            and d.status='ready' and d.approved_at is not null and public.publication_event_is_current(o.event_id)
          returning d.event_id, d.destination_id`, [article.article_id]);
        for (const row of rejected.rows) {
          const diagnostic = await db.query('select public.record_operational_diagnostic($1) as recorded', [JSON.stringify({
            diagnosticId: randomUUID(), runId: randomUUID(), eventId: row.event_id, destinationId: row.destination_id,
            workflow: 'distribution', stage: 'distribution.buffer', outcome: 'failed', code: 'PROVIDER_REJECTED',
          })]);
          if (!diagnostic.rows[0]?.recorded) throw new Error('Distribution diagnostic fixture rejected');
        }
      },
      async generateDistributionPreview(canonicalOrigin) {
        if (!article) throw new Error('Article fixture required');
        // This suite shares a loopback database. Other scenarios may leave
        // queued work intentionally; keep the production priority rule, while
        // holding those unrelated queued jobs for the duration of this claim.
        const claim = await db.transaction(async (tx) => {
          const { rows: held } = await tx.query(`select j.id, j.available_at::text as available_at
            from public.jobs j left join public.article_revisions r on r.id=j.revision_id
            left join public.publication_outbox o on o.event_id=j.publication_event_id
            where j.kind in ('review','distribution_preview') and j.status='queued'
            and coalesce(o.article_id,r.article_id) is distinct from $1`, [article.article_id]);
          await tx.query(`update public.jobs set available_at='infinity' where id=any($1::uuid[])`,
            [held.map(job => job.id)]);
          const { rows } = await tx.query('select public.claim_buffer_preview() as result');
          for (const job of held) {
            await tx.query('update public.jobs set available_at=$2 where id=$1', [job.id, job.available_at]);
          }
          const result = rows[0]?.result;
          if (result?.event?.articleId !== article.article_id || result.channels?.length !== 1) {
            throw new Error('Expected a preview job with one test channel');
          }
          return result;
        });
        const fields = { hook: 'Gancho do artigo', summary: 'Este texto explica o fluxo de revisão.' };
        const channelId = claim.channels[0].channelId;
        const copy = [fields.hook, fields.summary, 'Veja o post completo em:\n' + canonicalOrigin + '/pt/artigos/' + claim.slug].join('\n\n');
        const { rows: hashes } = await db.query(`select public.buffer_preview_hash(d,$3) as hash
          from public.buffer_destinations d where event_id=$1 and channel_id=$2`, [claim.event.eventId, channelId, copy]);
        const result = await db.query('select public.finish_buffer_preview($1,$2,$3,null,false,null,null,null) as saved',
          [claim.job.id, claim.job.lease_token, JSON.stringify([{ channelId, fields, text: copy, previewHash: hashes[0].hash }])]);
        if (!result.rows[0]?.saved) throw new Error('Fixture preview job did not finish');
      },
      async failDistributionPreview() {
        if (!article) throw new Error('Article fixture required');
        const events = await db.query(`select event_id from public.publication_outbox
          where article_id=$1 and public.publication_event_is_current(event_id)`, [article.article_id]);
        if (events.rows.length !== 1) throw new Error('A current fixture publication is required.');
        const eventId = events.rows[0].event_id;
        await db.query(`update public.buffer_destinations set status='error',error_code='INVALID_PREVIEW'
          where event_id=$1 and channel_id='fixture-x' and status in ('pending','error')
            and armed_at is null and provider_post_id is null`, [eventId]);
        await db.query(`update public.jobs set status='failed',error_code='INVALID_PREVIEW'
          where publication_event_id=$1 and kind='distribution_preview'`, [eventId]);
      },
      async distributionSnapshot() {
        if (!article) throw new Error('Article fixture required');
        const events = await db.query(`select event_id,publication_version from public.publication_outbox
          where article_id=$1 and public.publication_event_is_current(event_id)`, [article.article_id]);
        const destinations = events.rows.length ? await db.query(`select channel_id,status,error_code,preview_version,
          preview_hash,approved_at,armed_at,provider_post_id from public.buffer_destinations where event_id=$1 order by channel_id`,
        [events.rows[0].event_id]) : { rows: [] };
        const total = await db.query('select count(*)::int as count from public.publication_outbox where article_id=$1', [article.article_id]);
        return { eventCount: total.rows[0].count, destinations: destinations.rows };
      },
      async setReviewReadFailure(failed) {
        if (!article) throw new Error('Article fixture required');
        await db.query(`update public.jobs set status=$2, error_code=$3
          where revision_id=$1 and kind='review' and review_generation=1`,
        [article.id, failed ? 'failed' : 'succeeded', failed ? 'REVISION_READ_FAILED' : null]);
      },
      async query(role, sql, params = []) {
        if (!['owner', 'other', 'anonymous', 'service'].includes(role)) throw new Error('Invalid editorial fixture role');
        return db.transaction(async (tx) => {
          await tx.exec(role === 'service' ? 'set local role service_role' : role === 'anonymous' ? 'set local role anon' : 'set local role authenticated');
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
  if (method === 'GET' && path === '/rest/v1/site_interface_language') {
    return db.query(role, 'select locale from public.site_interface_language where singleton');
  }
  if (method === 'GET' && path === '/rest/v1/site_settings') {
    return db.query(role, 'select * from public.site_settings where singleton');
  }
  if (method === 'GET' && path === '/rest/v1/resume_release') {
    return db.query(role, 'select content,source_locale,canonical_only,published_at from public.resume_release where singleton and withdrawn_at is null');
  }
  if (method !== 'POST') return undefined;
  const contracts = {
    '/rest/v1/rpc/owner_operational_metrics': ['select public.owner_operational_metrics($1) as value', [args?.p_window]],
    '/rest/v1/rpc/owner_operational_diagnostics': [
      'select public.owner_operational_diagnostics($1,$2,$3,$4,$5,$6,$7) as value',
      [args?.p_article_id,args?.p_event_id,args?.p_before_at,args?.p_before_id,args?.p_limit,args?.p_workflow,args?.p_channel_id]],
    '/rest/v1/rpc/set_site_interface_locale': ['select public.set_site_interface_locale($1,$2) as value',
      [args?.p_expected, args?.p_locale]],
    '/rest/v1/rpc/read_settings_section_v6': ['select public.read_settings_section_v6($1) as value', [args?.p_section]],
    '/rest/v1/rpc/save_settings_section_v6': ['select public.save_settings_section_v6($1,$2,$3,$4) as value',
      [args?.p_section, args?.p_expected_revision, args?.p_content, args?.p_shared]],
    '/rest/v1/rpc/read_settings_section_v5': ['select public.read_settings_section_v5($1) as value', [args?.p_section]],
    '/rest/v1/rpc/save_settings_section_v5': ['select public.save_settings_section_v5($1,$2,$3,$4) as value',
      [args?.p_section, args?.p_expected_revision, args?.p_content, args?.p_shared]],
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
    if (path === '/rest/v1/article_working_drafts') return db.query(role, 'select * from public.article_working_drafts where article_id=$1', [eq('article_id')]);
    if (path === '/rest/v1/article_revisions') {
      return eq('id') ? db.query(role, 'select * from public.article_revisions where id=$1', [eq('id')])
        : db.query(role, 'select * from public.article_revisions where article_id=$1 order by created_at desc', [eq('article_id')]);
    }
    if (path === '/rest/v1/articles' && eq('id')) return db.query(role, 'select * from public.articles where id=$1 and (not $2::boolean or deleted_at is null)', [eq('id'),params.get('deleted_at')==='is.null']);
    if (path === '/rest/v1/articles') return db.query(role, `select a.*,
      coalesce((select jsonb_agg(jsonb_build_object('locale', h.locale, 'article_revisions', jsonb_build_object('title',r.title)))
        from public.article_heads h join public.article_revisions r on r.id=h.revision_id where h.article_id=a.id), '[]'::jsonb) as article_heads,
      (select jsonb_build_object('title', w.title, 'saved_at', w.saved_at) from public.article_working_drafts w where w.article_id=a.id) as article_working_drafts
      from public.articles a where a.deleted_at is null order by a.updated_at desc`);
    if (path === '/rest/v1/article_heads') return db.query(role, `select h.*,to_jsonb(r) as revision from public.article_heads h
      join public.article_revisions r on r.id=h.revision_id where h.article_id=$1 and h.locale=$2`, [eq('article_id'),eq('locale')]);
    if (path === '/rest/v1/publications') return db.query(role, `select * from public.publications where
      ($1::uuid is null or article_id=$1) and ($2::text is null or slug=$2) and ($3::text is null or locale=$3)
      and ($4::boolean is false or withdrawn_at is null)`, [eq('article_id'),eq('slug'),eq('locale'),params.get('withdrawn_at')==='is.null']);
    if (path === '/rest/v1/jobs' && eq('id') && eq('revision_id') && eq('owner_id') && eq('kind')) {
      return db.query(role, 'select id,revision_id,payload,checkpoint from public.jobs where id=$1 and revision_id=$2 and owner_id=$3 and kind=$4',
        [eq('id'),eq('revision_id'),eq('owner_id'),eq('kind')]);
    }
    if (path === '/rest/v1/jobs' && eq('revision_id')) return db.query(role, `select * from public.jobs where revision_id=$1
      and kind='review' and (not $2::boolean or review_scope in ('full','editorial'))
      order by review_generation desc limit 1`, [eq('revision_id'), params.has('review_scope')]);
    if (path === '/rest/v1/review_findings' && eq('revision_id')) return db.query(role, `select *,editorial_category as "editorialCategory",job_id as "jobId"
      from public.review_findings where revision_id=$1 and ($2::uuid is null or job_id=$2)
      and ($3::uuid[] is null or id=any($3)) and ($4::uuid[] is null or job_id is null or job_id<>all($4))
      and ($6::text is null or phase=$6)
      order by created_at ${params.get('order')?.startsWith('created_at.desc') ? 'desc' : 'asc'},id limit $5`,
      [eq('revision_id'),eq('job_id'),params.get('id')?.slice(4,-1).split(',') ?? null,
        /job_id\.(?:neq\.|not\.in\()([0-9a-f,-]+)\b/.exec(params.get('or') ?? '')?.[1]?.split(',') ?? null, params.get('limit') ?? null, eq('phase')]);
  }
  if (method !== 'POST') return undefined;
  const contracts = {
    enqueue_job: ['select public.enqueue_job($1,$2,$3) as value', ['kind','revision_id','payload']],
    enqueue_scoped_review: ['select public.enqueue_scoped_review($1,$2,$3) as value',['revision_id','phase','payload']],
    owner_previous_review_results: ['select public.owner_previous_review_results($1) as value',['revision_id']],
    save_checkpoint_editorial_undo: ['select public.save_checkpoint_editorial_undo($1,$2,$3,$4,$5) as value',
      ['revision_id','job_id','expected_token','body','review']],
    finish_editorial_with_facts: ['select public.finish_editorial_with_facts($1,$2,$3,$4,$5) as value',
      ['revision_id','job_id','body','hash','review']],
    save_editorial_working_draft: ['select public.save_editorial_working_draft($1,$2,$3,$4,$5) as value',
      ['revision_id','job_id','expected_token','body','review']],
    cancel_job: ['select public.cancel_job($1) as value',['job_id']],
    apply_editorial_suggestions: ['select public.apply_editorial_suggestions($1,$2,$3,$4,$5) as value',
      ['revision_id','expected_hash','finding_ids','new_body','new_hash']],
    apply_review_suggestions: ['select public.apply_review_suggestions($1,$2,$3,$4,$5) as value',
      ['revision_id','expected_hash','finding_ids','new_body','new_hash']],
    recheck_review_claim: ['select public.recheck_review_claim($1,$2) as value',['revision_id','finding_id']],
    owner_applied_review_edits: ['select public.owner_applied_review_edits($1) as value',['revision_id']],
    owner_review_coverage_input: ['select public.owner_review_coverage_input($1) as value',['revision_id']],
    owner_review_coverage: ['select public.owner_review_coverage($1) as value',['revision_id']],
    cache_review_visible_text: ['select public.cache_review_visible_text($1) as value',['snapshots']],
    owner_review_attempts: ['select public.owner_review_attempts($1) as value',['revision_id']],
    retry_review_phase: ['select public.retry_review_phase($1,$2,$3) as value',['revision_id','phase','expected_generation']],
    owner_review_continuity: ['select public.owner_review_continuity($1) as value',['revision_id']],
    owner_publication_lifecycle: ['select public.owner_publication_lifecycle($1) as value',['article_id']],
    owner_publication_requirements: ['select public.owner_publication_requirements($1) as value',['revision_id']],
    owner_publication_effects: ['select public.owner_publication_effects($1,$2,$3) as value',['owner_id','article_id','runtime_mode']],
    attest_publication_effects: ['select public.attest_publication_effects($1,$2,$3,$4) as value',
      ['owner_id','revision_id','expected_effects_token','runtime_mode']],
    approve_and_publish_review_v5: ['select public.approve_and_publish_review_v5($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) as value',
      ['revision_id','expected_hash','acknowledged_finding_ids','expected_review_job_id','expected_review_status','expected_lifecycle_token',
        'acknowledged_gap','expected_requirements_token','expected_effects_token','effects_attestation']],
    request_article_removal: ['select public.request_article_removal($1,$2) as value',['article_id','intent']],
    owner_article_removal: ['select public.owner_article_removal($1) as value',['article_id']],
    restore_archived_article: ['select public.restore_archived_article($1) as value',['article_id']],
    confirm_buffer_removal_absence: ['select public.confirm_buffer_removal_absence($1,$2,$3) as value',['article_id','destination_id','post_id']],
    retry_article_removal: ['select public.retry_article_removal($1) as value',['article_id']],
    claim_job: ['select public.claim_job() as value',[]],
    recover_buffer_work: ['select public.recover_buffer_work() as value',[]],
    buffer_work_due: ['select public.buffer_work_due() as value',[]],
    claim_article_removal: ['select public.claim_article_removal() as value',[]],
    finish_article_removal: ['select public.finish_article_removal($1,$2,$3,$4,$5) as value',['article_id','token','destination_id','post_id','result']],
    owner_studio_archived_index: [`select coalesce(jsonb_agg(to_jsonb(x)),'[]'::jsonb) as value from public.owner_studio_archived_index() x`,[]],
    soft_delete_article: ['select public.soft_delete_article($1) as value',['article_id']],
    unpublish_article: ['select public.unpublish_article($1,$2) as value',['article_id','locale']],
    owner_article_distribution: ['select public.owner_article_distribution($1) as value',['article_id']],
    owner_studio_article_index: ['select coalesce(jsonb_agg(to_jsonb(x)),\'[]\'::jsonb) as value from public.owner_studio_article_index() x', []],
    owner_buffer_settings: ['select public.owner_buffer_settings() as value', []],
    buffer_preview_edit_context: ['select public.buffer_preview_edit_context($1,$2,$3) as value',
      ['owner_id','event_id','channel_id']],
    save_buffer_preview: ['select public.save_buffer_preview($1,$2,$3,$4,$5,$6,$7,$8) as value',
      ['owner_id','event_id','channel_id','expected_version','mode','fields','canonical_url','text']],
    owner_approve_buffer_preview: ['select public.owner_approve_buffer_preview($1,$2,$3,$4) as value',
      ['event_id','channel_id','preview_hash','version']],
    save_working_article: ['select public.save_working_article($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) as value',
      ['article_id','locale','title','slug','body','tags','hash','expected_head_id','expected_token','checkpoint']],
    save_article_revision_v2: ['select public.save_article_revision_v2($1,$2,$3,$4,$5,$6,$7,$8,$9) as value',
      ['article_id','locale','title','slug','body','tags','hash','source_revision_id','expected_head_id']],
  };
  const contract = contracts[path.split('/').at(-1)];
  if (!contract) return undefined;
  const [sql, keys] = contract;
  const [row] = await db.query(role, sql, keys.map(key => key === 'snapshots' ? JSON.stringify(args.p_snapshots)
    : key === 'fields' || key === 'review' ? JSON.stringify(args['p_' + key]) : args['p_' + key] ?? null));
  return row.value ?? null;
}
