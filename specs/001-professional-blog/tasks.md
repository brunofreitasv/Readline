---
description: "Dependency-ordered implementation tasks for the Readline redesign"
---

# Tasks: Professional Blog Presentation

**Input**: [Plan](plan.md), [specification](spec.md), [research](research.md), [data model](data-model.md), [web contracts](contracts/web.md), and [quickstart](quickstart.md).

**Format**: `T### [P?] [US#?] Description with file path`. `[P]` marks work on separate files whose prerequisites are already satisfied at the indicated checkpoint.

## Phase 1: Setup

- [X] T001 Prepare the existing Node/npm and local Supabase environments using `package.json`, `.env.example`, and `docs/operations/deployment.md`. Provision distinct owner and non-owner test accounts.
- [X] T002 [P] Capture the production baseline for existing PT and EN home and article pages, with fixture, mobile profile, and three runs per route recorded in `specs/001-professional-blog/quickstart.md`.

## Phase 2: Shared foundation

- [X] T003 [P] Extend `tests/sql/workflow.mjs` before the archive migration. Assert anonymous and authenticated non-owner reads return active snapshots only. Cover combined filters, stable pagination for tied timestamps, and cross-locale project classification before and after withdrawal of the only tagged active snapshot.

- [X] T004 [P] Define localized section routes, labels, canonical URLs, and language alternatives in `src/features/blog/metadata.ts`. Preserve existing article URL generation.
- [X] T005 Extend the existing publication snapshot schema in `supabase/migrations/0011_professional_blog.sql` with summary derivation for writes and a backfill for existing snapshots. Add active-snapshot classification and the bounded archive read contract under existing visibility policies. Cite [Data model](data-model.md) for Publication summary.plain text summary, Publication summary.locale, Publication summary.publication timestamp, Publication summary.tags, and Project listing.article ID.
- [X] T006 Implement typed paginated and featured summary reads in `src/features/blog/queries.ts` using T005. Return a distinct temporary failure state. Preserve full-body reads for individual articles and RSS. After the migration, run the archive assertions from T003 with `npm run test:sql`. Apply Publication summary.publication timestamp and Project listing.article ID from [data-model.md](data-model.md).

## Phase 3: User Story 1 — Discover the author and site (P1)

**Goal**: Give the bilingual home and reading pages a coherent editorial design with recognizable author links.

**Independent acceptance**: At 360 and 1280 px, open both home pages, review the author summary and configured icon links, and use a keyboard to reach published content and the available public sections.

- [X] T007 [P] [US1] Implement the public masthead, current-page cues, named GitHub and LinkedIn icon links, and reusable public shell in `src/features/blog/header.tsx` and `src/features/blog/public-shell.tsx`. Reuse owner profile settings, including Public profile.GitHub URL and Public profile.LinkedIn URL in [data-model.md](data-model.md).
- [X] T008 [P] [US1] Define scoped public layout, focus, typography, archive row and project grid styles in `src/app/portfolio.css`. Retain Readline's palette and type and check isolation from Studio.
- [X] T009 [P] [US1] Update `src/features/blog/language-switcher.tsx` to use T004 for equivalent sections and preserve the published-translation rule for article links.
- [X] T010 [US1] Build the home pages in `src/app/[locale]/page.tsx` using the shell and summary reads. Use Public profile.localized titles and Public profile.bios from [data-model.md](data-model.md), plus the home limits from [contracts](contracts/web.md). Omit a blank summary and keep the localized Latest section and configured social links. Send legacy tag bookmarks to the proper localized archive when Blog and Projects are available.
- [X] T011 [US1] Apply the shell, locale and reading styles to `src/app/pt/artigos/[slug]/page.tsx` and `src/app/en/articles/[slug]/page.tsx`. Preserve article metadata and sanitized Markdown. At 360 and 1280 px, wrap long URLs, constrain images to the reading column, and give wide code blocks internal scrolling.

## Phase 4: User Story 2 — Browse articles and projects (P1)

**Goal**: Make the complete published archive searchable and showcase projects derived from tagged articles.

