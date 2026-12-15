# Portuguese-first editorial validation

Product candidate `53127a045b657f3d959150162686d1b7ad153c26`, base main `4970c38709929bec42a802c9563f7ccdec9607ed`. Evidence-only documentation commits do not alter the tested product tree. All testing was local, with synthetic records and identities; no hosted migration, provider call, production deployment or external post was made.

## What changed
- Single canonical article editor; explicit original publication works without Gemini, translation job or pair review. Existing editorial findings still require acknowledgement for the exact saved revision. Optional AI-translated edition is directly published only after explicit authorization for the frozen live original and validation, with exact provenance and guarded retries.
- Single-language résumé with explicit save and publish; English default for a new CV, existing meaningful source preserved. Exact prior live/withdrawn release available to the owner privately. Single-source profile and identity settings save/publish separately; both legacy locales remain recoverable.
- Portuguese-first public site; actual original language, stable article URLs, truthful current/stale alternate labels, legacy bilingual CV routes, canonical single-language CV redirect, genuine public feeds and sitemap. No private content exposed by public reads.
- Additive migrations 0018–0021. Old jobs retired by scope; uncertain accounting and unrelated jobs preserved. Old migrations unchanged.

## Final executed checks

| Check | Result |
| --- | --- |
| `npm test` | PASS, 126/126 in 26 files. |
| `npm run test:sql` | PASS, all 21 migrations plus pinned 0017 workflows, both legacy upgrade fixtures, actual 0017 draft-only promotion recovery regression, exact canonical publications/withdrawals/retries/leases, usage fences, restore guards/RLS and ACLs. Embedded PGlite, not native concurrent PostgreSQL. |
| `npm run lint`, `npm run typecheck` | PASS, exit 0. |
| `node --test tests/security/fixture.test.mjs` | PASS, 7/7. |
| `node tests/security/smoke-http.mjs` | PASS, fresh production build; 4 identities × 7 Studio routes and 3 protected APIs; 15 denied Studio actions, 2 denied worker requests, 9 public draft-exclusion checks; public language, canonical/hreflang, legacy/canonical CV URLs, feeds/sitemap and old article URLs. Mock Auth/Data API. |
| `node tests/security/auth-cookies.mjs`, `logout.mjs`, `headers.mjs` | PASS, actual compiled app loopback with synthetic auth, cookie rotation, logout/redirect, CSP nonce and headers. |
| `node tests/security/headers.mjs --https-site --local-tls` | PASS, trusted disposable loopback TLS, HSTS and Secure cookie checks. |
| `git diff --check 4970c38..HEAD` | PASS; candidate tracked tree clean. |
| `playwright test --list` and isolated equivalent | 30 standard + 10 isolated discovered; **browser execution NOT RUN**. |

Each implementation task had focused independent review. The independent final review reproduced a legacy draft-promotion conflict from genuine 0017 state; the final fix fails closed at original/edition role reversal, preserves both live snapshots and draft, and retains a deliberate recovery path. Scoped independent re-review confirmed that regression plus leased check/start/finish denial and normal optional behavior; no remaining Critical or Important finding. A late provider settlement may require refreshing the edition panel before retry appears; this does not permit a duplicate charge.

## Release gates — not verified
- Chromium installation failed with HTTP 403, and the system launcher has no executable. Real hydrated/visual checks at mobile/tablet/desktop, both themes, keyboard, browser CSP and optional edition browser→worker→public flow are NOT RUN.
- Disposable Supabase/PostgREST/Auth integration, two-session native PostgreSQL lock contention, and real PostgreSQL dump/restore via PowerShell are NOT RUN. PGlite and the synthetic HTTP fixture do not replace them.
- Real Gemini semantic/usage checks, Google OAuth over stable HTTPS, LinkedIn initiation, dependency registry audit and scheduler reachability are NOT RUN. Original publication without configured AI is verified in local contracts.
- Before hosted rollout, reconcile 0013–0017 migration history against the applied schema, rehearse full backup and recovery in a disposable environment, pause Studio writes/scheduler and drain old workers, then coordinate 0018–0021 with the matching app. Do not rerun historical migrations blindly. Follow the updated [deployment guide](../operations/deployment.md) and [testing guide](../operations/testing.md). Merge/deploy/hosted operations require a separate decision.

## Migration runner compatibility follow-up

The hosted deployment stopped at migration 0020's first `LOCK TABLE` with
SQLSTATE 25P01. The hosted ledger and schema were inspected read-only:
0018–0019 were applied; 0020–0021 were not. The [Supabase CLI issue #6347](https://github.com/supabase/cli/issues/6347)
describes the protocol behavior. Migration 0020 now explicitly brackets all
changes with BEGIN/COMMIT; 0018, 0019 and 0021 are unchanged. The SQL harness
reproduced 25P01 on the original 0020 when executed statement by statement,
then passed after the fix. It also injects a failure before COMMIT and checks
rollback before rerunning against a committed legacy lease fixture. Latest
SQL suite (all 21 migrations), 126 unit tests, lint, typecheck and diff check
passed. Actual CLI/hosted execution has not been repeated by this work.
