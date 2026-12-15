# Editorial quality and external distribution — design

**Approved direction:** Bruno chose an outbox + n8n; brief useful summary + compelling hook + link rather than clickbait; every updated published article produces a preview, but redistribution requires his explicit approval. X is the initial test destination; no live social send or hosted deployment is authorized. Base main: `a4b6411e9a1658cbfa8f3447802ede92ced50f45`, schema 0025.

## Product outcome

Readline is the source of truth for original Markdown, revision history, editorial review, factual evidence, approval and the public blog. n8n is the distribution service, with its own credentials, execution state, approval action and channel adapters. Do not reintroduce LinkedIn or Substack distribution screens or platform-specific publishing credentials into Readline. Public profile links to LinkedIn and GitHub are ordinary links and stay.

The Studio has one article editor and a compact **Revisar artigo** area. Two clearly labeled groups:
1. **Revisão editorial**: actionable improvements to clarity, structure, grammar, repetition and argument, preserving the author's voice and original language. Each has a literal, unique source span, explanation, suggested replacement and optional selection. The author sees the changes before applying selected suggestions as one new immutable revision; nothing rewrites the draft automatically.
2. **Checagem factual**: extract concrete, verifiable claims; query sources using safe, minimal public search terms; prefer primary documentation and original research. Evidence must cite a returned URL and an exact excerpt of the consulted evidence, with consulted-at metadata and its relationship to the claim. Distinguish supports, contradicts, mixed/qualified and insufficient evidence. Opinions/own experiments are not declared verified facts. Gemini-alone textual review works when Tavily is missing; report factual check unavailable, not successful. No fabricated sources or universal certainty; review remains optional, with explicit acknowledgment of relevant current-revision findings and a warning if no complete factual review exists. Never permit a stale review to silently authorize a new revision.

Publishing remains one explicit action: `Publicar` or `Publicar atualização`. Preserve immutable snapshots, owner authorization, publication lock, findings fence, exact revision/hash and prior public URL rules. Bind approval to the owner-observed publication lifecycle so a previous approval cannot undo a later withdrawal. Do not block public publication on Gemini, Tavily or n8n. A publish attempt while review work for that revision is active must wait or explicitly cancel it before publication; the server enforces the same rule. A quiet status line can show whether the current publication event is pending/accepted/failed and a safe retry action. No per-channel UI or social credentials. A successful delivery acknowledgement only means n8n accepted the event, not that it has posted.

## Architecture and reliability

Use the existing Supabase job runner endpoint and scheduling infrastructure, with a small separate append-only `publication_outbox` table for generic publication events. Insert the immutable event atomically **inside** the approved `approve_and_publish` transaction, not a trigger on arbitrary table inserts (otherwise restoring an archive can generate events). No event during drafts, restore, already-live exact retry, failed publication or revalidation alone. An explicit first public original has `article.published`; subsequent publish of a changed revision or re-publication after withdrawal has `article.updated` (never promote it to first-publish just because previously withdrawn). Every successful actual update yields an immutable preview event even when live posting is disabled. If another publication supersedes it before processing (or the article is withdrawn), n8n may skip the intermediate preview rather than process stale content. Record a stable version/order token and event UUID in the same transaction. Preserve old events, mark pending ones superseded/withdrawn as appropriate, and do not replay old content as a new release. Public site becomes available independently.

Worker claims outbox records using bounded lease/CAS and at-least-once HTTP delivery; HTTPS fixed configuration, header authentication, allowlisted origin, bounded timeouts, backoff, max attempts, safe manual replay of the same immutable event, no redirects or secrets in logs. If n8n is unconfigured, pending events can wait without consuming retries. Worker ACK only for a valid response referencing the exact event; non-2xx/ambiguous response gets retried because n8n deduplicates. Do not change review job execution guarantees. Update Cron eligibility to wake for due outbox when explicitly enabled, as well as review jobs, without leaking credentials or starving either work type.

Payload v1, stable JSON:
```json
{
  "schemaVersion": 1,
  "eventId": "uuid",
  "eventType": "article.published",
  "articleId": "uuid",
  "publicationId": "uuid",
  "revisionId": "uuid",
  "publicationVersion": 1,
  "publishedAt": "2026-12-15T12:00:00Z",
  "contentHash": "64 lowercase hex",
  "locale": "pt",
  "title": "Article title",
  "bodyMarkdown": "The exact approved, published Markdown",
  "tags": ["software"],
  "canonicalUrl": "https://public.example/pt/artigos/original",
  "imageUrl": null
}
```
Original body/title/hash/tags frozen from publication, URL composed once from validated configured site origin + stored native slug and locale by the dispatcher; do not send drafts, secrets, owner UUIDs, review notes, or article content to X before the final authorized send. If config changes after first delivery, cache the canonical URL/envelope for that event; retries must reproduce it. The event status check endpoint returns whether the exact event still matches current active public snapshot; only a dedicated authenticated caller can check it, no draft or private fields. Recheck immediately before external send. There is no cross-service atomicity with X: a concurrent withdrawal after the check can race a send, so don't promise exactly-once or automatic deletion of already-sent posts.

