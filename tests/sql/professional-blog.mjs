import assert from 'node:assert/strict';

export async function checkProfessionalBlog(db, owner, other, article) {
  const impersonate = (id) => db.exec(`set role authenticated; set "request.jwt.claim.sub" = '${id}'`);
  const anonymous = () => db.exec("set role anon; set \"request.jwt.claim.sub\" = ''");
  const archive = async (locale, kind = 'blog', q = '', tag = '', offset = 0, limit = 24) =>
    (await db.query('select public.read_blog_archive($1,$2,$3,$4,$5,$6,true) as value', [locale, kind, q, tag, offset, limit])).rows[0].value;
  const change = async (action, revision, content = null) =>
    (await db.query('select public.change_resume($1,$2,$3) as value', [action, revision, content])).rows[0].value;
  const release = async () => (await db.query('select content, published_at, withdrawn_at from public.resume_release')).rows;

  await impersonate(owner);
  const identity = {
    site_title: 'Linha Editorial', browser_title: 'Engineering Notes',
    slogan_pt: 'Construindo com IA', slogan_en: 'Building with AI',
  };
  // Identity can create the singleton first; profile partial writes preserve it.
  await db.query('insert into public.site_settings (singleton,site_title,browser_title,slogan_pt,slogan_en) values (true,$1,$2,$3,$4)',
    [identity.site_title, identity.browser_title, identity.slogan_pt, identity.slogan_en]);
  await db.query("update public.site_settings set title_pt='Perfil', title_en='Profile' where singleton");
  assert.deepEqual((await db.query('select site_title,browser_title,slogan_pt,slogan_en from public.site_settings')).rows[0], identity);
  await anonymous();
  await assert.rejects(db.query("update public.site_settings set site_title='Anonymous'"), /permission denied/);
  await impersonate(other);
  await db.query("update public.site_settings set site_title='Other'");
  assert.equal((await db.query('select site_title from public.site_settings')).rows[0].site_title, identity.site_title);
  await db.exec('set role service_role');
  await db.query('delete from public.site_settings');
  await impersonate(owner);
  // The existing profile form can create the singleton first; identity writes preserve profile fields.
  await db.query("insert into public.site_settings (singleton,title_pt,title_en) values (true,'Perfil','Profile')");
  assert.deepEqual((await db.query('select site_title,browser_title,slogan_pt,slogan_en from public.site_settings')).rows[0], {
    site_title: 'readline', browser_title: 'Readline', slogan_pt: 'Engenharia na fronteira.', slogan_en: 'Engineering at the frontier.',
  });
  await db.query('update public.site_settings set site_title=$1,browser_title=$2,slogan_pt=$3,slogan_en=$4 where singleton',
    [identity.site_title, identity.browser_title, identity.slogan_pt, identity.slogan_en]);
  assert.deepEqual((await db.query('select title_pt,title_en,site_title,browser_title,slogan_pt,slogan_en from public.site_settings')).rows[0], {
    title_pt: 'Perfil', title_en: 'Profile', ...identity,
  });

  const hash = 'c'.repeat(64);
  const save = async (name, slug, tags, publish) => {
    const row = (await db.query("select public.save_article_revision(null,'pt',$1,$2,$3,$4,$5,null,null) as id",
      [name, slug, 'Resumo **público**', tags, hash])).rows[0];
    if (publish) await db.query('select public.approve_and_publish($1,$2)', [row.id, hash]);
  };
  await save('Guia de SQL', 'guia-sql', ['dados'], true);
  await save('Guia 100% real', 'guia-real', ['dados'], true);
  await save('Guia secreto', 'guia-secreto', ['dados'], false);
  await db.exec('set role service_role');
  // Restore a tagged PT counterpart just for the archive lifecycle check.
  await db.query("update public.publications set tags=array[' Projeto '], withdrawn_at=null where article_id=$1 and locale='pt'", [article]);
  await db.query("update public.publications set published_at='2026-01-01Z' where slug in ('guia-sql','guia-real')");
  await anonymous();
  assert.deepEqual((await archive('en', 'projects')).items.map((row) => row.slug), ['title']);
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
  assert.deepEqual((await archive('en')).items.map((row) => row.slug), ['title']);
  assert.deepEqual((await archive('pt', 'projects')).items, []);
  assert.equal((await archive('pt', 'blog', 'secreto')).items.length, 0);

  const empty = { summary: '', experience: [], education: [], skills: [] };
  const content = { pt: { ...empty, summary: 'Primeiro currículo' }, en: { ...empty, summary: 'First résumé' } };
  await assert.rejects(change('save', 0, content), /UNAUTHORIZED/);
  assert.deepEqual((await db.query('select * from public.resume_draft')).rows, []);
  await anonymous();
  await assert.rejects(db.query('select * from public.resume_draft'), /permission denied/);
  await assert.rejects(change('save', 0, content), /permission denied/);
  assert.deepEqual(await release(), []);

  await impersonate(owner);
  await assert.rejects(change('save', 0, { pt: { summary: 1 }, en: empty }), /INVALID_RESUME/);
  const partial = { ...content, en: { ...content.en, experience: [{ role: '', organization: 'Fixture', start: '', highlights: [] }] } };
  const partialDraft = await change('save', 0, partial);
  await assert.rejects(change('review', partialDraft.revision), /INVALID_RESUME/);
  const first = await change('save', partialDraft.revision, content);
  await assert.rejects(change('publish', first.revision), /REVIEW_REQUIRED/);
  await change('review', first.revision);
  await change('publish', first.revision);
  const published = await release();
  await change('publish', first.revision);
  assert.deepEqual(await release(), published);
  const incomplete = await change('save', first.revision, { ...content, en: empty });
  await assert.rejects(change('publish', 0), /STALE/);
  await assert.rejects(change('review', incomplete.revision), /INVALID_RESUME/);
  const next = await change('save', incomplete.revision, { ...content, pt: { ...empty, summary: 'Atualizado' } });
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