**Independent acceptance**: Seed multiple pages in each locale, including drafts, withdrawals, and asymmetric project tags. Verify archive coverage, combined filters, project membership, direct article links, and localized empty or failure states.

- [X] T012 [P] [US2] Add localized archive query parsing and pagination URL helpers in `src/features/blog/archive-params.ts`. Apply the page size, query length, literal wildcard matching, filter reset, and order defined in [contracts](contracts/web.md).
- [X] T013 [P] [US2] Add shared summary rows, project cards, and pagination presentation in `src/features/blog/archive-list.tsx` using the T006 data shape and canonical article links.
- [X] T014 [US2] Implement `src/app/[locale]/blog/page.tsx` with grouped publication dates, native GET search, topics, paging, and localized recovery states. Link an empty Blog to Projects, offer Clear filters for no matches, and provide Retry that preserves the current URL on temporary failure.
- [X] T015 [US2] Implement `src/app/[locale]/projects/page.tsx` with localized summaries, canonical article links, and paging. Verify a project tagged in only one active locale is classified consistently until the only tagged snapshot is withdrawn.
- [X] T016 [US2] Wire the Blog and Projects links and legacy redirects to Projects for project markers and to filtered Blog for regular topics in `src/features/blog/header.tsx` and `src/app/[locale]/page.tsx`. Record the story acceptance results in `specs/001-professional-blog/quickstart.md`.

## Phase 5: User Story 3 — Read the biography and résumé (P2)

**Goal**: Serve the full localized biography and give the owner a private workflow for a single bilingual résumé release.

**Independent acceptance**: Save and preview both drafts as owner. Verify anonymous and non-owner access boundaries, first and subsequent publication, and no partial change to the active release after incomplete or stale attempts.

- [X] T017 [P] [US3] Add SQL coverage in `tests/sql/workflow.mjs` for anonymous and non-owner draft denial, owner save and publish, first release, malformed or incomplete drafts, stale revision, repeated publish, stale English review, owner discard of the entire draft without changing the release, denied or stale discard, atomic withdrawal, denied or stale withdrawal, publish replay after withdrawal, and preservation of the prior public pair on failure. Run the existing SQL lane before T018 to establish the failing cases.
- [X] T018 [US3] Extend `supabase/migrations/0011_professional_blog.sql` after T005 with owner-only draft storage, public release reads, and transactional save, whole-draft discard, review confirmation, publish and withdrawal operations with locking, revision checks, and idempotency. Apply Résumé draft.PT content, Résumé draft.EN content, Résumé draft.revision, Résumé draft.updated time, Résumé draft.Portuguese source revision, Résumé draft.English review reference, Résumé release.PT content, Résumé release.EN content, Résumé release.source revision, Résumé release.publication time, Résumé release.Portuguese source revision, and Résumé release.withdrawal time from [data-model.md](data-model.md). Enforce publish rules for Localized résumé content.professional summary, Localized résumé content.experience entries (role, organization, start month, optional end month, highlights), Localized résumé content.education entries (qualification, institution, optional dates), and Localized résumé content.skill groups (label, ordered skills) from the same document.
- [X] T019 [P] [US3] Define Zod draft and publish validators in `src/features/resume/schema.ts` for [data-model.md](data-model.md) fields Localized résumé content.professional summary, Localized résumé content.experience entries (role, organization, start month, optional end month, highlights), Localized résumé content.education entries (qualification, institution, optional dates), and Localized résumé content.skill groups (label, ordered skills). Mirror database bounds, counts, and readiness criteria.
- [X] T020 [P] [US3] Update `src/app/[locale]/about/page.tsx` for Public profile.bios in [data-model.md](data-model.md), the localized blank state and configured social links. Use the shared public shell.
- [X] T021 [US3] Implement public reads and owner-only draft reads and mutations, including whole-draft discard with the expected revision, in `src/features/resume/service.ts` and `src/features/resume/actions.ts`. Distinguish invalid input, stale revisions, and transient failures and keep the previous release visible. Use Résumé draft.revision, Résumé draft.English review reference and Résumé release.source revision from [data-model.md](data-model.md).
- [X] T022 [US3] Implement localized résumé sections in `src/features/resume/resume-content.tsx` and published-only pages in `src/app/[locale]/resume/page.tsx`. Omit unpopulated sections and show a localized unavailable state before first publication and after withdrawal.
- [X] T023 [US3] Implement `src/app/studio/resume/page.tsx` and `src/features/resume/editor.tsx` for owner editing, private saved preview, a confirmed Discard draft action for both languages, English review confirmation, explicit bilingual publication and withdrawal, and release status. Follow the visible field, action and preview order for keyboard focus. Expose the selected preview tab and language programmatically. Link the editor from `src/app/studio/page.tsx` and register public destinations in `src/features/blog/header.tsx`.
- [X] T024 [US3] Run the existing SQL lane against `tests/sql/workflow.mjs` and record the Studio and public résumé acceptance results in `specs/001-professional-blog/quickstart.md`.