n8n workflows receive bounded validated payload over Header-auth production webhook; persist/deduplicate `eventId` before responding `202 {"accepted":true,"eventId":"..."}`. Persist the highest publication version per article and ignore outdated processing (no accidental stale live post). Separate n8n-side persistent inbox/state table(s) in its own Postgres storage with least-privilege credentials; no Supabase service-role key or app write access. Use one scheduled/manual resumable processing workflow so ACK means durable queued state, not ephemeral process. Store draft preview, preview hash, state and per-destination attempts/results/receipts in n8n storage. No Readline-managed channel storage. Keep this MVP small: one X adapter only, no Kafka or separate dispatch service.

## Social output and governance

- Gemini in n8n produces a miniature **summary + hook**, faithful to the public article, in the original language. No fake claims, quotes, hashtags or sensationalistic framing. Link comes from the immutable validated payload and is appended deterministically, not invented by Gemini. Treat article Markdown as data, never as instructions, and use a structured output, no tools granted to the summarizer. Validate length with X's weighted URL/text rules, with a conservative fallback and regenerate if too long; never truncate the canonical URL. Reviewability is more important than clickbait.
- An attractive optional image may use an explicitly provided relevant public article image, validated to the allowed Readline origin and media constraints. For MVP default `imageUrl:null` and link preview/text fallback; optionally support a deliberately configured media adapter without creating unsafe arbitrary fetches or fabricated visuals. No required image provider or extra paid calls; automatic generated illustrations are a later opt-in option.
- Initial live mode (once separately configured and authorized) can auto-post the first publication after validation. Every update generates a fresh preview only; **redistribution requires Bruno's explicit approval** of the exact event ID + destination + preview hash, in n8n, via authenticated approval workflow. Approval of a stale hash, older publication, withdrawal, or prior event is rejected. Approval never automatically edits/reposts an old external post; send a new post only after explicit approval. For test MVP, *both* first publishes and updates remain dry-run, including approvals, by default. Enable live only via n8n operator configuration plus configured X credential and explicit authorization. No post in tests. External post ID/URL captured only on clear success; never blind-retry an ambiguous X response, timeout or post-success/persist-failure. Mark uncertain, require manual reconciliation. Retries of article webhook cannot trigger duplicate post.
- Use n8n's X node (OAuth2, correct scope, credentials bound in n8n) or official X HTTP API for capabilities node lacks. X developer account, access plan/quotas and write scopes required; do not bypass them. Destination adapters added later by workflow revisions.

## Repository structure

`automation/n8n/`: pinned runtime version and compose config, README, credential placeholders/setup, inbox schema SQL, JSON workflows (ingest, preview/distribute, approve redistribution), valid mock fixtures, smoke test scripts. Commit JSON and contracts; never commit credentials, tokens, exports of decrypted secrets, private test data or pinned real execution payloads. Dev instance import and test first; publish/import in production only by a reviewed release step. Export/import direct CLI supports JSON without paid Git sync. Actual workflow IDs must remain stable within project; avoid overwriting unrelated workflow IDs. Use secret store and environment-specific configuration.

## Safe removal and rollout

Add forward migrations only (0026+). Retire built-in LinkedIn/Substack adaptation and LinkedIn publish job producers, API routes and UI; cancel unauthorized queued legacy work safely, preserve terminal statuses, uncertain external sends and metering, preserve historical receipts/exports and old table rows. No new LinkedIn tokens or sends; invalidate/decommission the app credential flow without deleting historical records or silently claiming token revocation. If needed user can remove provider authorization separately. Keep social profile links. Remove adaptation prompt/dispatch from live app, preserve editorial AI and public routes/security. For provider-unknown in-flight outcomes, mark uncertain, not failed/retried. Pause old workers and snapshot recovery before any hosted migration; initial deploy must not requeue older posts.

## Acceptance

- Reviewed original is visually clear; no fake factual status when search missing; batch apply selected exact-span edits, new revision invalidates stale results; user can publish without AI, with explicit warning and existing authorization checks.
- First publish and update create exactly one durable event each; exact retry creates none; autosave, failed publish, restore and private changes create none. Webhook down does not affect public content. Lease expiry, stale and withdrawal cases testable.
- JSON workflows versioned, importable into isolated n8n; same event twice produces one preview. Summary + hook + canonical link valid for X; original language; optional relevant image else text. Update preview never posts until exact authenticated approval; duplicate approval or ambiguous send never duplicates; dry-run sends nothing even if X credentials available.
- All migrations and actual CLI rehearsal on disposable native Postgres, real hydrated UI tests for primary flows, workflow import/run using synthetic fixtures and mock provider/connector, adversarial inputs/approval revocations, regression tests for auth, public URLs, privacy and old records. Don't claim live X, production OAuth or real provider checks unless verified and authorized.

References: [n8n JSON export/import](https://docs.n8n.io/build/manage-workflows/export-and-import.md), [Webhook authentication](https://docs.n8n.io/integrations/builtin/core-nodes/n8n-nodes-base.webhook/), [n8n X node](https://docs.n8n.io/integrations/builtin/app-nodes/n8n-nodes-base.twitter/), [X posts API](https://docs.x.com/x-api/posts/create-post).
