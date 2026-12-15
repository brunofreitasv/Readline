# Bilingual authoring release evidence

Candidate: `5500a5feee7e459bb1fb5851f7c0e5a5c9eb796a` on
`codex/bilingual-authoring-design`; evidence-only commits do not change that
candidate's code or checks. Compared with main `350a636`. Tested locally using
Node 24.24.0, the existing lockfile, synthetic records and identities, and
mock provider responses only. No hosted migrations, deploy, publish, social
send or real provider calls were made.

## Local results

The final follow-up reran units, SQL, lint, type checking, the build, the
loopback HTTP smoke test, Playwright collection, and whitespace checks. The
install, security fixture, cookie, logout, and TLS rows record earlier
unchanged checks from the preceding candidate (`fa64849`).


| Command | Expected and observed evidence | Result / exit |
| --- | --- | --- |
| `npm ci --offline --cache ../npm-cache` | Locked install completed from the existing local cache (514 packages). npm emitted deprecation and install-script policy warnings; this is not a registry audit. | PASS / 0 |
| `npm test` | 106/106 tests in 19 files. Covers protected Markdown tokens, structured résumé/settings translation, field/invariant validation, malformed output, no-call cases and budget refusal. | PASS / 0 |
| `npm run test:sql` | All 17 migrations plus both 0012→0017 upgrade fixtures passed. RLS on 24 tables, 42 private-table read boundary checks, two live-snapshot reads, 16 non-owner access attempts, 28 RPC grants, nine direct-write denials and two owner reads. | PASS / 0 |
| `npm run lint`, `npm run typecheck`, `npm run build` | ESLint and TypeScript exited cleanly; Next production compile completed. | PASS / 0 each |
| `node --test tests/security/fixture.test.mjs` | 7/7 fixture tests, including confinement, read-only behavior and process teardown. | PASS / 0 |
| `node tests/security/smoke-http.mjs` | 4 identities × 7 Studio routes and 3 protected APIs, 12 denied prepare/save actions, 2 denied worker requests, 9 public draft-exclusion checks. Actual loopback Next response/redirect and Data API call-boundary assertions. | PASS / 0 |
| `node tests/security/auth-cookies.mjs` | Synthetic PKCE, callback rejection/cleanup, cookie rotation/refresh/reuse, chunk transitions and expiry. | PASS / 0 |
| `node tests/security/logout.mjs` | Real Next POST with synthetic Auth: current-session isolation, failure/retry, deleted cookie chunks, protected redirects, idempotency and mismatched-Origin rejection. | PASS / 0 |
| `node tests/security/headers.mjs` | CSP nonce matching, spoof rejection, baseline headers/no-store, PT/EN responses and RSC, callback and refresh cookies. | PASS / 0 |
| `node tests/security/headers.mjs --https-site` | Configured HTTPS emitted exactly `max-age=31536000` over loopback HTTP. | PASS / 0 |
| `node tests/security/headers.mjs --https-site --local-tls` | Trusted disposable loopback TLS response, Secure rotated/deleted cookie chunks and anti-framing headers. | PASS / 0 |
| `npx --offline playwright test --list` and `READLINE_SECURITY_TEST=1 npx --offline playwright test --list` | 29 standard and 10 isolated tests discovered. This checks collection only. | PASS / 0 each; browser execution NOT RUN |
| `git diff --check` | No whitespace errors. | PASS / 0 |

The restore SQL tests showed RED against the old allowlist, then verified
that the guard rejects an incorrect owner and changed seed row. Synthetic
rows on the new schema exercise FK cleanup for both draft types: incomplete
requests disappear without creating jobs, and a retained completed settings
candidate is visible and applicable through the owner RPC without becoming
reviewed or public. This is **not** a `pg_dump`/`pg_restore` archive round trip.

The article-review regression was RED on the preceding candidate: the
owner could directly confirm a pair, and five action tests failed because
pair confirmation did not validate the stored revisions through the server.
The final candidate limits the confirmation RPC to the service role and
checks the explicitly authenticated owner, exact current heads, provenance,
and hashes under the article lock. The server action checks both immutable
revisions for matching protected Markdown and unchanged tags before requesting
confirmation. SQL verifies anonymous, non-owner and owner RPC denials, and
checks a historical manual draft remains intact after regeneration. The
browser case now checks that this old draft remains inspectable and copyable
without restoring it or changing live snapshots. It was collected, not run.

## Acceptance details and remaining release gates

- **Legacy compatibility, PASS in PGlite.** Verified migrated PT-first
  publication snapshots, frozen hashes, manually edited targets, reviewed
  and unreviewed résumé fixtures, public settings, distribution records, and
  reservation behavior. Direction/provenance and live URLs remain stable;
  metadata-only article preparation does not enqueue another translation.
- **Directional publication, PASS in PGlite and units.** Tests cover EN-first
  and PT-first originals, source promotion, exact heads/hashes, stale job
  fences, changes to the manual target, separate article approval/withdrawal,
  paired résumé publication, and protected facts, order, and Markdown.
  SQL asserts the persisted snapshots, not only UI outcomes.
- **Owner workflow and costs, PASS in PGlite, units and mock HTTP.** The
  job suite checks lease expiry, invalidation, metering, explicit retry and
  uncertainty; résumé/settings SQL exercises status/reuse, manual
  replacement, and settings section isolation under interleaved changes.
  Unit mocks verify provider call counts for local-only inputs and budget
  refusal. Public/private reads and real compiled server-action denial are
  checked over loopback. LinkedIn approval/deduplication/uncertain dispatch
  and Substack export are covered without sending anything.
- **Chromium, responsive visual inspection and browser CSP, NOT RUN.**
  Playwright discovered tests; the environment exposed a Chromium wrapper
  without its binary and no installed Playwright browser. No browser was
  downloaded. Run both isolated and disposable-stack browser workflows,
  including source/target screens in both locales, policy/logout, and
  public mobile/tablet/desktop views.
- **Disposable Supabase, PostgreSQL archive round trip, and real concurrency,
  NOT RUN.** Supabase CLI, Docker, PostgreSQL client binaries, PowerShell,
  and an authorized disposable stack were unavailable. Rehearse both
  legacy and bilingual archives with the real dump/restore tools and compare
  snapshots, ACLs and clean queue. Run `npm run test:integration` on the
  disposable two-account stack and verify concurrent worker/owner operations;
  embedded SQL and mock Data API do not substitute for PostgREST or Auth.
- **Live providers and prior hardening release gates, NOT RUN.** Real Gemini
  translation quality/usage, real Google OAuth through deployed HTTPS,
  configured LinkedIn initiation, and a fresh registry audit need separate
  verification. No external account or paid work was authorized for this run.
  See the [Studio hardening evidence](studio-hardening-validation.md) for
  the earlier unresolved checks.
