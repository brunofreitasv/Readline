# Editorial AI and Buffer distribution

Gemini review is optional. With Tavily configured, the factual phase can cite returned snippets, not full-page verification. An unavailable search is not a successful fact check. You can publish the exact saved original without either provider or Buffer.

## Connect Buffer

1. Use a dedicated blog-only Buffer account/organization. Connect X, LinkedIn and/or **Substack Notes** in Buffer, which handles social OAuth and token renewal. Readline does not support posting a full Substack newsletter or a Medium article; publish those manually.
2. Create a Buffer API key with the minimum scopes: `accountRead`, `postsRead`, and `postsWrite`. The key may have access beyond the channels selected in Readline; selecting channels is an app-level control. Use a separate test account/key. Keep `BUFFER_API_KEY` in the server's local `.env.local` for testing or the hosted server environment for production. Never put it in a `NEXT_PUBLIC_` variable, Supabase, source, browser or logs.
3. In Studio **Configurações → Distribuição**, check the connection, select only the verified channels you want, and enable distribution. The key and a healthy connection alone do not enable delivery. Keep `BUFFER_LIVE_ENABLED=false` for draft testing. Live delivery requires the [environment and server switches](deployment.md#2-configure-environment-variables), plus owner activation for the selected channels. After changing mode, restart or redeploy and save distribution settings again. Changing mode does not promote prior drafts, and enabling or adding a channel does not backfill history.

Buffer availability, channel count, queue limits and API quotas depend on your account and plan. Check Buffer's current [pricing](https://buffer.com/pricing) and your account before relying on the free tier; it does not imply unlimited API requests or scheduled posts. The existing Readline Gemini budget covers review and distribution preview generation. It estimates costs and is not a provider billing cap. No second Gemini key or distribution service is needed.

## Publish and check the result

Readline uses the published snapshot to write a short channel-specific hook, a concrete summary, and an optional practical takeaway if the article supports one. It adds the reading invitation and the exact canonical link in the original article language. It does not send private drafts, review findings, résumé/profile content or credentials to Buffer.

- A first publication can create a Buffer draft or, for explicitly enabled live delivery, enter Buffer's queue automatically. In all modes, an update or republication after withdrawal requires approval of the **exact** new preview for each destination. Approval from a prior event, channel or mode does not carry over.
- In the article's publication panel, check each channel and its last observation. Pending/generating is work in Readline. Awaiting approval can mean exact-preview approval in Readline, or a received post waiting for approval **in Buffer**. A draft exists in Buffer but is not queued for publication. Scheduled or sending is not sent. Only a reported sent status confirms Buffer marked the item sent; use the displayed link if available or check Buffer/the social account directly.
- Error means the recorded attempt failed. Skipped/retired work does not send. Legacy delivery acceptance means the old receiver stored an event, not that a social post was published. Uncertain means a request may have reached Buffer without a confirmed receipt. While the matching connection remains enabled, Readline checks known provider post IDs daily for drafts or posts awaiting Buffer approval, hourly for scheduled posts, and every 15 minutes for sending posts. Failed reads keep the last verified status and back off up to one day. A successful read resets that backoff. Sent and error receipts are terminal. If there is no confirmed ID, Readline never guesses from copy or timing and never resends. Check the account and channel in Buffer manually; only an authoritative late receipt can resolve that unknown in Readline. Never reset the one-time send latch.
- A definite pre-send preview failure can be retried once for up to three additional attempts, only for the exact current publication event and selected configuration, with no unresolved AI usage or armed send. This does not retry Buffer mutations.

Disabling distribution or withdrawing the article prevents new eligible sends. A request already in flight can still finish. These controls do not recall external drafts, scheduled items or posts; inspect Buffer and remove or cancel those items there as needed.

## Connection checks and key rotation

Distinguish an invalid/expired key from insufficient scope, rate limiting and a temporarily unavailable provider. A stale check is not proof of a working connection, and a transient error is not proof that a channel disconnected. Reconnect a disconnected social account in Buffer and check again in Studio. Record a key expiry date only if you know it; the optional seven-day warning uses that operator-entered date, not a provider expiry guarantee. Readline cannot predict social token expiration.

For planned key rotation, pause distribution and worker calls, drain in-flight work, and reconcile open or uncertain items in Buffer. Create a replacement for the same account with minimum scopes; update the server environment and restart/redeploy. Check the identity, exact channel selection, and connection while disabled; re-enable deliberately once reconciled, then revoke the superseded key. Revoke a suspected compromised key immediately. A different account, organization or repurposed channel requires deliberate selection and new intent. Do not move an old approval or item to the new identity.

See [deployment](deployment.md#7-upgrade-to-buffer), [local draft testing](testing.md#test-buffer-drafts-locally) and [recovery](restore.md#full-disaster-recovery).
