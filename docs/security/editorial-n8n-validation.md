# Editorial review and n8n distribution validation

Release baseline: main `a4b6411e9a1658cbfa8f3447802ede92ced50f45`, schema 0025.
The candidate adds 0026 editorial review, 0027 publication outbox and 0028
built-in distribution retirement. All tests used disposable synthetic data.
No hosted integration, production migration, deployment, external provider
call, X login or real social send was performed.

## Executed checks

| Check | Result and boundary |
| --- | --- |
| `npm test` | PASS, 186 tests in 35 files. Current review findings are read independently of bounded history and remain available when history exceeds the API row cap. Mocked Gemini/Tavily tests cover Gemini-only review, explicit unavailable search, verified snippet provenance, malformed/fabricated evidence, partial phases and metering. Delivery tests cover exact ACK and network failure. The worker fairness test covers each queue claiming while the other remains unresolved and eventually fails. |
| `npm run test:sql` | PASS, all 28 migrations in PGlite, including pinned historical schemas. Checks exact owner approval and stable revisions, lifecycle-token invalidation after withdrawal, fresh explicit re-publication as an update, v2 retirement and unchanged public visibility, transactional rollback on forced outbox insertion failure, restore/withdraw/supersession, stale leases, backoff, terminal retry, retired access and historical spend/receipts. The portable guard now refuses a populated outbox even with otherwise empty editorial data; direct snapshot restoration enqueues nothing, and post-restore cleanup fails closed on a newly inserted event. |
| Native PostgreSQL 17.12 + Supabase CLI 3.6.0 | PASS, disposable loopback rehearsals from 0025 through 0028 using staged `supabase db push --db-url <loopback-db>` and ledger/dry-run checks. Two native sessions proved review enqueue blocks a racing publish, identical simultaneous publications create one event and a competing claim cannot lease it while another transaction holds the row. An existing accepted receipt remained intact at 0028, while legacy dispatch was denied. The final 0027 was rehearsed afresh from the 0025 ledger: two simultaneous v3 calls with the same approval token produced one event, a stale v3 request after withdrawal failed, and a fresh approval made an update. Legacy v2 execute was denied and the final 28-entry ledger had no pending migration. This does not run Supabase Auth, PostgREST, or historical production data. |
| `npm run lint`, `npm run typecheck`, `npm run build`, `git diff --check` | PASS, including a production Next.js build. |
| `node --test tests/security/fixture.test.mjs`; `node tests/security/smoke-http.mjs` | PASS, fixture 7/7 plus production HTTP smoke. Isolated Auth/Data API and loopback HTTP. |
| `READLINE_SECURITY_TEST=1 READLINE_EDITORIAL_ARTICLE=1 PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH=/path/to/chromium npm run test:e2e -- --output /tmp/readline-task5-browser` | PASS, 14/14 in Chromium 158.0.8127.0 on a production Next.js build. Desktop and mobile screenshots (1440×900 light, 390×844 dark); actual migrated PGlite RPCs behind synthetic auth/HTTP. Review evidence and missing/failed reads, exact before/after batch edits, unsaved edits protected, stale and active review fence, original/update, another tab’s withdrawal rejecting the stale publish and requiring a fresh click, status pending → failed → same-event retry → accepted, actual updated public page and old social routes return 404. Includes browser-enforced CSP and owner/non-owner/logout. |
| `node automation/n8n/generate-workflows.mjs`; `node --test automation/n8n/tests/workflows.test.mjs` | PASS, reproducible generated exports and structural test. |
| [Native n8n runtime command](../../automation/n8n/README.md#local-verification) (Node 24, n8n 2.50.11, native PostgreSQL 17.12) | PASS, real CLI import/publish, actual n8n webhooks, and native PostgreSQL-backed inbox. A separate native Readline DB migrated through 0028 uses authenticated owner RPCs to save/publish an original and one update, real claim/prepare/finish SQL for the actual sender, and a loopback status adapter that invokes the actual status SQL. A committed ACK is lost, then exactly replayed and deduplicated. The original and update get distinct durable previews, the stale hash is rejected, exact update approval stays dry and withdrawal blocks reapproval. These dry paths make zero external X attempts, even with a dummy configured OAuth2 node. The synthetic live phase uses only a loopback X stub and verifies parsed receipt, concurrent approval/claim deduplication, ambiguous HTTP 500 and transport timeout without replay, withdrawal after approval before dispatch, three invalid model outputs reaching terminal failure, and four consecutive status outages preserving zero generation attempts before recovering to exactly one preview without a send. |
| Native runtime with `READLINE_N8N_BROWSER=1` and Chromium executable | PASS, one continuous run in the same hydrated Studio article case. Chromium applied the seeded review, handled the review-token race, and approved the exact original and update. A fixture-only authenticated loopback adapter drove actual outbox SQL against the browser’s same PGlite database. The real sender delivered to pinned n8n; actual inbox SQL proved both durable previews, distinct published text, rejection of the older hash, exact update approval, and zero send attempts. The browser then saw the real delivery acknowledgement. |

The continuous browser test uses **seeded** review findings and synthetic auth
with real migrated PostgreSQL-compatible SQL. It manipulates review state via
the Studio, but does not run the app's Gemini/Tavily review worker, a hosted
Cron, or real Supabase/PostgREST. The n8n preview provider is a loopback
Gemini mock, and the status adapter reads the browser's actual outbox rows.
The separate native PostgreSQL run proves the same sender and SQL contracts
on native PostgreSQL; it is not the database used by the browser. App-provider
contracts, including a missing search key, are exercised in mock-adapter
unit tests, not demonstrated through one continuous provider-to-browser run.

## Before staging or production rollout

1. Rehearse a full disposable Supabase stack (Auth, actual PostgREST grants and
   RPC response shapes), HTTPS Google OAuth and the matching deployed browser
   path. Verify public/RSS routes, Studio authorization, worker/status secret
   isolation and Cron/Vault reachability in staging. Confirm a due outbox
   alone triggers Cron only with the explicit non-secret flag set to true. Local fixture success is
   not proof of hosted configuration or hosted browser-to-n8n operation.
2. Test the pinned Docker Compose/proxy/TLS deployment on a disposable host
   and rehearse a native encrypted backup/restore using matching tools and
   all three stores (the Readline database, n8n application storage and the n8n inbox database). PowerShell, native pg_dump/pg_restore, Docker Compose and
   coordinated whole-environment recovery were not executed here. Reconcile
   inbox and Readline watermarks/receipts before reopening anything.
3. Validate provider credentials, model availability, limits and cost only in
   an expressly approved environment. If real X is ever requested, require
   separate owner approval for account, scopes, exact workflows and live
   mode; the stub test does not validate OAuth2, refresh, or a real X API
   response. Initial rollout remains dry-run.
4. Follow the [quiesce and rollback steps](../operations/deployment.md#7-upgrade-from-schema-0025).
   Verify the ledger starts at 0025 and the dry run lists only 0026–0028.
   Keep the old worker/routes closed, and do not attempt a blind replay or
   a destructive reverse migration. The content-only archive is not a full
   recovery source.