## Phase 6: Polish and cross-cutting checks

- [X] T025 [P] Update `src/app/sitemap.ts` with localized discovery routes and include the résumé pages only while a public release is active. Preserve active article entries and locale RSS URLs.
- [X] T026 [P] Document résumé publishing and the ordered migration in `README.md` and `docs/operations/deployment.md`.
- [X] T027 Complete the keyboard, mobile, desktop, locale and production performance walkthroughs in `specs/001-professional-blog/quickstart.md`. Apply both applicable performance limits and record LCP, CLS and bounded list payloads. After US3, confirm all four home destinations for SC-001 in both languages. Record the outcome of the relevant existing commands from `package.json` and note integration or browser checks blocked by missing local prerequisites.

## Dependencies and execution order

- T001 precedes T002–T006. T003 and T004 can run together. T005 follows the failing T003 coverage, then T006 follows T005. Capture T002 before modifying measured routes.
- US1 uses the shared foundation. T007–T009 can run together once it is ready, followed by T010 and T011.
- US2 can start after T006. T012 and T013 can run together. The archive pages use both. T016 follows route creation and the US1 masthead and home.
- US3 SQL coverage and schema validation in T017 and T019 can proceed in parallel. T020 uses the US1 shell. T018 follows T005 and T017. T021 follows T018 and T019. T022–T023 integrate the public and Studio pages after T021.
- Coordinate shared files: T005 before T018 for the migration, and T007 before T016 before T023 for masthead changes. Run T027 after the other delivery work.

## Implementation strategy

Demonstrate the bilingual home, author links, and reading layout first using existing published content. Deliver the two P1 stories together for the public MVP so Blog and Projects have full destinations. Add the biography and bilingual résumé release next. The P1 preview covers the home and archive flows. Full US1 acceptance requires the US3 destinations and is recorded in the final walkthrough. Use the independent acceptance criteria at each story checkpoint and finish with the cross-cutting validation.


## Phase 7: Convergence

- [X] T028 Keep the localized public home biography genuinely short in `src/app/[locale]/page.tsx` even when the first paragraph contains a long single block from Studio. Keep the full bio in About and preserve Latest and configured social links. Cover long single-paragraph and blank bios in `tests/e2e/professional-blog.spec.ts` per FR-002 and US1/AC1 (partial).
- [X] T029 Make unpublished article translations explicitly identifiable with localized visible and screen-reader text in `src/features/blog/language-switcher.tsx`. Keep the unavailable language noninteractive and retain links to published equivalents. Cover both directions in `tests/e2e/blog.spec.ts` per FR-003, FR-010 and the unavailable-translation edge case (partial).
- [X] T030 Unblock T027 by running the full integration suite against an isolated local Supabase/PostgREST setup that returns the expected stale-revision and stale-lease errors instead of HTTP 504. Use the unmodified baseline as a control if it still fails. Record the setup and full result in `specs/001-professional-blog/quickstart.md` per T027 and Constitution IV (partial).
