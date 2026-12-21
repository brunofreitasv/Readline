# Combined Studio review

One “Review with AI” action controls two independently selectable phases, both selected when source search is configured. If both are selected, editorial edits are applied first; factual review checks the exact resulting private version without another click. If there are no usable edits, it checks the same version. Nothing here publishes or distributes the article.

Two independent jobs are preferable to a single full-review job checking the unedited original: findings and evidence must stay tied to the actual version they checked. The handoff must reject concurrent draft/head changes and must not enqueue twice after retry. A failed editorial phase does not silently continue to factual review of another text. Keep standalone editorial application and granular undo available. The continuation intent is durable; as with standalone application today, Studio picks up the handoff when it observes the finished editorial job, including after reopening the article.

A new private checkpoint or retry of one phase must not hide the last completed results of the other. Render historical results with their version, not as fresh approval of the current text. Leave factual coverage, publication guards and active review state tied to the exact current revision. Show when source search is unavailable; never claim a fact was checked if the factual phase did not run.
