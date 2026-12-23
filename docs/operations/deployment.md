# Setup and deployment

Readline runs on Next.js. This guide uses Vercel for hosted examples; Buffer delivery does not require it. Supabase provides the database, authentication, and job queue. Start with the blog and the studio; add Gemini, Tavily and Buffer only for optional review, factual checking and distribution.

## 1. Run locally

1. Install [Docker and the Supabase CLI](https://supabase.com/docs/guides/local-development/cli/getting-started). Use Node.js 22.14 or later in the 22.x series, or 24.x, and npm 10 or 11. From the repository root, run `npm ci` and copy [`.env.example`](../../.env.example) to `.env.local`.
2. [`supabase/config.toml`](../../supabase/config.toml) enables Google in local Supabase Auth and reads `SUPABASE_AUTH_EXTERNAL_GOOGLE_CLIENT_ID` and `SUPABASE_AUTH_EXTERNAL_GOOGLE_SECRET`. To test studio sign-in, set both variables in the Supabase CLI environment **before** starting Supabase. Setting them only in the Next.js `.env.local` file is not enough. If you only need the public blog or tests that do not use OAuth, set `enabled = false` under `[auth.external.google]` in your local copy of the config. Do not commit that change.
3. With Docker running, run:
   ```sh
   supabase start
   supabase migration up --local
   supabase status
   ```
   The API normally runs at `http://127.0.0.1:54321` and Supabase Studio at `http://localhost:54323`. Use the URL and keys reported by **your** `supabase status`. Identify the public key (anon or publishable) and the administrative key (service role or a secret key compatible with the Supabase client).
4. In `.env.local`, set both public Supabase variables and `SITE_URL=http://localhost:3000`. Set `SUPABASE_SERVICE_ROLE_KEY` only for the worker and server-side features that need it. Original publication, résumé and settings do not need a provider or worker. See the table below.
5. Run `npm run dev` and open `http://localhost:3000/pt`. For `/studio`, complete the Auth setup below. If you change keys or OAuth settings, restart the service that reads them.

To recreate **only a disposable local database** and reapply migrations, run `supabase db reset --local`. This deletes local data and users; provision your test accounts again afterward. Do not run a reset against a hosted project.

## 2. Configure environment variables

| Variables | Where to get them or what to set |
| --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` | URL and public key for the same Supabase instance. Use `supabase status` locally or the Supabase project settings for a hosted instance. These are the only variables in this table that should have the `NEXT_PUBLIC_` prefix. |
| `SUPABASE_SERVICE_ROLE_KEY` | Administrative key for that same instance. Server-only; required by the worker and administrative operations. Never put it in browser code, issues, or logs. |
| `SITE_URL` | Required app origin without a path: `http://localhost:3000` locally or `https://<domain>` when hosted. Used for OAuth, canonical URLs, links in distributed content, and auth-cookie security. Hosted HTTP origins and missing/invalid values fail closed. |
| `GEMINI_API_KEY`, `GEMINI_MODEL` | Optional. A [Google AI Studio key](https://ai.google.dev/gemini-api/docs/api-key) and a supported [Gemini Flash model](https://ai.google.dev/gemini-api/docs/models) enabled for your account, such as `gemini-2.5-flash` if available. These are not your Google sign-in credentials. |
| `TAVILY_API_KEY` | Optional. A [Tavily key](https://docs.tavily.com/documentation/api-reference/endpoint/search) and a configured search price enable source-backed factual checking. Without them, Gemini editorial review can still run; the factual phase reports search unavailable. |
| `AI_MONTHLY_BUDGET_MICROUSD`, `AI_INPUT_MICROUSD_PER_MILLION`, `AI_OUTPUT_MICROUSD_PER_MILLION`, `AI_SEARCH_MICROUSD_PER_REQUEST` | Integers in millionths of a US dollar (US$0.01 = `10000`). The monthly budget must be greater than zero. For Gemini review configure the budget and both token rates. Configure the search rate to enable Tavily, using the actual price per request. Enter zero for a unit price only if that usage is covered. The app estimates costs; this is not a provider billing limit. |
| `WORKER_SECRET` | Private random secret of at least 32 characters. In a hosted environment, put the same value in Supabase Vault. Use a different secret per environment. |
| `APP_ENV` | Set `development` locally, `preview` in preview deployments and `production` only in the production deployment. Unset or unrecognized values cannot send live. Set this explicitly when upgrading: `VERCEL_ENV` no longer enables live delivery. |
| `BUFFER_API_KEY` | Optional server-only Buffer API key. For production, set it only in the hosted server environment (Vercel Production if hosted there). For local testing, use a separate test key in `.env.local`. Do not store it in Supabase Vault. |
| `BUFFER_LIVE_ENABLED` | Non-secret switch, off by default. Live delivery requires literal `true`, an eligible environment and owner activation for selected channels. Production requires `APP_ENV=production` in a Next.js production runtime; preview is draft-only. |
| `BUFFER_ALLOW_LOCAL_LIVE` | Extra opt-in for `APP_ENV=development` with `npm run dev` and `BUFFER_LIVE_ENABLED=true`. Use only with an isolated test database, key and channel. Leave unset or false elsewhere. |

Generate a different worker secret per environment. For example:

```sh
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

Store secrets in `.env.local`, the appropriate Vercel environment, or Vault as applicable. Do not send secret values in chat or commit environment files.

## 3. Configure Google sign-in and the owner

There are **two different callbacks**. Google redirects to **Supabase**; Supabase redirects to **Next.js**.

| Environment | Authorized redirect URI in Google Cloud | Allowed redirect URL in Supabase Auth |
| --- | --- | --- |
| Local | `http://127.0.0.1:54321/auth/v1/callback` (match the API origin your client uses) | `http://localhost:3000/auth/callback` |
| Hosted | Copy the callback displayed in the Supabase Google provider settings, usually `https://<project-ref>.supabase.co/auth/v1/callback` | `https://<domain>/auth/callback` |

1. In Google Cloud, create a **Web application** OAuth client. If the consent screen is in testing mode, add the owner's Google account as a test user. See [Supabase's Google OAuth guide](https://supabase.com/docs/guides/auth/social-login/auth-google).
2. In hosted Supabase, enable Google under **Authentication → Providers**, enter the Google client credentials, and open **URL Configuration**. Set Site URL to the same value as `SITE_URL` and add the exact callback to the allowed redirects. For local Supabase, use the [config file](../../supabase/config.toml) and variables from [local setup](#1-run-locally).
3. Leave public sign-ups disabled. Under **Authentication → Users**, provision the owner with the same email address as their Google account and verify the identity. In the SQL Editor for the correct instance, insert **only** that account's Auth UUID:
   ```sql
   insert into public.owners (user_id)
   values ('VERIFIED_AUTH_UUID')
   on conflict (user_id) do nothing;
   ```
4. Open `/login` on the same host as `SITE_URL` (locally, use `localhost`, not `127.0.0.1`). Confirm that the owner reaches `/studio` and that anonymous visitors cannot access it.

## 4. Deploy on Vercel

1. Create separate Supabase projects for **staging** and **production**. Apply the migrations in `supabase/migrations/` before using each project. Confirm the linked project reference before pushing. For an existing Readline
   database, first [reconcile the ledger and rehearse the upgrade](#7-upgrade-to-buffer).
   Execute the final push only in the approved environment and rollout window:
   ```sh
   supabase login
   supabase link --project-ref <PROJECT_REF>
   supabase db push --linked --dry-run
   supabase db push --linked
   ```
   Run against staging first. Make and test a backup before any existing database upgrade.
2. In [Vercel](https://vercel.com/docs/builds), choose **Add New → Project** and import the GitHub repository. Select **Next.js**, keep the repository root as the Root Directory, and choose a [Node.js version](https://vercel.com/docs/functions/runtimes/node-js/node-js-versions) compatible with `package.json`, such as 24.x if available. You do not need `vercel.json` for this setup.
3. Set [environment variables](https://vercel.com/docs/environment-variables) in the Vercel project settings. Point **Preview** at the staging database and credentials and **Production** at the production equivalents. Use a stable HTTPS staging URL to test OAuth and the worker: changing URLs requires updating the callbacks and `SITE_URL`. Keep production secrets out of Preview. Redeploy after changing environment variables.
4. Push to a test branch and open the Preview deployment. The Vercel Git integration normally deploys non-production branches to Preview and the configured production branch (for example, `main`) to Production. Before merging, run the [manual smoke test](testing.md#manual-smoke-test) in staging.
5. On the final domain, confirm that `SITE_URL`, OAuth callbacks, and public links use the same origin. If you add a domain later, update the settings and redeploy.

The app sends HSTS (`max-age=31536000`, without subdomain or preload directives)
when a production build has an HTTPS `SITE_URL`. Local HTTP builds omit it.
Do not cache the rendered HTML at the CDN: its enforced Content Security
Policy must match the fresh nonce in the theme and Next.js scripts. Studio,
login, API and OAuth callback responses are non-cacheable. The policy allows
inline CSS for existing editorial and Studio styles; it does not allow
un-nonced inline scripts in production. If an OAuth provider's redirect origin
changes, verify the exact chain and browser behavior before updating the CSP.

## 5. Optional: set up the hosted worker

Skip this section if you do not use optional AI review or Buffer distribution. Settings and résumé never enqueue jobs. Supabase calls the worker over HTTP; Vercel Cron is not needed. In the [Vault](https://supabase.com/docs/guides/database/vault) for the **same** Supabase instance, create:

- `blog_worker_url`: the exact HTTPS URL, for example `https://<domain>/api/internal/worker`, without a trailing slash or query string.
- `blog_worker_secret`: the same value as `WORKER_SECRET` in the Vercel deployment.
- `blog_worker_buffer_enabled`: optional non-secret switch. Set it to literal `true` to wake the worker for due Buffer work, after verifying the key and draft-mode connection. Leave it absent or off when Buffer is not in use. It is not a live-send switch; review can wake the worker independently.

Run [`scripts/configure-worker.sql`](../../scripts/configure-worker.sql) in the SQL Editor. It enables required extensions and schedules `blog-ia-worker` once per minute. The schedule checks the database for due work; it does not call Buffer every minute while idle. After applying migration 0053, rerun the script once on existing installations to update the named schedule. Archive and delete cleanup can wake the worker on its own, even when no review or new distribution is queued. Post status and connection health use separate polling cadences. Verify the schedule in [Supabase Cron](https://supabase.com/docs/guides/cron) and make sure **Supabase can reach the route**. Vercel Deployment Protection can block the POST even with the correct Bearer secret. Do not disable protection on a Preview deployment that contains private data; use a suitable test environment instead.

The function declares `maxDuration = 60`. Check the [Vercel function limits](https://vercel.com/docs/functions/limitations) for your plan. If jobs stay queued, verify the domain and Supabase project, make sure the environment and Vault secrets match, check Cron and function logs, and confirm that the Supabase project is active. To run the worker locally without Cron, see [Run the worker locally](testing.md#run-the-worker-locally).

## 6. Verify résumé publishing

Apply `0011_professional_blog.sql` before deploying the public redesign. The migration generates summaries for existing article publications and adds private résumé drafts and public releases. Apply `0012_site_identity.sql` before deploying the editable site identity. It keeps the current wordmark, browser title suffix, and bilingual homepage slogans as defaults.

In staging, verify that an existing paired résumé still preserves its exact
frozen release; the public CV renders the recorded meaningful original at
`/pt/resume`. The former `/en/resume` redirects to that same page. In
`/studio/resume`, save the one draft and verify the public release remains
unchanged. Publish it explicitly, check its actual content language, and
confirm only `/pt/resume` is listed in the sitemap. After withdrawal, the
canonical page no longer exposes the released text. A signed-in non-owner
cannot open the editor or access private history.

## 7. Upgrade to Buffer

1. Verify the linked project, actual schema and applied migration ledger. For the current app, from **0028**, the dry run must list `0029_buffer_distribution` and `0030_configurable_footer`. From **0025**, expect `0026_editorial_review`, `0027_publication_outbox`, `0028_retire_builtin_distribution`, `0029_buffer_distribution`, and `0030_configurable_footer` in order. For any other baseline or mismatch, reconcile it explicitly before applying. Never rewrite or reapply historical migrations or strip their transactions. After an interrupted apply, inspect both schema and ledger before retrying.
2. Rehearse the upgrade and rollback on disposable staging using an encrypted, verified full backup. Record public URLs and publication hashes, event UUIDs and version watermarks, unresolved leases/sends, usage reservations and receipts. An [editorial content archive](restore.md) is not a full rollback. Keep real destinations disabled and production secrets out of staging.
3. At the authorized cutover, quiesce writes and dispatch: pause Studio publication writes, unschedule `blog-ia-worker`, stop manual calls and disable old n8n intake, approval, send triggers, and containers. Block old worker and connector endpoints, including prior deployment URLs. Drain in-flight requests and reconcile unresolved legacy outcomes independently. Stop legacy containers without deleting volumes (do not use `down -v`); keep their databases and receipts secured for recovery.
4. Apply only the verified pending migrations and deploy their matching app together. Migration 0029 fences all old events as legacy without changing their identities, version watermarks, receipts or spend. No old event becomes a Buffer send. Verify removed endpoints/RPCs cannot send and the old deployment is inaccessible before reopening writes. On the authorized deployment, remove `N8N_WEBHOOK_URL`, `N8N_WEBHOOK_SECRET` and `PUBLICATION_STATUS_SECRET` from Vercel and the old `blog_worker_outbox_enabled` switch from Vault. Retire old credentials in their issuing services and revoke/disconnect the legacy social OAuth grants manually when no longer required. Removing env vars or application code does not revoke OAuth. Do not print old or new secret values during verification.
5. Smoke-test disabled distribution, the public archive and historical URLs, owner isolation, exact revision publication, restored receipt history and no historical replay. Reinstall the worker schedule. Verify [Buffer in draft mode](testing.md#test-buffer-drafts-locally) on disposable content before any separately authorized production activation. Publishing, Settings and CV do not depend on Buffer. A release or a previous draft approval is not authorization for live posting.
6. If rollout fails, pause writes and dispatch again. Prefer a reviewed forward fix. For recovery, use the verified full backup and matching app in isolation; reconcile writes, spend, versions, and external receipts since the cutoff. Do not run legacy workers against the upgraded DB, reset a send latch or re-enable any connector until reconciliation is complete.

## 8. Configurable footer

Apply `0030_configurable_footer.sql` before deploying the matching Studio and public site. From 0029, it is the only new migration. The existing author credit is retained until an owner saves a custom footer from **Configurações → Identidade do site**, and an empty text hides the credit without hiding the navigation links. The older v4 settings contract remains compatible during the rollout.
