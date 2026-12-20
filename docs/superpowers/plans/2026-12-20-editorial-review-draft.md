# Implement reversible editorial reviews

1. Exercise the public publication gate and migrate the exact-revision requirements so unresolved contradictions alone require acknowledgement.
2. Enqueue editorial-only and factual-only jobs using the existing scoped worker, keeping coverage reuse and review fencing.
3. Test the pure editorial diff: uniquely anchored spans, safely merged overlaps, protected literals, and independent reversions.
4. Persist editorial draft plus diff under the same article lock and token; test author isolation, unchanged public state, stale tokens, and undo-all.
5. Wire the Review screen to materialize a finished editorial job, show reversible changes, and offer factual checking on the checked-in text. Verify reload, competing drafts and checkpoints in the browser.
6. Group review diagnostics by revision; test pagination and preserve distribution grouping. Run lint, types, unit, SQL, browser, and offline eval smoke before updating PR #9.
