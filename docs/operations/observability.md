# Diagnose an editorial or distribution run

Use the article’s diagnostic history in Studio for the author's view and server logs for the operator's view. This does not require a paid logging service or another API key.

1. Open the article in Studio. In **Review**, expand **Review diagnostics** to investigate a review failure; a failed review links directly here. Events are grouped by the short revision ID, most recent activity first. In **Publish**, expand **Publishing and distribution diagnostics** for blog release events and per-publication Buffer events. Restoring an earlier version is separate and lives under **Write → Version history**.
2. Note the step, result, attempt, next retry (if one is scheduled), and diagnostic ID. A blocked send is not the same as a provider rejection. An accepted Buffer draft is not a published social post.
3. Search for that diagnostic ID in the `npm run dev` terminal or the project’s Vercel runtime logs. The structured server event carries the same ID. Use its run ID to follow other events from the same worker invocation.
4. Use Studio → Metrics for queue depth and age, error and retry counts, stage duration, and estimated AI cost. Check the time window and the sample size before interpreting a rate or percentile. No recorded data does not mean that the cost or failure rate was zero.

A manual worker POST reporting `processed: true` means a worker found or handled something. It does not prove that a review succeeded or that Buffer accepted a post. `processed: false` is normal when nothing is eligible. See [local testing](testing.md#run-the-worker-locally) for the command and safe test setup.

## Interpret common outcomes

- A review can fail before a provider call (loading the revision or reserving budget), during Gemini/Tavily, or while saving the result. `REVISION_READ_FAILED` happens before a provider call. Check that migration 0038 is present and that the Studio and worker point to the same Supabase project. Do not rotate Gemini or Tavily credentials for this error.
- If a Buffer send is blocked before dispatch, inspect the detailed reason and verify that the current preview and approval match the current publication. A stale health check is not proof that either machine's clock is wrong.
- If Buffer could have received the request but Readline has no confirmed receipt, check Buffer and wait for reconciliation. Do not resend manually just to make the warning disappear.
- Previously failed tasks are not replayed or retroactively diagnosed. Reproduce only on a disposable article with mock providers and live delivery disabled, or use a dedicated test account for a draft-only smoke test.

Studio shows at most 30 days of diagnostic history. Server log retention is separate and depends on the hosting plan. Do not copy environment variables, prompts, article contents, credentials, headers, or full provider responses into support tickets. A diagnostic ID and the sanitized event are sufficient to start an investigation.

## Rollout order

Apply pending migrations on a disposable stack before starting the new app build. The worker requires the Buffer arm RPC in 0036 and the lease-scoped revision RPC in 0038. Studio aggregate metrics depend on 0037. Do not grant the service role direct access to private article tables. After the new worker is running, request a new review; the migration does not replay failed jobs. Follow the same database-before-app order for a separately approved production rollout.
