import assert from 'node:assert/strict';

export async function checkProfessionalBlog(db, owner, other, article) {
  const impersonate = (id) => db.exec(`set role authenticated; set "request.jwt.claim.sub" = '${id}'`);
  const anonymous = () => db.exec("set role anon; set \"request.jwt.claim.sub\" = ''");
  const archive = async (locale, kind = 'blog', q = '', tag = '', offset = 0, limit = 24) =>
    (await db.query('select public.read_blog_archive($1,$2,$3,$4,$5,$6,true) as value', [locale, kind, q, tag, offset, limit])).rows[0].value;
  const change = async (action, revision, content = null, locale = null) =>
    (await db.query('select public.change_resume_v2($1,$2,$3,$4) as value', [action, revision, content, locale])).rows[0].value;
  const release = async () => (await db.query('select content, published_at, withdrawn_at from public.resume_release')).rows;

  await impersonate(owner);
  const hash = 'c'.repeat(64);
  const save = async (name, slug, tags, publish) => {
    const row = (await db.query("select public.save_article_revision_v2(null,'pt',$1,$2,$3,$4,$5,null,null) as id",
      [name, slug, 'Resumo **público**', tags, hash])).rows[0];
    if (publish) {
      const targetLocale = 'en';
      const articleId = (await db.query('select article_id from public.article_revisions where id=$1', [row.id])).rows[0].article_id;
      const target = (await db.query("select public.save_article_revision_v2($1,$2,'Translation','target','Summary **public**',$5,$3,$4,null) as id",
        [articleId, targetLocale, hash, row.id, tags])).rows[0].id;
      await db.exec("set role service_role; set \"request.jwt.claim.sub\" = ''");
      await db.query('select public.confirm_article_pair($1,$2,$3,$4,$4)', [owner,row.id,target,hash]);
      await impersonate(owner);
      await db.query('select public.approve_and_publish($1,$2)', [row.id, hash]);
    }
  };
  await save('Guia de SQL', 'guia-sql', ['dados'], true);
  await save('Guia 100% real', 'guia-real', ['dados'], true);
  await save('Guia secreto', 'guia-secreto', ['dados'], false);
  await db.exec('set role service_role');
  // Restore a tagged PT counterpart just for the archive lifecycle check.
  await db.query("update public.publications set tags=array[' Projeto '], withdrawn_at=null where article_id=$1 and locale='pt'", [article]);
  await db.query("update public.publications set published_at='2026-01-01Z' where slug in ('guia-sql','guia-real')");
  await anonymous();
  assert.deepEqual((await archive('en', 'projects')).items.map((row) => row.slug), ['titulo']);
  assert.deepEqual((await archive('en')).items, []);
  const matching = await archive('pt', 'blog', 'GUIA', 'dados');
  assert.deepEqual(matching.items.map((row) => row.slug).sort(), ['guia-real', 'guia-sql']);
  assert.ok(matching.items.every((row) => row.summary === 'Resumo público' && !('body' in row)));
  assert.deepEqual((await archive('pt', 'blog', '%', 'dados')).items.map((row) => row.slug), ['guia-real']);
  const page1 = await archive('pt', 'blog', '', 'dados', 0, 1);
  const page2 = await archive('pt', 'blog', '', 'dados', 1, 1);
  assert.equal(page1.hasMore, true);
  assert.equal(page2.hasMore, false);
  assert.deepEqual([page1.items[0].id, page2.items[0].id], matching.items.map((row) => row.id));
  await impersonate(owner);
  await db.query("select public.unpublish_article($1,'pt')", [article]);
  await impersonate(other);
  assert.deepEqual((await archive('en')).items.map((row) => row.slug), ['titulo']);
  assert.deepEqual((await archive('pt', 'projects')).items, []);
  assert.equal((await archive('pt', 'blog', 'secreto')).items.length, 0);

  const empty = { summary: '', experience: [], education: [], skills: [] };
  const content = { pt: { ...empty, summary: 'Primeiro currículo' }, en: { ...empty, summary: 'First résumé' } };
  await assert.rejects(change('save_source', 0, content.pt, 'pt'), /UNAUTHORIZED/);
  assert.deepEqual((await db.query('select * from public.resume_draft')).rows, []);
  await anonymous();
  await assert.rejects(db.query('select * from public.resume_draft'), /permission denied/);
  await assert.rejects(change('save_source', 0, content.pt, 'pt'), /permission denied/);
  assert.deepEqual(await release(), []);

  await impersonate(owner);
  await assert.rejects(change('save_source', 0, { summary: 1 }, 'pt'), /INVALID_RESUME/);
  const partial = { ...content.pt, experience: [{ role: '', organization: 'Fixture', start: '', highlights: [] }] };
  const partialDraft = await change('save_source', 0, partial, 'pt');
  await assert.rejects(change('review', partialDraft.revision), /REVIEW_REQUIRED/);
  const source = await change('save_source', partialDraft.revision, content.pt, 'pt');
  const first = await change('save_target', source.revision, content.en, 'en');
  await assert.rejects(change('publish', first.revision), /REVIEW_REQUIRED/);
  await change('review', first.revision);
  await change('publish', first.revision);
  const published = await release();
  await change('publish', first.revision);
  assert.deepEqual(await release(), published);
  const incomplete = await change('save_source', first.revision, empty, 'pt');
  await assert.rejects(change('publish', 0), /STALE/);
  await assert.rejects(change('review', incomplete.revision), /REVIEW_REQUIRED/);
  const next = await change('save_source', incomplete.revision, { ...empty, summary: 'Atualizado' }, 'pt');
  await assert.rejects(change('publish', next.revision), /REVIEW_REQUIRED/);
  await assert.rejects(change('discard', first.revision), { code: 'PT409', message: 'STALE' });
  await impersonate(other);
  await assert.rejects(change('discard', next.revision), /UNAUTHORIZED/);
  await assert.rejects(change('withdraw', first.revision), /UNAUTHORIZED/);
  assert.deepEqual(await release(), published);
  await impersonate(owner);
  const cleared = await change('discard', next.revision);
  assert.ok(cleared.revision > next.revision);
  assert.deepEqual(cleared.content, { pt: empty, en: empty });
  assert.deepEqual(await release(), published);
  await assert.rejects(change('withdraw', next.revision), /STALE/);
  const withdrawn = (await change('withdraw', first.revision)).release;
  assert.ok(withdrawn.withdrawnAt);
  assert.deepEqual((await change('withdraw', first.revision)).release, withdrawn);
  await assert.rejects(change('publish', first.revision), /WITHDRAWN/);
  await anonymous();
  assert.deepEqual(await release(), []);
}
