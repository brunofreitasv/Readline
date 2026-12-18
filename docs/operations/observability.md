# Diagnose an editorial or distribution run

Use the article’s diagnostic history in Studio for the author's view and server logs for the operator's view. This does not require a paid logging service or another API key.

1. Open the article in Studio and expand its diagnostic history. For distribution, check the destination attached to the exact publication version.
2. Note the step, result, attempt, next retry (if one is scheduled), and diagnostic ID. A blocked send is not the same as a provider rejection. An accepted Buffer draft is not a published social post.
3. Search for that diagnostic ID in the `npm run dev` terminal or the project’s Vercel runtime logs. The structured server event carries the same ID. Use its run ID to follow other events from the same worker invocation.
4. Use Studio → Metrics for queue depth and age, error and retry counts, stage duration, and estimated AI cost. Check the time window and the sample size before interpreting a rate or percentile. No recorded data does not mean that the cost or failure rate was zero.

A manual worker POST reporting `processed: true` means a worker found or handled something. It does not prove that a review succeeded or that Buffer accepted a post. `processed: false` is normal when nothing is eligible. See [local testing](testing.md#run-the-worker-locally) for the command and safe test setup.

## Interpret common outcomes

- A review can fail before a provider call (loading the revision or reserving budget), during Gemini/Tavily, or while saving the result. Check the recorded step first; do not rotate API keys just because the legacy job code was generic.
- If a Buffer send is blocked before dispatch, inspect the detailed reason and verify that the current preview and approval match the current publication. A stale health check is not proof that either machine's clock is wrong.
- If Buffer could have received the request but Readline has no confirmed receipt, check Buffer and wait for reconciliation. Do not resend manually just to make the warning disappear.
- Previously failed tasks are not replayed or retroactively diagnosed. Reproduce only on a disposable article with mock providers and live delivery disabled, or use a dedicated test account for a draft-only smoke test.

Studio shows at most 30 days of diagnostic history. Server log retention is separate and depends on the hosting plan. Do not copy environment variables, prompts, article contents, credentials, headers, or full provider responses into support tickets. A diagnostic ID and the sanitized event are sufficient to start an investigation.

## Rollout order

On a disposable stack, apply the pending repository migrations before starting the new app build. In particular, the worker requires the versioned Buffer arm RPC in migration 0036; the older app can still use the old RPC against the updated database. The Studio aggregate depends on migration 0037. Deploying the new worker before the migrations fails closed but can consume attempts on eligible Buffer destinations. Follow the same database-before-app order for a separately approved production rollout.
