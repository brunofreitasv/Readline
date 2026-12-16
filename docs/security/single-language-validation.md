# Single-language editorial validation

Historical evidence for schema 0025. For the subsequent release, see [Editorial and Buffer validation](editorial-buffer-validation.md).

Candidate product commit `2367402e86c6de84b6d76473d8d51ebf0545735b`,
base `b4f2edb9c01fd057b1c61f504395bdef561f278f` (PR #7 hotfix tree).
Subagent-driven implementation and slice/whole-branch review; no Critical or
Important review findings remain. Tests used synthetic content and loopback
credentials only. No hosted data, queue, deployment or GitHub branch was
changed by this implementation.

## Observable behavior

- One Portuguese public navigation on desktop and mobile; legacy English
  section URLs redirect, while native English original and old historical
  article URLs retain their identity. One archive, RSS feed and sitemap.
- Settings each edit and publish one canonical value; CV each edit one
  original draft with explicit separate publication. Immutable legacy
  records are privately readable, not alternative edit buffers.
- Article publication needs no AI or worker; browser translation is external.
  Both former translation job kinds fail closed without provider dispatch.
  Gemini editorial review and channel adaptation remain available.

## Executed verification

| Check | Result |
| --- | --- |
| `npm test` | PASS 118/118, 28 files (retired translation feature's old tests replaced by refusal/history coverage). |
| `npm run lint`, `npm run typecheck`, `git diff --check` | PASS. |
| `npm run test:sql` | PASS all 25 migrations, pinned historical contracts, diverging PT/EN values and stock-default fallback, real 0017 publication conflict, exact historical/withdrawn snapshots, no provider/lease/metering bypass, ACL, restore scripts and unified archive. Embedded PGlite. |
| Native PostgreSQL 17.12 + Supabase CLI 3.6.0 | PASS disposable loopback database. CLI applied 0001–0021, seeded synthetic legacy settings/CV, dry-run listed only 0022–0025, applied all four, ledger 25/25, second dry-run up to date. Verified canonical migrated values and preserved legacy content; obsolete v3 endpoints denied; two native concurrent transactions serialized Settings and CV saves and rejected stale revision with PT409. No migration changes after this run. |
| `node tests/security/single-language-browser.mjs` | PASS actual Chromium 158 and compiled production app on synthetic Auth/HTTP adapter with actual migrated PGlite Settings/CV RPCs. Edit, tab switch, save, hard reload, public value, CV draft/private then publish, no global locale switch, article native URL/no translation controls, desktop/mobile, light/dark and no hydration/CSP errors. Article editor/public listing used synthetic article data; not a real PostgREST publication run. |
| Isolated Playwright suite | PASS 10/10, actual Chromium (non-pinned executable supplied in test config). Initial 8/10 had a mobile-context timeout and a synthetic cross-loopback response blocked by Chromium local-network access before CSP. Reproduced actual frame failure, changed the fixture to a real HTTP response, focused rerun 2/2 and fresh full rerun 10/10. No weakening of CSP assertions. |
| `node --test tests/security/fixture.test.mjs` | PASS 7/7. |
| `node tests/security/smoke-http.mjs` | PASS fresh production build, 4 identities × 7 Studio paths and 3 protected APIs; 9 denied Studio actions, 2 denied worker calls, 9 draft exclusions, canonical routes and historical article URLs, unified RSS/sitemap. |
| `node tests/security/{headers,auth-cookies,logout}.mjs` | PASS on actual compiled app with synthetic Auth. CSP and fresh nonce, cookie rotation, logout and retry, expected denied requests and legacy redirects. |
| `node tests/security/headers.mjs --https-site --local-tls` | PASS trusted loopback TLS, HSTS, anti-framing and Secure cookie flags. |
| Standard Playwright discovery | 31 tests, 8 files. Real local Supabase suite not executed. |

All four vertical slices had independent review and fixes. Final whole-branch
review approved after the worker defense-in-depth change. Reviewed SQL
recovery preserves legacy current/withdrawn content; old archive marker and
modern exact payload restore guards tested separately. The subsequent
test-only/documentation amendments align HTTP assertions and restore guidance.

## Remaining release gates

- Actual local Supabase/PostgREST and Google OAuth, real provider and LinkedIn
  integration, normal full Playwright suite, native pg_dump/pg_restore with
  PowerShell, registry audit and deployed scheduler reachability are not
  verified in this environment. Native PostgreSQL/CLI and real Chromium
  results do not imply these checks passed.
- A real browser is now available for the local fixture; screenshots are
  captured with synthetic content. No hosted app or schema has been altered.
- Before release, recheck the hosted migration ledger (previously verified
  0001–0021), rehearse a full backup and recovery on disposable staging, pause
  Studio writes/scheduler and drain workers; apply only missing 0022–0025
  alongside compatible app/worker. Run the privileged ambiguity audit before
  exposing the unified archive. See [deployment](../operations/deployment.md)
  and [restore](../operations/restore.md). Do not operate intermediate schemas.
