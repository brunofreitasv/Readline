# Editorial AI and n8n distribution

Gemini review is optional. When a Tavily key and search rate are configured, the factual phase can use returned snippets as evidence. The Studio identifies that evidence as snippets, not full-page verification; an unavailable search is not a successful fact check. An author can publish the exact saved original without either provider. Review knows about article drafts; n8n only receives an explicitly published snapshot, never a draft, review findings, or an account credential.

## Connect a dry-run instance

Follow the [pinned n8n setup and operator guide](../../automation/n8n/README.md). Readline uses three distinct server-side bearers: the worker for dispatch, the webhook credential for n8n ingestion, and the status credential for n8n’s read-only preflight. Set the public origin to the exact HTTPS `SITE_URL`; coordinate origin changes before dispatching immutable old-origin events. The status endpoint is `GET /api/internal/publication-event/<eventId>`. It returns only `eventId` and `current`, is non-cacheable, and requires its own bearer. An unavailable check fails closed.

An exact HTTP 202 acknowledgement means the inbox committed the event, not that a summary exists or a post was sent. An initial event can generate a preview automatically; a still-current update generates its own preview and requires explicit approval of the event ID, channel, and preview hash using the separate operator bearer in n8n. An intermediate update may be superseded before a preview is generated. Even approved updates do not post in dry-run. Keep the X node disabled, `liveX:false`, and the account disconnected. n8n’s optional Gemini credential and charges are separate from Readline.

## Recovery behavior

A worker claim leases the event for **30 seconds**. A crashed worker can be reclaimed once that lease expires, subject to the next scheduler tick. Explicitly recorded uncertain webhook outcomes retry with exponential backoff starting at 30 seconds (30, 60, 120, then 240 seconds between attempts), at most five attempts per batch. An invalid envelope fails without outbound retry. Manual retry is available only for the current failed event and sends the same identity and frozen envelope. A lost acknowledgement can occur after commit; the inbox deduplicates the same event rather than creating another preview. An ambiguous **destination** send is different: never retry it automatically or reset its one-time send latch; reconcile it in n8n against the destination.

LinkedIn/Substack posting and export tools formerly built into the Studio are retired. Historical records are retained, and the public LinkedIn profile link is unaffected. The cutover does not claim to revoke old provider authorizations. See [deployment](deployment.md#7-upgrade-from-schema-0025) and [restore](restore.md) before changing a production environment.
