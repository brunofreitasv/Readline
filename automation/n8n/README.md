# Readline → n8n → X

The committed workflows target **n8n 2.50.11**, import without Git sync, and are **inactive and dry-run by default**. Readline publishes independently; a webhook acknowledgement means only that n8n stored the immutable article event. No draft or account credentials cross the article webhook. X receives only the final post text when explicitly enabled, not the article Markdown. No image is downloaded or uploaded; null or valid optional same-origin image metadata uses the text/link-preview path.

## Local interactive testing

For Windows/Docker Desktop, use the [automated local rehearsal](local/README.md): isolated database, local HTTPS, generated credentials, imported workflows and simulated Gemini with no real social send. Do not follow the production HTTPS deployment steps below for a local-only test.

## Set up an isolated instance

1. Configure the reverse proxy to accept HTTPS, bound bodies to 1 MiB, avoid logging bearer headers and bodies, and limit editor/API access to operators. Expose only the intended production webhooks, with the approval path additionally behind the operator network where practical. Use a stable `WEBHOOK_URL` and a distinct operator URL. n8n listens on localhost in the sample; the inbox DB is not published. Generate separate values for each secret before starting Compose. The two named volumes persist the independent n8n application and inbox stores.
2. Start from this directory with `docker compose up -d`. The inbox schema initializes on an empty database. For an already-initialized inbox, pause the processor and wait for active executions to drain, apply reviewed `inbox.sql` (`/docker-entrypoint-initdb.d/10-inbox.sql` in Compose) and rerun `grant-runtime.sql` before importing the matching workflow, then republish and resume. Do not delete volumes or reset rows from earlier attempts. Create a dedicated runtime login and grant only the listed functions:

   ```sh
   docker compose exec inbox psql -U readline_inbox_owner -d readline_inbox
   ```

   ```sql
   CREATE ROLE readline_n8n_workflow LOGIN;
   \password readline_n8n_workflow
   \i /sql/grant-runtime.sql
   ```

   Choose a strong runtime password and enter it as the n8n Postgres credential. The Compose demo uses a DB superuser for first initialization/admin; never use that credential in a node. In a managed database, own the inbox schema/functions with a dedicated trusted role, use TLS with certificate verification, and keep operational readers separate from the workflow role.
3. Create credentials in the n8n editor (values never go in workflow JSON or Site config). Bind them to the nodes after import: imported IDs below are placeholders, not credentials. Credential names should not contain secrets.

   | Placeholder | Type/header | Value |
   |---|---|---|
   | `RdlDistInboxDb01` | Postgres | `inbox:5432`, database `readline_inbox`, login `readline_n8n_workflow`; no Supabase keys |
   | `RdlDistEventAuth` | Header Auth / `Authorization` | `Bearer <N8N_WEBHOOK_SECRET>`, match Readline |
   | `RdlDistStateAuth` | Header Auth / `Authorization` | `Bearer <PUBLICATION_STATUS_SECRET>`, match Readline |
   | `RdlDistApprAuth1` | Header Auth / `Authorization` | A separate operator-only `Bearer <APPROVAL_SECRET>` |
   | `RdlGeminiHeader1` | Header Auth / `x-goog-api-key` | Separate Gemini key; summarization can incur charges once connected |
   | `RdlDistTwitter01` | X OAuth2 API | Only for separately authorized live use; never reuse a Readline or administrator credential |

