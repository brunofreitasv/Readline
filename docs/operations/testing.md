# Local testing

Use fictitious data and a separate test database. Do not use production keys, articles, or social accounts.

## Quick checks

From the repository root, after `npm ci`:

| Command | What it checks | Requirements |
| --- | --- | --- |
| `npm run lint` / `npm run typecheck` | ESLint and TypeScript types | None |
| `npm test` | Unit tests for Markdown, AI review, canonical editors, public routing, worker fairness and event delivery | None; no live provider calls |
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
Auth/Data API. The default harness does not write data. The separate single-language browser test writes only to disposable embedded SQL. Its optional Chromium mode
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
| `READLINE_SECURITY_TEST=1 READLINE_EDITORIAL_ARTICLE=1 npm run test:e2e -- editorial-studio.spec.ts` | Hydrated article review and publication, public update and old route retirement on a production bundle and actual migrated PGlite RPCs. Review evidence is synthetic; no provider calls. |
| `node tests/security/single-language-browser.mjs` | Real Chromium + compiled Next.js; save/reload of Settings/CV against actual migrated SQL behind synthetic Auth/HTTP, redirects and desktop/mobile. Set `READLINE_SCREENSHOT_DIR` to retain screenshots. |
| `npm run test:integration` / `CI=1 npm run test:e2e` | Use the [disposable-stack setup](#integration-tests-with-local-supabase) for real local Supabase integration and separate browser workflow coverage. `--list` only discovers tests. |

## Browser smoke test

Start local Supabase and configure `.env.local`. Stop any existing Next.js server that points to a different environment, then run:

```sh
npx playwright install chromium
npm run test:e2e
```

If system libraries are missing on Linux, see [Playwright's system dependency guide](https://playwright.dev/docs/browsers#install-system-dependencies). The configuration starts or reuses a local server on port 3000. The suite checks one Portuguese navigation and native original article URLs, theme switching, and the absence of an unpublished probe from the article route, feeds, and sitemap. To run the tests that seed publications or profile data, export the local Supabase URL and keys, including `SUPABASE_SERVICE_ROLE_KEY`, and provision a test owner. Use the manual checklist for the signed-in publishing workflow.

### Authenticated Studio browser checks

Use a disposable local Supabase stack and two confirmed local email/password users. Add only the owner user's UUID to `public.owners`; the second account must remain a non-owner. Configure `.env.local` with the local `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, and `SUPABASE_SERVICE_ROLE_KEY`, and set `TEST_OWNER_EMAIL`, `TEST_OWNER_PASSWORD`, `TEST_OTHER_EMAIL`, and `TEST_OTHER_PASSWORD`. Use disposable local keys and accounts, never production credentials. Keep the worker stopped while checking the studio.

For visual review, sign in as the owner and inspect Login, Articles, Article editor (including delivery status), CV, Metrics, Settings and the public article. Check each screen at 1440×900, 768×1024, and 390×844 in both light and dark themes. Confirm content fits the viewport, controls remain usable, navigation and dialogs are visible, and there is no horizontal overflow or clipped content.

## Manual smoke test

1. In a private browsing window, open `/pt`, `/en`, `/pt/rss.xml`, and `/sitemap.xml`. Confirm `/en` redirects to the same site, never shows a language switch, and `/studio` requires sign-in.
2. Sign in as the owner, save an original draft with a unique slug, and confirm private text is absent from public article routes, archive, RSS and sitemap. A signed-in non-owner cannot access the Studio.
3. Without a worker or Gemini, save and publish one PT original and one EN original. Confirm the archive lists each once with its native URL, no translations or translation jobs are offered, and draft edits stay private. Only unresolved factual contradictions require acknowledgement.
4. An existing historical translated edition keeps its exact live URL, label and privacy boundary; do not list it as an original or generate another. Verify the ambiguity audit and publication conflict guard for conflicting legacy pairs. Retire stale translation leases and retain uncertain usage.
5. Review one original with Gemini but no Tavily: editorial findings can appear, but factual search should show unavailable. In a mock-provider environment, enable Tavily and verify literal excerpts and an insufficient/contradicted case. Check that editorial edits appear in the private draft, undoing individual changes survives reload, the version history stays unchanged until a checkpoint, and only the exact saved revision can publish. Check that legacy social/export endpoints have no handler. With an isolated mock provider, verify first-publication copy, reject a stale update hash, approve only the exact current preview and confirm local or Preview mode cannot send live.
6. Withdraw a published article and confirm its URLs disappear from public views, RSS and sitemap. Previous archived snapshots stay private and readable to the owner.
7. In Settings, no PT/EN picker: edit one value, save, refresh, visit the public page and verify exact saved text. Test independent sections, stale writes, and retained buffers after tab switching. In CV, verify one editor, draft-versus-release separation, canonical public page and old URL redirect. Neither editor displays legacy translation JSON or historical snapshots; private records remain preserved in the database.
8. Run the disposable restore drill. PGlite tests guard, cleanup and roles; additionally use native PostgreSQL and the Supabase CLI to rehearse pending migrations in a disposable database. Real OAuth/PostgREST and native backup/restore remain separate release checks.

### Run the worker locally

The repository's Cron configuration requires HTTPS. On localhost, enqueue a job in the studio, then make a manual POST. Load the same `WORKER_SECRET` as the server into your shell without recording the value in shell history. POSIX example:

```sh
curl --fail-with-body -sS -X POST http://localhost:3000/api/internal/worker \
  -H "Authorization: Bearer ${WORKER_SECRET}"
```

In PowerShell, use `Invoke-RestMethod -Method Post -Uri http://localhost:3000/api/internal/worker -Headers @{Authorization = "Bearer $env:WORKER_SECRET"}`. Without the correct header, the route should return 401. Worker responses report work processed, not a successful review or a sent social post. `200 {"processed":false}` means that tick found no eligible work; a previous tick may still own the review lease. For combined review, leave the Review tab open after the editorial tick so Studio can save the revised checkpoint and queue factual checking, then run the next tick once that stage is queued. Check the exact stage or destination in Studio rather than retrying in a tight loop. Do not call the worker during integration tests. See [observability](observability.md) to correlate a Studio diagnostic with the server log.

## Test Buffer drafts locally

Automated tests use mock providers. The following is a separate, operator-run draft check that creates real drafts in your **test** Buffer account. Do not run it with a production database, a production key or your production channels.

1. Start the normal [local Supabase and Next.js setup](deployment.md#1-run-locally) with a disposable local database and Studio owner. Apply all migrations. No separate database, proxy, public domain or distribution daemon is needed; Local drafts accept an HTTP loopback site URL. Buffer may not fetch that link for its preview; use the canonical HTTPS origin in production. Do not use a copy with production drafts or provider configuration.
2. In server-side `.env.local`, set the existing Supabase administrative, Gemini, AI budget/rates and worker variables. For Buffer, add only your local test `BUFFER_API_KEY`; leave the non-secret live flag false or unset. Restart Next.js. For the workflow with no external calls, leave the real key unset and use the mocked tests instead.
3. In **Configurações → Distribuição**, check the connection, select only dedicated test channels, and enable distribution. Publish one new synthetic article and [POST to the worker](#run-the-worker-locally) to generate the preview. Verify that nothing appears in Buffer yet. Edit the copy if needed, save, then choose **Aprovar envio ao Buffer** and run the worker again. Verify it appears as a **draft** in Buffer, with no scheduled or sent item.
4. Publish an update. Confirm the new destination preview first waits for approval in Readline. Approve the exact current preview once and run the worker again. Check that the second draft is tied to the update, and that an old or superseded approval cannot create a draft. A disabled integration or a newly selected channel must not backfill anything.
5. Disable distribution and clean up the test drafts in Buffer manually. Revoking the test key or disabling the integration does not delete remote drafts. Use mock providers for timeout, lost receipt, disconnect and other failure cases; do not try to provoke them on a production account.

### Opt in to real delivery from local development

This sends to the test social channel through the real Buffer account. Use an isolated test database, a test Buffer key and a dedicated test channel. Keep secrets server-side. No public domain or tunnel is required: the local live opt-in accepts HTTP on `localhost`, `127.0.0.1`, or `[::1]`. The test post will contain a loopback link other readers cannot open. Hosted live sends still require a public HTTPS origin.

In `.env.local`, alongside the normal local setup, set:

```dotenv
APP_ENV=development
BUFFER_LIVE_ENABLED=true
BUFFER_ALLOW_LOCAL_LIVE=true
```

Restart with `npm run dev`. From Studio, select only your test channel and save the distribution settings in live mode. Publish a new synthetic article or version, run the worker to generate the preview, approve the exact copy, and [run the worker again](#run-the-worker-locally). Existing drafts are not promoted. If a live preview for the current publication already failed before sending, use **Tentar gerar prévia novamente** rather than publishing another version. Check Buffer: live mode **adds to its queue**; it does not send immediately. Only the receipt marked sent confirms publication. After testing, disable distribution or restore draft mode (turn off the switches, restart, and save the settings). Already queued posts must be canceled in Buffer if you do not want them to go out.


### Verify continuity in editorial review

Against a disposable local stack with migrations 0031–0032, save a scratch
draft with a checkable false claim. Run a review with test provider credentials
or use the deterministic SQL/unit fixtures. Keep the false sentence while
editing unrelated text and saving a new revision. Check the prior finding is
still visible and that publication requires acknowledgment; change its
heading or repeat the sentence and check the prior finding is marked as
having changed context. Remove the claim to clear that carryover.

Open **Opções de checagem factual** to add up to three explicitly public
search phrases or plain HTTPS URLs, or to recheck previously evaluated facts.
URL hints use the exact search result, never a direct fetch from that site.
A correction is copy-only. New numeric tokens must appear in its cited
excerpts, but the author still needs to verify the wording and meaning.
If testing publication, use a disposable local database and leave
distribution disabled. Do not use production articles or credentials.

The Studio article list shows **Rascunho / Draft**, **Publicado / Published**, or **Alterações não publicadas / Unpublished changes** from the original head, active publication, and working draft. A current review is labeled **Em revisão / In review** while retaining the blog state as secondary information.
