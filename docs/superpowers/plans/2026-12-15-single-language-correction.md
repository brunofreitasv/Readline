# Readline Single-Language Correction Implementation Plan

> **Status:** Approved by Bruno for local implementation. No push, merge, deployment or production migration authorized.
> **For agentic workers:** use superpowers:subagent-driven-development or superpowers:executing-plans; use test-driven-development and verification-before-completion for each task.
> **Base:** PR #7, remote commit `6eaa450a2ec1649979a892bedbe786fc5d3fcbec` (local equivalent tree `9c4e5f9fd226c49c9f302236c4cff3f4704562eb`). Recheck current main/PR before starting.

**Goal:** One website, one editable value per settings section, one CV, one original per article. Eliminate the bilingual authoring and translation workflow rather than disguising it with another interface.

**Architecture:** Static public navigation in Portuguese, canonical text and publication content stored with the actual language as metadata, no language-specific editor buffers. A new forward-only migration (0022 or the next available version if the branch advances) promotes existing public values without publishing private drafts and locks obsolete write paths. Preserve historical snapshots and old public URLs.

**Stack:** Next.js App Router, React, TypeScript, Zod, Supabase/PostgreSQL, existing PGlite/Vitest/Playwright tests.

## 1. Confirmed root cause

- `src/features/blog/header.tsx` always renders `LanguageSwitcher`. `public-shell.tsx` still carries locale-dependent chrome, and static `/[locale]` routes each serve PT or EN pages.
- `src/features/blog/section-language.ts` returns the same canonical value for both requested routes once the section has been published. Before publication it reads separate legacy columns. Thus the website can look bilingual but show a shared text.
- `src/features/settings/section-form.tsx` initializes a separate locale buffer from `state.localized[locale]`; switching reloads different old content, and Save publishes it as the sole canonical value. The v3 Settings API still exposes a PT/EN map.
- `src/features/resume/editor.tsx` and `change_resume_v3` retain a choose-language action and alternate payload, even though newly published releases are single-language.
- Articles already enforce canonical saving, but the optional translated-edition panel, job creation, and locale-specific archive/feed keep translation as an active workflow.

Read-only hosted check at 03:59 UTC, 15 Dec: migration ledger 0001–0021 present; identity canonical in EN, public profile still legacy, no live publications or résumé release. Draft CV has both legacy keys with equal values and source EN. Do not assume this is still the case at rollout. Main at time of check still held PR #6; PR #7 contains the new app. Check deployed/locally running commit before attributing any further behavior to the new version.

## 2. Proposed product contract

| Area | New behavior |
|---|---|
| Public site | One Portuguese navigation and identity; never render a global PT/EN switch, including mobile. Browser translation is the reader's choice. |
| Settings | One Profile form (name, bio, links) and one Site Identity form (title, browser title, slogan). One text buffer, one Save and publish per section. No PT/EN selector, legacy locale editor or translation state. Preserve existing canonical text unchanged; for unfinished legacy settings choose published PT if meaningful, else published EN; never choose an unsaved legacy draft to become public. |
| CV | One editor, English preferred for new CVs, with Save draft and Publish. A previously meaningful language stays intact; do not translate it or switch to another saved version implicitly. Historical values remain private archives. |
| Articles | One original, Portuguese default; English originals allowed. The actual language is a creation-time metadata field, not an alternate editor. Keep autosave, review/refinement, preview and explicit original publishing. Remove optional translation action/status/retry and no Gemini requirement for publishing. |
| Old links | Use one stable public navigation namespace: retain existing /pt section URLs as the canonical paths (root redirects to /pt); redirect legacy /en section paths to matching /pt paths, preserving filters. Keep genuine English original article URLs (/en/articles/slug) and Portuguese article URLs (/pt/artigos/slug). Existing deliberately published historical translations remain directly accessible at their exact URL, marked historical and excluded from new archive/feed duplication; drafts and withdrawn content never exposed. |
| Data safety | One authoritative active record; old values immutable/private or preserved historic public snapshots. No deletion, automatic translation, source-language inference from text or accidental promotion of a draft. No product migration applied until owner approves deployment separately. |

