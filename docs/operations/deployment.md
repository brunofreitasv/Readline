# Setup and deployment

Readline runs on Next.js and Vercel. Supabase provides the database, authentication, and job queue. Start with the blog and the studio; add Gemini, Tavily and n8n only for optional review, factual checking and distribution.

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
| `N8N_WEBHOOK_URL`, `N8N_WEBHOOK_SECRET` | Optional. Use the exact HTTPS production ingress webhook URL (no credentials, query, fragment, or redirect) and its Header Auth bearer. Missing/invalid config leaves events pending without consuming attempts. |
| `PUBLICATION_STATUS_SECRET` | Required for n8n delivery, independent of ingress and worker secrets. n8n uses this bearer to check whether the event still matches the current public article. See [integration details](integrations.md). |

Generate a separate value for each bearer and environment. The n8n ingress and status values must each use 32–512 visible ASCII bytes; do not reuse either as the worker secret. For example:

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
   database, first [reconcile the ledger and rehearse the upgrade](#7-upgrade-from-schema-0025).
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

Skip this section if you do not use optional AI review or n8n event delivery. Settings and résumé never enqueue jobs. Supabase calls the worker over HTTP; Vercel Cron is not needed. In the [Vault](https://supabase.com/docs/guides/database/vault) for the **same** Supabase instance, create:

- `blog_worker_url`: the exact HTTPS URL, for example `https://<domain>/api/internal/worker`, without a trailing slash or query string.
- `blog_worker_secret`: the same value as `WORKER_SECRET` in the Vercel deployment.
- `blog_worker_outbox_enabled`: optional non-secret switch stored with the Cron configuration in Vault. Set it to the literal `true` only after the Readline n8n delivery configuration and receiver have been verified. Leaving it absent or setting it to `false` prevents pending outbox work alone from waking the endpoint; review work remains eligible and unconfigured delivery consumes no attempts.

Run [`scripts/configure-worker.sql`](../../scripts/configure-worker.sql) in the SQL Editor. It enables the required extensions and schedules `blog-ia-worker` once per minute. It calls the app for due outbox work when explicitly enabled, or for eligible review work. A worker tick can process one step from each queue independently; an active review lease does not block distribution. Verify the schedule in [Supabase Cron](https://supabase.com/docs/guides/cron) and make sure **Supabase can reach the route**. Vercel Deployment Protection can block the POST even with the correct Bearer secret. Do not disable protection on a Preview deployment that contains private data; use a suitable test environment instead.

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

## 7. Upgrade from schema 0025

1. Verify the project reference, schema and migration ledger before an approved apply. The baseline for this release is **0001–0025 already applied**; the dry run must list exactly `0026_editorial_review`, `0027_publication_outbox`, and `0028_retire_builtin_distribution`. Stop for a different baseline or mismatched schema and reconcile it explicitly. Do not replay applied migrations, strip transaction boundaries, or mark SQL applied based on a filename or partial schema match. After an interrupted push, inspect both the schema and ledger before retrying.
2. Rehearse on a disposable staging copy using an encrypted full recovery backup. Record public URLs, publication hashes, pending jobs, spend reservations and old delivery receipts. Compare the restored state before relying on it. An [editorial content archive](restore.md) is not enough for rollback. Keep real destinations disabled and production secrets out of staging.
3. Quiesce **before** applying SQL: pause Studio writes, disable `blog-ia-worker` and any other scheduler/manual worker invocation, block access to old worker/LinkedIn routes (including old deployment URLs), and wait for in-flight requests to drain. Check unresolved LinkedIn outcomes independently; an already-dispatched request cannot be recalled. Turn off n8n processing/approval/send triggers until the environment is reconciled. Do not reset queue state or assume ambiguous sends failed.
4. Apply only the three missing migrations, deploy the matching app and remove old deployment access before reopening Studio writes or dispatch. 0028 closes the old send/export/adaptation paths and retires queued work without deleting receipt history or treating uncertain sends or spend as refunded. Remove unused LinkedIn configuration from the new deployment; removing the application flow does not revoke provider-side authorization. Publishing, Settings and CV do not need AI or n8n.
5. Smoke-test the public archive, native article URLs and historical editions, owner/non-owner separation, exact revision publication and disabled legacy endpoints. Check old receipt/uncertainty preservation and that no historical release was enqueued. Then configure [n8n in dry-run](integrations.md), bind the three distinct secrets, reinstall the updated Cron schedule, and validate one new original and one update on disposable content. **Do not enable live X or attach an X account.** The initial release is not approval to publish to a social account.
6. For a failed rollout pause writes and all dispatch again. Prefer a reviewed forward fix. For recovery, restore the verified pre-upgrade DB and matching app separately, reconcile writes/spend/receipts made during the window, and keep legacy send and X dispatch disabled until reconciled. Do not put old worker/app code against the new DB or reverse the migration destructively. Switching to a content-only restore is not a queue rollback.