4. Import and bind before publishing. CLI imports in a fresh dedicated instance:

   ```sh
   docker compose exec -u node n8n n8n --version
   docker compose exec -u node n8n n8n import:workflow --separate --input=/workflows
   ```

   Reuse the stable IDs only for these workflows. In **Site config**, set `publicOrigin` exactly to Readline's public HTTPS origin, no trailing slash, and `statusOrigin` to the fixed HTTPS Readline endpoint's origin. Do not derive either from the article. Set the fixed Gemini URL/model in the processor only if intentionally changing it. Leave `liveX:false`. Bind the Postgres and header credentials in every workflow. Leave the shipped X request node disabled and its credential unconfigured.

   Publish using the editor, or stop/restart the service for an offline CLI publish. For `docker compose run`, pass the subcommand directly after the service name: the [pinned image entrypoint](https://github.com/n8n-io/n8n/blob/n8n%402.50.11/docker/images/n8n/docker-entrypoint.sh) already invokes the `n8n` executable.

   ```sh
   docker compose stop n8n
   for id in RdlDistIngest001 RdlDistApprove01 RdlDistPreview01; do
     docker compose run --rm --no-deps -u node n8n publish:workflow --id="$id"
   done
   docker compose start n8n
   ```

5. Readline uses `N8N_WEBHOOK_URL=https://automation.example/webhook/readline-publication-v1` (no query, fragment, or redirects), and distinct 32–512-byte bearer secrets for ingress, status and worker auth. The exact success reply is HTTP 202 `{"accepted":true,"eventId":"<same UUID>"}` after SQL commits, including for exact duplicates and first-time delivery of outdated events. Reused IDs with changed content and reused article versions with a different event return 409. Malformed article or URL is not acknowledged. Readline currently emits `imageUrl:null`. If a later producer supplies malformed non-null image metadata, both Readline’s sender and the n8n ingress treat the envelope as invalid under v1; neither silently rewrites the immutable event. Null or valid metadata still yields text/link preview only. No image is downloaded or uploaded.

## Review and approve updates

The scheduled processor takes one preview and one destination claim per minute; manual execution offers the same resumable path. On an isolated dry-run instance, use the editor's manual trigger. Alternatively, stop the service, run `docker compose run --rm --no-deps -u node n8n execute --id=RdlDistPreview01` to execute the imported draft once, then restart the service. CLI execution can print input and intermediate bodies, so do not use it in shared logs, and inspect the saved settings before invoking it (CLI uses the current draft, not necessarily the published version). It verifies the current release before reserving a model attempt. If that check is unavailable, it defers for at least one minute without spending a model attempt; it resumes automatically if the release is still current. Rapid publication updates or withdrawal may skip intermediate previews, but their Readline outbox events are still recorded. The Gemini request contains only published title, locale, and Markdown. It validates structured summary/hook, rejects model-generated links, hashtags and mentions, limits the combined copy to 120 Unicode code points (at most 240 weighted X characters, plus separators and the canonical 23-weight URL), and retries invalid or unavailable model output up to three attempts. Locale is explicitly instructed and stored; the system cannot prove the prose is faithful or in the correct language. Reviewers should check both. The exact canonical link is appended once.

Use an inbox administrator or a narrowly granted operator read-only role (not the workflow credential) to see previews, for example:

```sql
SELECT event_id, state, preview->>'text' AS exact_text,
       preview_hash, approved_at, result, post_url
FROM readline_distribution.x_destination
WHERE preview IS NOT NULL;
```

After reading the exact preview, the owner may POST `{"eventId":"<UUID>","channel":"x","previewHash":"<64 lowercase hex>"}` to `/webhook/readline-approve-x-v1` with the separate operator bearer. The preview hash binds the entire persisted JSON preview, including event ID, channel and exact text. The approval checks Readline's fresh current status and the inbox watermark, rejects wrong hashes, withdrawn or superseded events, and is idempotent for the exact still-current approval. An unavailable status endpoint fails closed. Approving an update in dry-run never authorizes a later live post of that dry-run preview.

## Live safety and reconciliation

Do not enable `liveX` or connect a real X account during initial rollout or tests. Before a separately reviewed release, drain/reconcile the dry-run backlog and pending old events, confirm X App write privileges, account, OAuth2 authorization and pricing/limits, and bind the X OAuth2 credential and enable the X request node. The official `POST https://api.x.com/2/tweets` uses n8n's X OAuth2 credential with fixed URL, bounded timeout, no redirects, and no node-level retry. This HTTP Request form retains the status code needed to distinguish explicit rejection from ambiguity. Check which scopes the X credential requests; the pinned n8n credential includes permissions beyond tweet creation, so use a dedicated app/account approved for those permissions rather than a personal unrestricted connection.

With live explicitly enabled in the published processor (and also in the approval workflow for new update approvals), the first event can be queued for X automatically. Updates must still pass exact approval. Immediately before sending, the processor confirms the exact current public event via the dedicated status API, rechecks the n8n watermark, and atomically moves the destination to `sending`. Only the worker holding this one-time SQL latch invokes the X request node. Within that invocation, n8n’s OAuth2 helper can refresh the token and make another HTTP request after an explicit 401; it does not re-arm SQL or retry an ambiguous posting response. A clear 201 with an ID persists the receipt; a final 400/401/403/404/422/429 is terminal `failed`; unexpected response, timeout, crash or receipt persistence failure becomes `uncertain` (a subsequent processor tick recovers expired `sending`). No automatic resend of an uncertain post or automatic remote deletion. Reconcile a failed/uncertain attempt against the X account and logs before deciding what to do; do not reset its SQL latch. Never retry from a failed node, replay an armed execution, or execute the X node in isolation. For maintenance, start a fresh execution from the processor trigger so it must obtain a new eligible claim. There is no cross-service transaction: a withdrawal or update after the final check can race an already-authorized send.

Version the original export JSON and its generator together. Back up the inbox together with Readline outbox UUIDs/watermarks and n8n credentials/encryption key separately. Restoring only Readline content does not restore event UUIDs or version watermarks; reconcile before reusing an old inbox. If an origin changes, drain old immutable events before rotating the receiver allowlist. In production avoid n8n execution history capture, payload logging and manually pinned data; use inbox state and aggregate metrics.

## Local verification

```sh
node automation/n8n/generate-workflows.mjs
node --test automation/n8n/tests/workflows.test.mjs
# Install actual n8n@2.50.11 in a scratch prefix and provide a local PostgreSQL
# distribution (bin/initdb, bin/postgres, lib) and the pg npm package.
N8N_BIN=/path/to/node_modules/.bin/n8n \
PG_NATIVE=/path/to/postgresql \
PG_MODULE=/path/to/node_modules/pg \
node automation/n8n/tests/runtime.mjs
```

Run on Node 24. The test creates disposable PostgreSQL and n8n instances on localhost, imports workflows through the real CLI, publishes stable IDs, and calls the **production** webhook paths with synthetic fixtures. Test copies point Gemini/status to loopback, add a fixture-only trigger for controlled processing, and use a dummy OAuth2 credential on the unreachable X node in dry mode. The dry-run also saves, publishes, updates and withdraws an original via actual owner RPCs in a separate native Readline DB, migrates it through 0028, drives the real delivery sender with SQL claim/prepare/finish, and checks current status via SQL. It confirms a lost ACK duplicates neither the event nor a preview. A second phase points only the authorized X request/credential to a loopback stub, without changing gates, receipt parsing or durable state; HTTP 500 and actual transport timeout are uncertain, without replay. The loopback X test does not exercise the OAuth2 refresh path. This rehearsal does not authorize a real Gemini request, X connection, X post, deployment, or production import.

Set `READLINE_N8N_BROWSER=1` on the same command to add the continuous dry-run from the production Chromium Studio fixture to n8n. Set `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` if not using Playwright’s installed browser. Run from the repo root in a clean test worktree with no production environment files, and keep ports 3039 and 54389 free. It uses the browser’s actual PGlite outbox and the real Readline sender; Auth and the review findings are synthetic. The separate native database rehearsal still runs.