Sketch:
```
Public header: Readline       Artigos  Projetos  Sobre  [theme]
Settings:    Perfil público  [nome] [sobre] [links]       [Salvar e publicar]
             Identidade     [título] [slogan] [aba]       [Salvar e publicar]
Currículo:   Resumo | Experiência | Formação | Competências
             [Salvar rascunho] [Publicar]  (status + last published)
Article:     Title | Slug | Tags | Editor | Preview | Revisar | Publicar
```
No language selector on Settings/CV; use a noninteractive source-language label only when necessary for accessibility/clarity. Content language marked with `lang`; no false translation metadata.

## 3. Work breakdown

### Task 0 — reproduce and baseline before edits
- [ ] Verify checkout/remote branch and hosted migration **read-only**; confirm 0018–0021 are registered, inspect canonical/legacy configuration state; never fetch personal text just to classify state.
- [ ] In a disposable database seeded through 0021, use intentionally different PT/EN slogans and bios, a meaningful CV alternate, private drafts, original PT/EN articles, a historical edition, and a withdrawn publication.
- [ ] Add failing browser tests in `tests/e2e/studio-ui.spec.ts`, `site-identity.spec.ts`, `blog.spec.ts`: no global language switch; Settings and CV have no language selector; save a single slogan and inspect both old URLs; two original articles in one archive; historical translation excluded from listing. Confirm actual baseline failure.
- [ ] Keep synthetic test and UI evidence. No production changes.

### Task 1 — canonical content contract and safe migration
**Files:** next forward migration under `supabase/migrations/`; `tests/sql/workflow.mjs`, `canonical-editorial.mjs`, `resume-translation.mjs`, `settings-translation.mjs`, `canonical-restore.mjs`; backup/restore docs and scripts as required by new columns.

- [ ] Test migration from 0021: old canonical settings win over legacy columns; missing canonical derives from existing published PT or meaningful EN only; archived drafts unchanged; active CV buffer preserves recorded meaningful source; legacy release remains frozen and never borrows draft content. Include divergent/empty pairs, duplicate retries, active/uncertain job accounting, owner/anon/non-owner ACLs, backup/recovery.
- [ ] Build forward migration in a real explicit transaction if locking is used, with a statement-by-statement execution test (0020 failure must not recur). Leave 0001–0021 unchanged; add a canonical-only CV draft field or equivalent single authoritative writable payload; archive displaced variants before any rewrite. Existing settings canonical columns are sufficient. Do not republish any content as a migration side effect.
- [ ] Replace old settings v3 editing contract with v4 read/save returning one `content`, read-only `sourceLocale`, section, shared fields, revision; save cannot specify an alternate locale. Reject stale revisions or stale legacy endpoint calls.
- [ ] Replace CV v3 mutable alternate contract with v4 `status/save/publish/discard/withdraw`, preserving exact revision/release approval and public snapshot rules; no choose-language action. Return one draft and read-only archive metadata. Retain old immutable data and storage in validated backup format.
- [ ] Run all SQL checks, including statement-by-statement failure rollback; verify a direct old API call cannot switch or overwrite another locale. Commit only after passing.

### Task 2 — simplify Studio editors
**Files:** `src/features/settings/{section-form,draft-schema,draft-service,draft-actions}.tsx/ts`, `src/features/resume/{editor,editor-state,schema,service,actions}.tsx/ts`, their Studio route pages and `src/app/studio-ui.css`; unit/E2E editor view tests.
- [ ] Write failing tests: no idioma selector or duplicate form; Settings dirty/pending and stale-conflict behavior stable; type, switch section tab, return and retain unsaved buffer; saving changes only that section; CV save does not publish; explicit Publish updates one release; stale rejection retains typed text.
- [ ] Bind forms directly to canonical content (not maps of language versions); use existing spacing and action hierarchy. Archive/history stays collapsed, read-only and copyable; no editable alternate/recovery auto-publish. Preserve keyboard navigation, mobile layout, errors and separate save/publish status.
- [ ] Verify freshly hydrated UI, after save and hard refresh, at desktop and mobile, with AI disabled.
- [ ] Commit.

