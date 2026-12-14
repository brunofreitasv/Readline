# Validation Quickstart

## Setup

Use the repository-supported Node and npm versions. Run `npm ci`, configure local settings using `.env.example`, and apply ordered migrations to a local Supabase instance. Provision the owner and a separate non-owner test account using [deployment instructions](../../docs/operations/deployment.md). Use synthetic articles and résumé entries. Run `npm run dev` for walkthroughs.

## Walkthroughs

1. Open PT and EN home at widths of 360 and 1280 px. Check the masthead, optional summary, Latest, projects, configured social icons, and equivalent language destinations. Remove the selected locale biography and confirm the home keeps Latest and configured social links while About uses localized fallback copy. Use keyboard and screen reader checks for visible focus, reading order, icon names, current page and selected language. At both widths open an article with a long URL, a large image and a wide code block. Confirm wrap, image sizing, internal code scrolling and no page-level overflow.
2. Seed more than one archive page with regular, project, draft and withdrawn items. Verify order and completeness across pages, saved tag URLs, combined search and tag filters, and localized recovery actions. An empty unfiltered Blog links to Projects, no matches offer Clear filters, and Retry after temporary failure retains the query and topic. Verify consistent classification when only one published translation carries the project tag. Withdraw the only tagged translation and check that the remaining translation moves to Blog. Include ordinary and project-tag legacy bookmarks. Check direct article URLs, RSS and sitemap.
3. As owner, save PT and EN drafts and preview them. Use keyboard focus to follow the displayed fields, draft actions and preview controls. Verify that a screen reader identifies the selected preview tab and the language of its contents. Inspect the public pages anonymously before publishing. Confirm English review against the current Portuguese draft in Studio, then publish both and verify both translations appear. Edit one version and verify the previous release remains visible. Confirm Discard draft and check both draft languages and their review confirmation are cleared while both public résumé pages are unchanged. Save a new draft before continuing. Attempt an incomplete, stale, or repeated publish. Confirm no partial release and verify the non-owner cannot read drafts, preview, edit, publish or withdraw. Confirm English review, edit Portuguese and check that publication requires a new confirmation. Withdraw the active release, confirm both pages and sitemap entries reflect withdrawal, and replay the old publish action.
## Performance protocol

Use a local production build (`npm run build`, `npm start`) backed by local Supabase. Freeze a fixture with 72 active non-project articles and 12 active project articles per locale, plus one draft and one withdrawn article per locale. Keep the measured article slug, content and media identical between runs. Record the baseline commit, fixture revision, Chromium version and machine before changing the measured routes.

Use the same machine with Chromium, a 360 × 800 CSS pixel viewport, device pixel ratio 2, 4× CPU slowdown, 150 ms network latency, 1.6 Mbps download and 750 kbps upload. Start each measurement in a fresh browser context with cache disabled. Take three cold measurements per route and compute the median for each metric.

Measure PT and EN home and the same PT and EN article before and after the change. Measure both Blog routes after the change. Each post-change route must meet median LCP ≤ 2.5 s and median CLS ≤ 0.1. Each home and article route must also meet median LCP ≤ 110% of its matching baseline. Failure of any applicable limit fails the route. Blog uses the absolute limits because it has no dedicated baseline route. Confirm archive requests fetch only the current page of summaries.

## Repository checks

Use `npm test`, `npm run test:sql`, `npm run lint`, `npm run typecheck`, and `npm run build` for implementation validation. Use `npm run test:integration` and `npm run test:e2e` when local services, fixtures and credentials are configured. Record the checks actually run and their results.

## Execution record

Validation ran on 2026-12-12 using an isolated local Supabase fixture with 72 regular articles and 12 projects per language, plus unpublished and withdrawn probes. Baseline commit: `d01954d584a3cbe85fb818696ba98736f77f1c2c`. Both builds used the same Windows host, Chromium 150.0.7871.114 and the mobile protocol above.

