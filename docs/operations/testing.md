# Local testing

Use fictitious data and a separate test database. Do not use production keys, articles, or social accounts.

## Quick checks

From the repository root, after `npm ci`:

| Command | What it checks | Requirements |
| --- | --- | --- |
| `npm run lint` / `npm run typecheck` | ESLint and TypeScript types | None |
| `npm test` | Unit tests for Markdown, AI, translation, export, and LinkedIn logic | None; no live provider calls |
| `npm run test:sql` | Legacy upgrade fixtures, restore SQL, authorization, PT/EN publication, jobs, and distribution in embedded PostgreSQL (PGlite) | No Docker |
| `npm run build` | Next.js production build | Does not replace a smoke test against Supabase |
| `npm run test:integration` | Workflows and permissions against local Supabase | Docker, Supabase CLI, and two local accounts |
| `npm run test:e2e` | Public blog smoke test in Chromium | Playwright and local Supabase configured for Next.js |

If `npm ci` fails because it cannot write to the cache, try `npm ci --cache .npm-cache`. Do not change the lockfile to work around a cache error.

## Integration tests with local Supabase

1. Start a **disposable** stack and apply the migrations from [local setup](deployment.md#1-run-locally). If you do not need OAuth, disable Google in your local config without committing the change. Leave the worker stopped and use a database with no queued or running jobs.
2. In the local Studio under **Authentication → Users**, create two confirmed email/password test users. Use the [provisioning SQL](deployment.md#3-configure-google-sign-in-and-the-owner) to insert **only the first user's UUID** in `public.owners`. The second user must not have owner access.
3. The suite reads these variables from the **process environment**, not from `.env.local`: `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `TEST_OWNER_USER_ID`, `TEST_OWNER_ACCESS_TOKEN`, and `TEST_OTHER_ACCESS_TOKEN`. The tokens are the users' session `access_token` values, not project keys. Export all six variables and run `npm run test:integration`, or use the helper below to avoid copying tokens.

### Run without copying tokens

Create an ignored local file named `.env.integration`:

```dotenv
NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54321
NEXT_PUBLIC_SUPABASE_ANON_KEY=<local-public-key>
SUPABASE_SERVICE_ROLE_KEY=<local-admin-key>
TEST_OWNER_EMAIL=owner@example.test
TEST_OWNER_PASSWORD=<local-password>
TEST_OTHER_EMAIL=other@example.test
TEST_OTHER_PASSWORD=<local-password>
```

Save the following as `.env.integration-runner.mjs` (also ignored by Git). It accepts only the local stack API URL, signs in as both users, and passes the tokens only to the Vitest process:

```js
import { spawnSync } from 'node:child_process';
import { createClient } from '@supabase/supabase-js';

const url = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL);
if (!['http://127.0.0.1:54321', 'http://localhost:54321'].includes(url.origin)
    || url.pathname !== '/' || url.username || url.password || url.search || url.hash) {
  throw new Error('Use the API URL of a disposable local stack.');
}

async function session(email, password) {
  const client = createClient(url.origin, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: (input, init) => fetch(input, { ...init, redirect: 'error' }) },
  });
  const { data, error } = await client.auth.signInWithPassword({ email, password });
  if (error || !data.session) throw new Error('Check the local credentials and confirm the test account.');
  return data.session;
}

