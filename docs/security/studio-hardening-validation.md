# Studio hardening validation

**Release blocked.** Do not merge or deploy until Chromium, disposable Supabase
and actual OAuth are verified. The current evidence is not a security certification.

- Baseline: `f21eb05074aea207b47c009fd5dea3a4431c0440`.
- Tested product SHA: `ad3d71d738245de95188a5c12a7d579841231a38`.
- Candidate C: `bd9665a0b9d01b32520073f63306a6d711103319`, the exact
  test revision. The C diff from the tested product SHA changes only tests and
  their README. Evidence and archived plan were added afterward.
- Node v24.24.0/npm 11.21.3, isolated worktree with no Next.js env files
  other than unconsumed `.env.example`. Standalone build used a cleared
  environment with loopback URLs and synthetic keys; production fixture runs
  allowlist only their own configuration. No hosted services, real accounts,
  paid providers, publishing, or production data were used.

## Baseline and fixes

The baseline production app with the synthetic Auth/Data API successfully
authenticated an owner and denied an anonymous and a non-owner session.
Verifier/session cookies lacked HttpOnly, baseline login response lacked
nonce CSP/frame-denial/nosniff/referrer policy, and Studio had no Sair
control. The Task 1 cookie unit suite exited 1 before the helper existed,
the Task 2 logout check exited 1 on the missing form with the prior layout,
and the Task 3 HTTP headers check exited 1 on missing nosniff before
enforcement. The HTML 404 fallback regression also exited 1 at `bff8659`;
the follow-up added coverage for unknown API, font, callback, and Next paths.

## Candidate evidence

C means the full SHA above. Output notes summarize safe assertions rather
than retaining raw response, credential, or cookie values in this report.

| SHA | Check | Expected | Observed / safe artifact | Exit | Result |
| --- | --- | --- | --- | ---: | --- |
| Product | `npm ci --offline --cache ../npm-cache` | Pinned installation | npm summary: 514 packages installed from cache, existing warnings; no dependency changes in C | 0 | PASS |
| C | `npm test` | Unit checks pass | Vitest: 47 tests in 11 files | 0 | PASS |
| C | `npm run test:sql` | Migrations, publication and authorization rules | PGlite: 12 migrations; RLS enabled on 19 tables; 32 private-table read checks, 2 published-snapshot checks and 9 denied non-owner mutation checks; existing workflow suite passed | 0 | PASS |
| C | `npm run lint` | ESLint clean | Completed | 0 | PASS |
| C | `npm run typecheck` | TypeScript clean | Completed | 0 | PASS |
| C | `npm run build` | Production build from synthetic configuration | Next production compile and TypeScript completed; public HTML routes dynamic | 0 | PASS |
| C | `node --test tests/security/fixture.test.mjs` | Fixture safety and teardown | 7 tests; no skips | 0 | PASS |
| C | `node tests/security/smoke-http.mjs` | Route and role boundaries | 4 identities × (7 Studio routes + 3 protected APIs), 3 denied profile saves with no editorial calls, 2 worker refusals with a configured synthetic secret, published article returned and private draft refused | 0 | PASS |
| C | `node tests/security/auth-cookies.mjs` | PKCE/refresh and SDK cookie lifetime | Real HTTP, simulated Google-shaped PKCE, wrong account/code cleanup, rotation into and out of chunks; flags and expiration asserted | 0 | PASS |
| C | `node tests/security/logout.mjs` | Scope, cookie clearing, redirect, failure semantics | Actual form; simulated revocation, other sessions unaffected, harmless duplicate, failure/retry and wrong-origin response | 0 | PASS |
| C | `node tests/security/headers.mjs` | HTTP nonce/CSP, cache and header consistency | Production nonce, fallback, spoof rejection, private no-store, PT/EN, assets/RSS, RSC, callback, exports and refresh passed | 0 | PASS |
| C | `node tests/security/headers.mjs --https-site --local-tls` | HTTPS configuration plus actual encrypted local connection | HSTS on HTTPS-configured HTTP transport; separately verified loopback TLS with Secure refresh chunks/deletion and anti-framing headers | 0 | PASS |
| C | `npm run test:e2e -- --list` | Standard browser discovery | 26 tests, 5 files; none executed | 0 | PASS (discovery only) |
| C | `READLINE_SECURITY_TEST=1 npm run test:e2e -- --list` | Isolated browser discovery | 10 tests, 2 files; includes dynamic editor/distribution logout; none executed | 0 | PASS (discovery only) |
| Product (same pins as C) | `timeout 20s npm audit --json --fetch-retries=0` | Registry report | Timed out with no report. No audit conclusion. | 124 | FAIL (audit unavailable) |
| C | `node --env-file=.env.integration .env.integration-runner.mjs` | Disposable Supabase integration | Docker and Supabase CLI unavailable | — | NOT RUN |
| C | `READLINE_SECURITY_TEST=1 npm run test:e2e`; `CI=1 npm run test:e2e` | Browser-enforced CSP/framing, theme/hydration, auth, workflow, mobile/desktop and back/logout | No launchable Chromium; earlier installation and launch failed. No screenshots, browser visual checks or LCP comparison. | — | NOT RUN |
| C | Authorized HTTPS Google PKCE, real Supabase session/refresh/logout, configured LinkedIn initiation | Real provider behavior | No real OAuth or hosted credentials used; fixture cannot prove redirect chain, real auth, CDN behavior, or browser enforcement | — | NOT RUN |