| Existing route | Baseline LCP samples (ms) | Median LCP (ms) | Median CLS |
| --- | --- | ---: | ---: |
| /pt | 1288, 1476, 1268 | 1288 | 0.0012 |
| /en | 1020, 1180, 1116 | 1116 | 0.0423 |
| /pt/artigos/fixture-1 | 1160, 1120, 1184 | 1160 | 0.0678 |
| /en/articles/fixture-1 | 1792, 1488, 1168 | 1488 | 0.0284 |

- Browser acceptance passed for localized navigation, legacy bookmarks, filtered pagination, empty and failed archive recovery, blank biography fallback, article overflow at both widths, and bounded archive payloads of 24 summaries.
- The owner workflow passed in Chromium with the synthetic accounts. It covered the private preview, keyboard tab selection and exposed language, denial for a non-owner, bilingual publication and withdrawal, discard preserving the live release, and sitemap updates.
- Unit tests (31), embedded PostgreSQL checks (11 migrations), Playwright (3), lint, type checking, and the production build passed. The first full Supabase integration run had 13 passing tests and four timeouts in the existing suites.

### Final performance

The first build regressed on English home and the Portuguese article against the 10% budget. The final build serves the existing fonts locally with preloads for DM Sans and Source Serif 4. All six routes meet the absolute limits and all four existing routes meet the baseline limit.

| Route | Final LCP samples (ms) | Median LCP (ms) | Median CLS | LCP change vs. baseline |
| --- | --- | ---: | ---: | ---: |
| /pt | 1072, 968, 936 | 968 | 0.0006 | −24.8% |
| /en | 896, 900, 912 | 900 | 0.0008 | −19.4% |
| /pt/artigos/fixture-1 | 976, 872, 904 | 904 | 0.0250 | −22.1% |
| /en/articles/fixture-1 | 888, 900, 908 | 900 | 0.0250 | −39.5% |
| /pt/blog | 844, 884, 820 | 844 | 0.0007 | — |
| /en/blog | 820, 852, 884 | 852 | 0.0007 | — |

Playwright passed again against the final font build. A stale résumé mutation returned HTTP 409 through the standard local gateway.

### Full integration suite

The standard local run completed 13 of 17 tests before four existing tests exceeded 30 seconds. A run with a longer timeout and a separate loopback proxy each completed 14 of 17. PostgREST 13.0.7 timed out on the existing stale article save, stale publication, and expired job lease paths. The identical `rejects_stale_hash` test produced HTTP 504 on the unchanged baseline. The new résumé conflict path returned HTTP 409 through the standard gateway, and all focused SQL and browser acceptance checks passed. At that point T027 remained open for a clean full integration run on a compatible local stack.

## Convergence validation

- Home uses up to 240 graphemes from the first localized biography paragraph. Browser checks covered a long paragraph and a blank biography, including Latest, configured social links and the complete About biography.
- Both article locales expose a visible, localized, noninteractive translation-unavailable message. The browser checks covered unpublished counterparts, the accessibility tree, and links after publication.
- The full integration suite passed **17/17** on the isolated fixture with PostgreSQL 15, local Supabase Auth and PostgREST 16.6. The local reverse proxy on loopback forwarded `/rest/v1/` to the PostgREST 16.6 container and `/auth/v1/` to the existing fixture Auth service. The PostgREST container reused the isolated database connection and JWT configuration. No migration edits were needed to run the existing tests. PostgREST 16 contains the [SQLSTATE 40001 retry fix](https://github.com/PostgREST/postgrest/pull/4222).
- The final lint, TypeScript, unit (31), embedded PostgreSQL (11 migrations), browser (5), and production build checks passed.

All post-convergence routes met the absolute and applicable baseline limits in three cold mobile runs:

| Route | LCP samples (ms) | Median LCP (ms) | Median CLS |
| --- | --- | ---: | ---: |
| /pt | 2100, 1260, 1120 | 1260 | 0.0000 |
| /en | 1068, 1140, 1336 | 1140 | 0.0008 |
| /pt/artigos/fixture-1 | 1292, 1200, 1088 | 1200 | 0.0250 |
| /en/articles/fixture-1 | 1204, 1104, 1080 | 1104 | 0.0250 |
| /pt/blog | 1116, 992, 1056 | 1056 | 0.0007 |
| /en/blog | 1068, 1124, 1024 | 1068 | 0.0007 |
