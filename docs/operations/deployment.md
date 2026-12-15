# Setup and deployment

Readline runs on Next.js and Vercel. Supabase provides the database, authentication, and job queue. Start with the blog and the studio; set up Gemini, Tavily, and LinkedIn only when you want to use those features.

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
4. In `.env.local`, set both public Supabase variables and `SITE_URL=http://localhost:3000`. Set `SUPABASE_SERVICE_ROLE_KEY` for the worker and administrative operations. See the table below.
5. Run `npm run dev` and open `http://localhost:3000/pt`. For `/studio`, complete the Auth setup below. If you change keys or OAuth settings, restart the service that reads them.

To recreate **only a disposable local database** and reapply migrations, run `supabase db reset --local`. This deletes local data and users; provision your test accounts again afterward. Do not run a reset against a hosted project.

## 2. Configure environment variables

| Variables | Where to get them or what to set |
| --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` | URL and public key for the same Supabase instance. Use `supabase status` locally or the Supabase project settings for a hosted instance. These are the only variables in this table that should have the `NEXT_PUBLIC_` prefix. |
| `SUPABASE_SERVICE_ROLE_KEY` | Administrative key for that same instance. Server-only; required by the worker and administrative operations. Never put it in browser code, issues, or logs. |
| `SITE_URL` | Required app origin without a path: `http://localhost:3000` locally or `https://<domain>` when hosted. Used for OAuth, canonical URLs, links in distributed content, and auth-cookie security. Hosted HTTP origins and missing/invalid values fail closed. |
| `GEMINI_API_KEY`, `GEMINI_MODEL` | A [Google AI Studio key](https://ai.google.dev/gemini-api/docs/api-key) and a supported [Gemini Flash model](https://ai.google.dev/gemini-api/docs/models) enabled for your account, such as `gemini-2.5-flash` if available. These are not your Google sign-in credentials. |
| `TAVILY_API_KEY` | [Tavily key](https://docs.tavily.com/documentation/api-reference/endpoint/search) for source-backed review. Translation and channel adaptation use Gemini, not Tavily. |
| `AI_MONTHLY_BUDGET_MICROUSD`, `AI_INPUT_MICROUSD_PER_MILLION`, `AI_OUTPUT_MICROUSD_PER_MILLION`, `AI_SEARCH_MICROUSD_PER_REQUEST` | Integers in millionths of a US dollar (US$0.01 = `10000`). The monthly budget must be greater than zero. Enter your actual prices per million tokens or per search as indicated. Enter zero for a unit price only if that usage is covered. The app estimates costs; this is not a provider billing limit. |
| `WORKER_SECRET` | Private random secret of at least 32 characters. In a hosted environment, put the same value in Supabase Vault. Use a different secret per environment. |
| `LINKEDIN_CLIENT_ID`, `LINKEDIN_CLIENT_SECRET`, `LINKEDIN_TOKEN_KEY`, `LINKEDIN_API_VERSION` | Optional. See the [LinkedIn guide](integrations.md) for scopes, the callback, key generation, and API versioning. |

Generate the worker secret locally, for example:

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

1. Create separate Supabase projects for **staging** and **production**. Apply the migrations in `supabase/migrations/` before using each project. Confirm the linked project reference before pushing:
   ```sh
   supabase login
   supabase link --project-ref <PROJECT_REF>
   supabase db push --linked --dry-run
   supabase db push --linked
   ```
   Run against staging first. For an existing production database, review the migration plan and [make a backup](restore.md) before applying changes.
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

## 5. Set up the hosted worker

Supabase calls the worker over HTTP; Vercel Cron is not needed. In the [Vault](https://supabase.com/docs/guides/database/vault) for the **same** Supabase instance, create:

- `blog_worker_url`: the exact HTTPS URL, for example `https://<domain>/api/internal/worker`, without a trailing slash or query string.
- `blog_worker_secret`: the same value as `WORKER_SECRET` in the Vercel deployment.

Run [`scripts/configure-worker.sql`](../../scripts/configure-worker.sql) in the SQL Editor. It enables the required extensions and schedules `blog-ia-worker` once per minute. It calls the app only when there is eligible work. Verify the schedule in [Supabase Cron](https://supabase.com/docs/guides/cron) and make sure **Supabase can reach the route**. Vercel Deployment Protection can block the POST even with the correct Bearer secret. Do not disable protection on a Preview deployment that contains private data; use a suitable test environment instead.

The function declares `maxDuration = 60`. Check the [Vercel function limits](https://vercel.com/docs/functions/limitations) for your plan. If jobs stay queued, verify the domain and Supabase project, make sure the environment and Vault secrets match, check Cron and function logs, and confirm that the Supabase project is active. To run the worker locally without Cron, see [Run the worker locally](testing.md#run-the-worker-locally).

## 6. Verify résumé publishing

Apply `0011_professional_blog.sql` before deploying the public redesign. The migration generates summaries for existing article publications and adds private résumé drafts and public releases. Apply `0012_site_identity.sql` before deploying the editable site identity. It keeps the current wordmark, browser title suffix, and bilingual homepage slogans as defaults.

In staging, open `/studio/resume`, choose PT or EN as the original, and save
only that version. Use **Preparar publicação** or supply the other version
manually. Check that companies, dates, skills, and ordering are unchanged and
review both versions. Publish and verify `/pt/resume` and `/en/resume` in a
private window. Edit and discard a later draft and verify that the previous
release stays live. Withdraw the release and confirm both pages show it as
unavailable and are removed from the sitemap. A signed-in non-owner must not
be able to open the editor.

## 7. Upgrade to bilingual authoring

1. On disposable staging, make and rehearse a backup at the current schema
   version. For recovery of Auth, queue/accounting and distribution, use your
   tested database recovery process too; the editorial archive is not complete.
   Keep workers stopped. Verify the public snapshots before upgrading.
2. Pause old Studio writes and the scheduler, and allow in-flight worker calls
   to drain before upgrading. Apply `0013_article_source_direction.sql`,
   `0014_article_preparation.sql`, `0015_content_translation_jobs.sql`,
   `0016_resume_translation.sql`, and `0017_settings_translation.sql` in order.
   These add directional article provenance and pair review, shared private
   translation requests, and the résumé and settings publication gates.
3. Migration 0013 cancels queued/running legacy article translations. It marks
   unresolved reservations for those jobs uncertain, not automatically refunded.
   Existing public URLs, frozen snapshots, manually saved translations, and
   completed jobs are retained. Reconcile uncertain costs before retrying.
4. Deploy the matching application and use the unchanged worker endpoint,
   bearer secret, schedule, and Gemini/budget configuration. Some old RPCs are
   revoked by these migrations; an old worker or app is not a suitable rollback
   on the upgraded database. Verify the gates in the
   [release evidence](../security/bilingual-authoring-validation.md) before
   enabling dispatch and before production rollout.
5. If rollback is needed, keep writes and workers paused. Recover the tested
   pre-upgrade database/schema and matching app in a separate environment,
   reconcile any post-backup writes and external outcomes, and verify before
   switching traffic. Do not run destructive reverse migrations or overwrite
   an occupied production database with the editorial archive.