### Task 3 — retire automated translation as product behavior
**Files:** `src/app/studio/articles/[id]/page.tsx`, `src/features/articles/editor.tsx`, `src/features/translations/{published-edition-panel,actions,service,worker}.tsx/ts`, `src/features/jobs/runner.ts`, corresponding SQL migration and tests.
- [ ] Add failing tests: original can publish without Gemini; no translation panel, job action or alternate editor; direct new translation request denied even from an old client; stale in-flight worker cannot publish a retired translation or lose uncertain usage. Existing review/improvement/distribution jobs unaffected.
- [ ] Remove active translation entry points and UI; retire translation-only jobs via existing cancellation/lease fences, preserving accounting and historical records. Keep old published content readable by exact URL; do not perform provider calls. Retain existing original review gate and explicit publish.
- [ ] Verify new PT and EN originals, historical editions and archived records with unit/SQL/E2E. Commit.

### Task 4 — unify public site, listings and SEO
**Files:** `src/features/blog/{header,public-shell,language-switcher,section-language,metadata,queries,archive-list,archive-params}.tsx/ts`; `src/app/[locale]/{page,blog/page,projects/page,about/page,resume/page,rss.xml/route}.tsx/ts`; article route pages, `src/app/sitemap.ts`, public CSS; new canonical archive RPC and permission tests.
- [ ] Add failing tests against all public routes, including filter-preserving redirects, same canonical settings after every save and hard reload; one mixed-language archive across originals without duplicate translations; native article href and content lang; no global language switch. Verify unpublished drafts and withdrawn records remain inaccessible, false hreflang removed, one canonical CV and RSS.
- [ ] Remove global switch and locale parameter from navigation logic. Keep PT chrome on both original article routes; ensure actual text/CV language is marked. /en static routes redirect once; CV always resolves to one public release; historical translations retain their own exact URL without presenting a second authoring workflow. Never redirect a real EN article to an unrelated PT slug.
- [ ] Add canonical archive query selecting exactly one frozen original publication per article across locales and returning its locale, title, slug, date, tags, summary; base selection on immutable publication provenance, not mutable draft source. Ambiguous legacy topology must fail closed and be reported for review, not silently rewritten. Preserve search/tag/pagination and project classification. Use each result's locale for URL.
- [ ] A single RSS feed and sitemap include actual published originals only; old EN feed resolves compatibly. One canonical static URL per section; no hreflang for nonexistent translations, honest content language. Verify direct known legacy URL handling and RSS readers.
- [ ] Commit.

### Task 5 — release validation (blocking gate)
- [ ] Re-run `npm test`, `npm run test:sql`, lint, typecheck, build and integration tests. Use real disposable Supabase/PostgreSQL, with native lock/rollback and CLI migration from 0021. Exercise migration runner with the same CLI version Bruno uses.
- [ ] Execute real browser navigation and editing via Playwright or equivalent, **not only discover tests**; test 1440×900 and 390×844, light/dark, real hydration, save/reload/leave/return, redirects and public content. Deliver screenshots or a real preview of Settings, CV, Article and homepage. If Chromium/integration environment unavailable, stop and report release blocker rather than presenting it as verified.
- [ ] Independently review whole branch: single editable payload invariant, ownership, stale writes, public/private boundary, no provider work, legacy recoverability, migration safety, old URL compatibility. Check there are no unrelated product changes.
- [ ] Update setup/deployment/restore documentation; dry-run the next forward migration against the verified ledger. Draft PR only after approval; no merge/deploy/hosted migration as part of implementation. Coordinate the app and DB; pause Studio writes/scheduler and drain workers before schema change.

## 4. Acceptance checklist (what Bruno will actually see)

- [ ] Public desktop and mobile header has no PT or EN selector.
- [ ] Visiting /pt and old /en static URLs cannot display two contradictory versions; /en redirects to the canonical page.
- [ ] Settings: changing a slogan or bio never loads, changes or creates a second editable language copy. Save, reload the editor and visit the public page: exact same saved text.
- [ ] CV has one edit buffer and one published view; draft save doesn't leak into public page.
- [ ] Article editor doesn't offer a translation workflow or require Gemini; original publication remains explicit. PT and EN originals appear together once.
- [ ] No content loss, unintended publication, data leak, duplicate billing, or broken existing article URLs.
- [ ] Real browser and migration tests passed, evidence attached for review.

## 5. Scope discipline

Avoid a second active bilingual schema, bulk translation, another locale toggle hidden in a settings menu, and rewrite of unrelated theme/UI/security infrastructure. Use existing canonical fields where possible; retain old data as history rather than deleting it. Browser translation is external to the app. If Bruno explicitly wants article-only automated translation rather than eliminating it, change Task 3 before implementation; do not add it by default.