### Focused SQL recheck after review

At `abae5c22397290a84042fd329ebb6bd6f4574a59`, `npm run test:sql`
exited 0: 12 migrations, RLS on 19 tables, 32 private-table role checks
(20 expected ACL denials and 12 expected zero-row RLS results), 2 published
snapshot reads and 9 non-owner mutations. The test asserts the expected
SELECT grants before querying; a granted read cannot pass by producing a
permission error. This was a focused SQL recheck only. The other results in
the matrix are from the original C revision; product code did not change.

### Independent rerun and final browser assertion

Independent controller rerun at `eb57d61957fbda4850e444e927113fc2a172788f`:
exit 0 for `npm test` (47 cases), `npm run test:sql` (12 migrations, 19
RLS-enabled tables, 43 role cases), `npm run lint`, `npm run typecheck`,
`node --test tests/security/fixture.test.mjs`, and the `smoke-http.mjs`,
`auth-cookies.mjs`, `logout.mjs`, `headers.mjs`, and trusted local TLS
commands listed above. Result: PASS for these local checks.

Final browser test-only revision `c0f14591930be44cee9cdcea809f11d88d19db9d`:
lint, typecheck and standard/isolated Playwright discovery, PASS (exit 0; 26 standard and 10 isolated cases discovered).
These are the only checks rerun after the test edit. Both suites now establish
a protected Studio entry in history and check for absent Studio content and
Sair **immediately after Back, before any reload**. Neither browser test
execution nor a new production build was performed for this test-only edit.

Private tables were not all populated: zero rows in an empty table is not
proof of live data isolation. The synthetic Data API does not implement RLS.
Logout may leave already-issued access JWTs valid until expiry.

## Reproduce or rehearse rollback

Follow the [local matrix](../operations/testing.md#isolated-studio-security-checks)
with sequential harness builds. The standalone build used this command
with dummy values already set in the two shell variables:

```sh
env -i PATH="$PATH" HOME="$HOME" NEXT_TELEMETRY_DISABLED=1 \
  SITE_URL=http://localhost:3039 NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54389 \
  NEXT_PUBLIC_SUPABASE_ANON_KEY="$LOCAL_DUMMY_ANON_KEY" \
  SUPABASE_SERVICE_ROLE_KEY="$LOCAL_DUMMY_SERVICE_KEY" npm run build
```

Before release, finish the disposable integration/browser checks,
registry audit, real provider verification, and a same-fixture public
LCP comparison (nonce-bearing HTML is now dynamic). To close the logout
gate, use two independent browser contexts signed in as the same disposable
Supabase owner. Sign out of the first: confirm its former refresh token is
rejected by real Supabase and that the second context still refreshes and
can open Studio. In ordinary Chromium with its default history cache
behavior, press Back **without reloading** and confirm no private content
or Sair control is shown. Then verify reload and direct Studio/API denial
separately. Never record token values in evidence.

Rehearse a local
rollback separately, without changing candidate history:

```sh
git worktree add --detach ../readline-pre-studio-hardening f21eb05074aea207b47c009fd5dea3a4431c0440
cd ../readline-pre-studio-hardening
npm ci
npm test
npm run test:sql
npm run lint
npm run typecheck
```

Run the same isolated build command there, then baseline local smoke
checks. A future deployed rollback would use the last approved known-good
deployment and repeat auth/public smoke checks. No migrations or dependencies
changed, so there is no database rollback. Nothing here authorizes a push,
merge, or deploy.

Self-review covered both Supabase cookie writers, local logout scope,
redirects, owner action boundary, nonce forwarding/response reconstruction,
cache rules, and fixture keys/write refusal. No migrations, provider scopes,
server action allowed origins, dependencies or lockfile were changed.
