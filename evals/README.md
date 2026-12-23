# Readline editorial evals

Run from the repository root after `npm ci`. No frontend, Supabase, Docker, worker, or Buffer account is needed. Normal unit tests run offline.

## Run and add a regression

```sh
npm run eval -- --smoke
npm run eval -- --case nodejs-in-hook
npm run eval:case -- --stage suggestions --id preserve-code-sample --locale pt
npm run eval -- --case preserve-code-sample
```

The 12 starter cases cover review, edit suggestions, fact checks, and social copy in PT and EN. `--smoke` selects objective positive cases. The full default replay also includes cases needing human grades. The Node.js case now passes through the shared social-copy validator and stays in smoke as a regression check.

Edit the generated JSON:

- Use a **minimal public or synthetic excerpt**. Set an article `family` and keep the whole family in either `tuning` or `holdout`. Use holdout only for the final check.
- In `replay`, store the raw provider JSON as a string. Paste a scrubbed failing response to reproduce a parser or validator defect; do not swap it for a good response merely to make the suite green.
- For `review` and `suggestions`, use `finding` with an exact source quote and optional category, or `no-findings`. Use `preserve` for protected text in the resulting edit.
- For `facts`, choose `extraction`, `assessment` (with the article's exact `quote`), or `combined`. Frozen evidence contains a URL, title and literal excerpt; response IDs are 1-based. Use `verdict` with the quote and outcome, plus `evidence` with the quote and source URL. Production parsers verify exact quotation and citations; use a human rubric if the question is whether those excerpts entail the claim.
- For `summary`, choose a channel and an exact article URL under `/pt/artigos/` or `/en/articles/`. The replay channel ID is `eval-channel`. Use `canonical-link`, `contains`, and `omits` for required or prohibited text. Use a rubric for tone, factual faithfulness, or usefulness; literal checks alone do not establish those.
- Set `severity: "critical"` for errors you would block a release over. Use `--stage`, `--family`, `--split` or `--case` to select a subset, and `--repeat` to see every attempt.

Replay measures real parsing and validation against fixed responses, **not** whether a changed prompt or model writes better copy. Run live comparisons to answer that question. These evals cover the model and validation steps, not Studio navigation, saved review phases, claim reuse, approvals, or Buffer delivery. Factual fixtures use the default full-review inputs without author-provided source hints; use the worker and Studio tests for those workflows.

## Live Gemini and optional Tavily

Provide `GEMINI_API_KEY`, `GEMINI_MODEL`, `AI_INPUT_MICROUSD_PER_MILLION`, and `AI_OUTPUT_MICROUSD_PER_MILLION` in your shell or local env file. Set rates for the model+tier actually in use; explicit zero rates produce zero estimated spend, not a guarantee of free usage. An eval budget does not use or modify the app's monthly budget.

```sh
npm run eval -- --mode live --env-file .env.local --max-usd 0.05 --case review-clean-article --report baseline
npm run eval -- --mode live --env-file .env.local --max-usd 0.05 --case review-clean-article --report candidate
npm run eval -- --baseline baseline --candidate candidate
```

Change one model, prompt or context decision between baseline and candidate. Use the same cases, repeat count, frozen evidence and graders. Reports show pass rate among adjudicated attempts, completion among attempted cases, coverage across the full selection, per-stage/split counts, instability, token/search usage, latency, and estimated USD per pass. Comparisons surface newly passing/failing cases and flag critical regressions separately.

Search is frozen by default. To evaluate the actual retrieval path, explicitly select a public case already labeled `liveSearch: true`, set `TAVILY_API_KEY` and `AI_SEARCH_MICROUSD_PER_REQUEST`, and add `--live-search`:

```sh
npm run eval -- --mode live --env-file .env.local --max-usd 0.05 --case fact-git-creation-year --live-search
```

Only production's fixed allowlisted query is sent to Tavily; retrieved source counts are reported separately from factual assessment. Live search is not comparable to frozen-source reports. The CLI reserves estimated cost before each outbound call, charges conservatively when usage is unavailable, and does not retry providers in the background. It is not a provider billing cap or rate limit. Only send text you can share with the providers.

## Human grading and data

Add rubric items with `id` and `question`. A case with passing objective checks but a missing required human grade is `PENDING`. To score it, run with `--capture review-samples`, preferably using only synthetic/public fixtures. Read the evaluated outputs without looking at which model/config produced them; then save decisions to `evals/.local/my-grades.json`:

```json
[{"fingerprint":"<full fingerprint from capture>","decisions":{"voice-and-semantics":"PASS"}}]
```

Run again with `--grades my-grades`. Grades bind the exact output and rubric; changing either invalidates the grade for that result. In live mode the next output may differ. Use the captured result for human adjudication without spending again: `npm run eval -- --adjudicate baseline --grades my-grades --report baseline-graded`. A human PASS cannot override an objective FAIL.

Reports and optional captures are ignored in `evals/.local` and never overwrite an existing file. Reports contain identifiers, metrics, and reason codes, not article content, prompts, model replies or keys. Captures are opt-in and contain sensitive data: do not share them or force-add them to Git. Run with `npm run --silent eval -- --json` for machine-readable stdout.

Exit codes: **0** fully adjudicated and all pass; **1** quality failure when complete; **2** incomplete, provider error, invalid config, or budget-blocked run. A comparison exits **1** if the candidate has failures and **2** if either side is incomplete.

### Comparing editorial prompts

The editorial stage uses one request. Compare the previous two-read prompt
(`two-looks`) with the contextual variant (`two-looks-context`, the default)
on the same checkout, with the same Gemini model, budget and grading inputs.
The older `baseline` remains available. For example, run the Portuguese
context holdout cases five times per variant:

```sh
npm run eval -- --mode live --env-file .env.local --family editorial-context-holdout --repeat 5 --max-usd 0.05 --editorial-prompt two-looks --report context-before
npm run eval -- --mode live --env-file .env.local --family editorial-context-holdout --repeat 5 --max-usd 0.05 --editorial-prompt two-looks-context --report context-after
npm run eval -- --baseline context-before --candidate context-after
```

To repeat the original report, substitute `--case suggestion-pt-phonetic-verb`
for `--family` and use new report names. `draft-equals` checks the exact applied
draft for tightly scoped grammar cases so deleting or rewriting a sentence
cannot pass. Use the other checks and human rubrics for open-ended editing.

Run the clean controls with `--stage review` under each variant as well. The
comparison includes cost, token and latency deltas and, on labeled cases, how
many defects were detected and how many edits did not match a labeled defect.
Each accepted edit must cover exactly one labeled region with an allowed
category, each region counts at most once, and unrelated edits fail the case.
Voice and meaning still need human review; a matching region does not prove
the replacement is good. Replay uses stored answers and **does not** compare
real model output. Use `--case suggestion-two-looks-only-one` to demonstrate
the intentional 1/4 failure without spending tokens.
