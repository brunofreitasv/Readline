import assert from 'node:assert/strict';

export async function checkRoleBoundaries(db, { owner, other, article, id, hash }) {
  await db.exec('reset role');
  const { rows: tables } = await db.query(`
    select oid, relname, relrowsecurity from pg_class
    where relnamespace = 'public'::regnamespace and relkind = 'r' order by relname
  `);
  assert.ok(tables.length >= 24, 'expected all existing public schema tables');
  for (const table of tables) assert.ok(table.relrowsecurity, `RLS disabled on ${table.relname}`);

  const publicTables = new Set(['publications', 'site_settings', 'resume_release']);
  // These authenticated grants come from migrations 0001–0005 and 0011.
  // They require an RLS result, not an ACL failure masquerading as isolation.
  const authenticatedRead = new Set([
    'owners', 'articles', 'article_revisions', 'article_heads',
    'review_findings', 'publication_approvals', 'jobs', 'ai_usage_reservations',
    'channel_versions', 'channel_version_heads', 'manual_channel_publications', 'resume_draft', 'content_translation_requests', 'settings_drafts',
  ]);
  const privateTables = tables.filter(({ relname }) => !publicTables.has(relname));
  for (const name of authenticatedRead) {
    assert.ok(privateTables.some(({ relname }) => relname === name), `expected private table ${name}`);
  }
  const roleAs = (role, id = '') => db.exec(
    `reset role; set role ${role}; set "request.jwt.claim.sub" = '${id}';`,
  );
  const ownerRpcs = [
    'change_settings_draft(text,text,integer,jsonb,text,uuid,boolean)',
    'change_resume_v2(text,integer,jsonb,text,uuid,boolean)',
    'read_content_translation_preparation(uuid)',
  ];
  const workerRpcs = [
    'check_article_translation_job(uuid,uuid)',
    'confirm_article_pair(uuid,uuid,uuid,text,text)',
    'check_content_translation_job(uuid,uuid)',
    'finish_content_translation_job(uuid,uuid,jsonb)',
  ];
  try {
    for (const [role, identity] of [['anon', ''], ['authenticated', other],
      ['authenticated', owner], ['service_role', '']]) {
      await roleAs(role, identity);
      for (const [rpcs, allowed] of [[ownerRpcs, role === 'authenticated'], [workerRpcs, role === 'service_role']]) {
        for (const rpc of rpcs) {
          const { rows } = await db.query("select has_function_privilege($1, 'EXECUTE') as allowed", ['public.' + rpc]);
          assert.equal(rows[0].allowed, allowed, role + ': ' + rpc);
        }
      }
      if (role !== 'service_role') {
        await assert.rejects(db.query("update public.site_settings set site_title='Unapproved'"), { code: '42501' });
        await assert.rejects(db.query("update public.settings_drafts set reviewed_revision=revision"), { code: '42501' });
        await assert.rejects(db.query("update public.resume_draft set reviewed_source_version=source_version"), { code: '42501' });
      }
    }
    await roleAs('authenticated', owner);
    assert.equal((await db.query("select public.change_settings_draft('identity','status',0)->>'section' as section")).rows[0].section, 'identity');
    assert.equal((await db.query("select public.change_resume_v2('status',0)->>'sourceLocale' as locale")).rows[0].locale, 'pt');
    for (const [role, identity] of [['anon', ''], ['authenticated', other]]) {
      await roleAs(role, identity);
      for (const { oid, relname } of privateTables) {
        const canRead = role === 'authenticated' && authenticatedRead.has(relname);
        const { rows } = await db.query("select has_table_privilege($1::oid, 'SELECT') as allowed", [oid]);
        assert.equal(rows[0].allowed, canRead, `${role}: unexpected SELECT grant on ${relname}`);
        const table = '"' + relname.replaceAll('"', '""') + '"';
        const read = db.query(`select count(*)::int as visible from public.${table}`);
        if (canRead) {
          assert.equal((await read).rows[0].visible, 0, `${role} can read private rows from ${relname}`);
        } else {
          await assert.rejects(read, { code: '42501', message: `permission denied for table ${relname}` },
            `${role} must be denied at the table ACL for ${relname}`);
        }
      }
      assert.deepEqual((await db.query('select locale from public.publications where article_id=$1', [article])).rows, [{ locale: 'en' }],
        `${role} should see only the active English snapshot, not the withdrawn Portuguese snapshot`);
    }

    const attempts = [
      ['write article with an existing owner UUID', 'insert into public.articles(owner_id) values ($1)', [owner]],
      ['write owner identity', 'insert into public.owners(user_id) values ($1)', [other]],
      ['save revision', "select public.save_article_revision_v2(null,'pt','Draft','draft','Body',array[]::text[],$1,null,null)", [hash]],
      ['promote article', "select public.promote_article_source($1,'en',$2,$2,$3)", [article, id, hash]],
      ['soft-delete article', 'select public.soft_delete_article($1)', [article]],
      ['legacy save revision', "select public.save_article_revision(null,'pt','Draft','draft','Body',array[]::text[],$1,null,null)", [hash]],
      ['publish revision', 'select public.approve_and_publish($1,$2)', [id, hash]],
      ['enqueue job', "select public.enqueue_job('translation',$1)", [id]],
      ['read article preparation', 'select public.read_article_preparation($1,$2)', [article,id]],
      ['prepare article', 'select public.prepare_article_translation($1,null)', [id]],
      ['confirm pair', 'select public.confirm_article_pair($1,$2,$2,$3,$3)', [owner,id,hash]],
      ['check translation job', 'select public.check_article_translation_job($1,$1)', [id]],
      ['claim worker job', 'select public.claim_job()', []],
      ['write settings', "select public.change_settings_draft('profile','save_shared',0,'{}'::jsonb)", []],
      ['write résumé', "select public.change_resume_v2('save_source',0,'{}'::jsonb,'pt')", []],
    ];
    for (const [name, sql, params] of attempts) {
      await assert.rejects(db.query(sql, params), { code: '42501' }, name);
    }
    await assert.rejects(db.query('insert into public.articles(owner_id) values ($1)', [other]),
      { code: '42501' }, 'non-owner cannot create an article under an unprovisioned identity');
    await assert.rejects(db.query('update public.articles set updated_at=now() where id=$1 returning id', [article]),
      { code: '42501' }, 'non-owner cannot edit the existing article');
  } finally {
    await db.exec('reset role');
  }
  console.log(`PASS: RLS on ${tables.length} public tables; ${2 * privateTables.length} private-table ACL/RLS checks, 2 published-snapshot reads, 16 non-owner access attempts, 28 RPC grants, 9 direct-write denials, 2 owner status reads`);
}