const owner = await session(process.env.TEST_OWNER_EMAIL, process.env.TEST_OWNER_PASSWORD);
const other = await session(process.env.TEST_OTHER_EMAIL, process.env.TEST_OTHER_PASSWORD);
if (owner.user.id === other.user.id) throw new Error('Use two distinct test accounts.');
const env = { ...process.env };
delete env.TEST_OWNER_PASSWORD;
delete env.TEST_OTHER_PASSWORD;
const result = spawnSync(process.execPath, [
  'node_modules/vitest/vitest.mjs', 'run', 'tests/integration', '--no-file-parallelism',
], { stdio: 'inherit', env: {
  ...env,
  TEST_OWNER_USER_ID: owner.user.id,
  TEST_OWNER_ACCESS_TOKEN: owner.access_token,
  TEST_OTHER_ACCESS_TOKEN: other.access_token,
} });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
```

Run `node --env-file=.env.integration .env.integration-runner.mjs`. If a previous run was interrupted and the queue is no longer empty, recreate **only the disposable stack**, reapply migrations, and provision the test accounts again. Do not run this suite while a worker is consuming the queue.

## Isolated Studio security checks

Use the [loopback-only security harness](../../tests/security/README.md) to
exercise login and owner routes with a Next.js production build and synthetic
Auth/Data API. The harness does not write data. Its optional Chromium mode
never reuses the normal development server. This does not replace validation
against disposable Supabase. Run the production-build scripts sequentially
in a dedicated worktree without Next.js environment files. See the
[Studio release evidence](../security/studio-hardening-validation.md) for the
candidate results and remaining release gates.

| Command | Coverage and limits |
| --- | --- |
| `node --test tests/security/fixture.test.mjs` | Fixture confinement, session lifecycle and teardown. |
| `node tests/security/smoke-http.mjs` | Synthetic Auth/Data API; application route/role matrix, denied Studio actions and worker requests, legacy/canonical language routes, metadata, feeds, private archives and publication boundaries. |
| `node tests/security/auth-cookies.mjs` | Synthetic PKCE, callback rejection, cookie refresh/rotation, chunk deletion. |
| `node tests/security/logout.mjs` | Real app logout form; synthetic refresh revocation, current-session scope, retries, cookie deletion, and protected URLs. Issued access JWTs may remain valid until expiry. |
| `node tests/security/headers.mjs` | Production nonce policy, header and cache-control assertions, RSC responses, published routes, and exports. Not browser enforcement. |
| `node tests/security/headers.mjs --https-site --local-tls` | HTTPS configured while Next listens on loopback HTTP; OpenSSL creates a temporary certificate for a separately checked TLS response. Checks HSTS, anti-framing headers and Secure cookie flags on synthetic refresh. |
| `READLINE_SECURITY_TEST=1 npm run test:e2e` | Chromium against the isolated production fixture: actual policy enforcement, theme, hydration/navigation, cookie visibility and logout. No Google or real Supabase. |
| `npm run test:integration` / `CI=1 npm run test:e2e` | Use the [disposable-stack setup](#integration-tests-with-local-supabase) for real local Supabase integration and separate browser workflow coverage. `--list` only discovers tests. |

## Browser smoke test

Start local Supabase and configure `.env.local`. Stop any existing Next.js server that points to a different environment, then run:

```sh
npx playwright install chromium
npm run test:e2e
```

If system libraries are missing on Linux, see [Playwright's system dependency guide](https://playwright.dev/docs/browsers#install-system-dependencies). The configuration starts or reuses a local server on port 3000. The suite checks public navigation in both languages, theme switching, and the absence of an unpublished probe from the article route, feeds, and sitemap. To run the tests that seed publications or profile data, export the local Supabase URL and keys, including `SUPABASE_SERVICE_ROLE_KEY`, and provision a test owner. Use the manual checklist for the signed-in publishing workflow.

### Authenticated Studio browser checks

Use a disposable local Supabase stack and two confirmed local email/password users. Add only the owner user's UUID to `public.owners`; the second account must remain a non-owner. Configure `.env.local` with the local `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, and `SUPABASE_SERVICE_ROLE_KEY`, and set `TEST_OWNER_EMAIL`, `TEST_OWNER_PASSWORD`, `TEST_OTHER_EMAIL`, and `TEST_OTHER_PASSWORD`. Use disposable local keys and accounts, never production credentials. Keep the worker stopped while checking the studio.

For visual review, sign in as the owner and inspect all eight screens: Login, Articles, Article editor, Curriculum, Metrics, Settings, Distribution, and public article preview. Check each screen at 1440×900, 768×1024, and 390×844 in both light and dark themes. Confirm content fits the viewport, controls remain usable, navigation and dialogs are visible, and there is no horizontal overflow or clipped content.

## Manual smoke test

1. In a private browsing window, open `/pt`, `/en`, `/pt/rss.xml`, and `/sitemap.xml`. Confirm that `/studio` requires sign-in.
2. Sign in as the owner and save a draft with a unique slug. In a private window, verify that the article URL returns 404 and the text is absent from listings, RSS, and the sitemap. If a second Google account exists in Auth but not in `owners`, confirm that it cannot enter the studio.
3. Without a worker or Gemini, save and publish a PT original and an EN original. Check exact snapshots, unavailable translations, and that subsequent draft edits stay private. Where existing AI findings are present, verify they still need acknowledgement; don't manufacture findings.
4. Verify legacy pairs still link both URLs. If testing optional AI with a separate authorized staging worker, explicitly generate an edition from the **public** original; check labels, stable URLs, code and links, exact-source fencing, and that reloads do not create jobs. Republish the original while retaining the alternate: the stale edition should still work at its old URL but must no longer advertise hreflang. Exercise refusal, known and uncertain provider outcomes, retries and withdrawal; no partial public edition or duplicate dispatch.
5. Download and check an authorized Substack export without publishing it. If testing LinkedIn OAuth, check connection status only. Do not confirm a real send during this smoke test. With AI off, channel adaptation may be unavailable; this must not block the blog.
6. Withdraw an alternate and confirm its URL, RSS and sitemap entries disappear without withdrawing the original. Withdraw the original and confirm no edition stays public. Check that displaced exact editions are readable in Studio only.
7. Follow the [résumé publishing smoke test](deployment.md#6-verify-résumé-publishing). Edit profile and identity in two tabs; confirm stale writes reject without losing the typed buffer, and saving one section doesn't overwrite the other. In each shell inspect the language of rendered canonical text, correct canonical URLs, and that shared original-language content is not advertised as a translation.
8. Run the [disposable restore drill](restore.md#run-a-disposable-restore-drill). PGlite exercises the guard, cleanup and roles; it does not substitute for native PostgreSQL COPY, real OAuth, browser behavior, scheduler or provider verification.

### Run the worker locally

The repository's Cron configuration requires HTTPS. On localhost, enqueue a job in the studio, then make a manual POST. Load the same `WORKER_SECRET` as the server into your shell without recording the value in shell history. POSIX example:

```sh
curl --fail-with-body -sS -X POST http://localhost:3000/api/internal/worker \
  -H "Authorization: Bearer ${WORKER_SECRET}"
```

In PowerShell, use `Invoke-RestMethod -Method Post -Uri http://localhost:3000/api/internal/worker -Headers @{Authorization = "Bearer $env:WORKER_SECRET"}`. Without the correct header, the route should return 401. Each authenticated POST processes at most one eligible step. `processed: true` means the worker picked up work, not that the job succeeded. A review can take multiple POSTs; check the job's status in the studio. Do not call the worker during integration tests.
