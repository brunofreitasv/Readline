# Readline Editorial Evals: design

**Status:** Proposed for approval. **Base:** main at `e4eb719` (merged PR #8). **Branch:** `codex/editorial-evals`, isolated from Studio article-screen work.

## Goal

Answer two questions with reproducible evidence: did a change make an editorial task more reliable, and was the improvement worth the inference cost? Turn each real defect into a small versioned scenario with an explicit pass/fail expectation. This applies the application-specific criteria and iterative evaluation approach in [AI Engineering, ch. 4](https://www.oreilly.com/library/view/ai-engineering/9781098166298/ch04.html). Human judgment remains the reference for writing quality ([Chip Huyen on pitfalls](https://huyenchip.com/2025/01/16/ai-engineering-pitfalls.html)).

## Choice

Use a small TypeScript runner and the existing Vitest setup. An external eval platform might help when we need collaboration or many experiments, but adds overhead now. A Studio dashboard would be convenient later; it doesn't help the first milestone, which is a headless local run. No frontend, DB, production worker, migrations, Buffer access, or new runtime dependency. No live evaluation runs automatically on push. No model-as-judge in v1.

## User workflow

1. From the repo root: `npm run eval:case -- --stage summary --id nodejs-in-hook`. This creates a versioned JSON case from a stage template, never overwrites another file, and does not make network requests.
2. Paste a minimal public or synthetic excerpt and specify what must happen and what must not. Record the observed failure and the reason; expected values must not be sent to the model. Keep unpublished drafts and real outputs out of Git by default.
3. Run `npm run eval -- --mode replay --case nodejs-in-hook` for the existing provider response to exercise production parsing, validation and scoring. Run `npm run eval -- --mode live --case nodejs-in-hook --max-usd 0.05` for a fresh Gemini response. Budget shown is an example, not a recommendation or a provider price guarantee.
4. Run the broader pack after a fix. Compare baseline and candidate on the same scenarios with the same sources, run count and graders, changing only one variable where possible. Reserve separate article families as holdout; do not tune on them. A regression case proves the known failure is covered, not that the new approach generalizes.

## What passes

Each scenario declares a schema version, ID, stage, locale, tags/severity, article family/split, minimal input, frozen provider evidence where applicable, mandatory checks, and an optional human rubric. Separate the model's raw reply from the validated output locally and store them only with explicit capture. No automatic snapshots that bless bad behavior.

| Stage | Objective gates | Human rubric when semantics matter |
| --- | --- | --- |
| Review | Required finding anchored in the actual text, correct category when meaningful, no invented quote; clean case checks unwanted findings | Flags a consequential problem, without padding or rewriting |
| Suggestions | Use the real edit validator; correct target, no changed protected fact/token where testable, no unexpected edits | Improves the excerpt without changing meaning, voice or protected facts; paraphrases can pass |
| Facts | Run claim extraction and verdict independently and together on selected cases. Check anchored material claim, expected verdict, literal evidence/support reference and honest abstention | Citation supports the specific claim, rather than just mentioning the subject |
| Summary | Exact canonical link once, valid language/format and channel limits using the actual formatter and validator; exercise plain technical tokens | Includes a concrete, source-supported detail; no invented experience or metric; no forced lesson for an inconclusive article |

Start with 12 fixtures: review (important contradiction, clean article, vague argument); suggestions (repetition, preserve numbers, preserve technical meaning/voice); facts (false Git year against authoritative excerpt, missing evidence, mixed evidence); summary (concrete outcome, no supported takeaway, Node.js plain text). Cover PT and EN and hold out at least one whole article family per stage. These 12 are a starter set, not a statistical claim. A known failure remains visible; it is not marked expected-pass by changing the rubric. The Node.js formatter repro is separate from a Gemini failure and needs its own product fix if still red.

## Modes, results and operating limits

- **Replay (default):** raw provider fixtures at the transport boundary; runs real prompts, parsers and validators; cannot prove a prompt/model change improved generative quality. No provider keys. Run deterministic harness and stable contract checks on PRs.
- **Live Gemini:** opt-in; same stage entry points, frozen search evidence by default. Provider failures are distinguished from well-formed responses failing content rules. Malformed model output or production validator rejection is a quality FAIL, transport/auth/timeouts are ERROR.
- **Live search:** separate opt-in factual run on explicitly public allowlisted queries. Report retrieval and assessment separately; keep it out of frozen-source baseline comparisons. Do not send private drafts to Tavily. No Buffer call even during live runs.
- **Human grading:** the terminal report records criterion IDs and allows scoring an anonymized output; compare snapshots blinded for semantic judgments. Anything awaiting a required human grade is PENDING, never PASS. Run graders against labeled good/bad examples before trusting the automatic coverage.
- **Reporting:** per scenario, stage and split: PASS, FAIL, ERROR or PENDING, reason, run count, token/search usage, estimated cost and latency. Show both adjudicated pass rate (PASS / (PASS + FAIL)) and completion (adjudicated / attempted), absolute counts and not-run count. Empty denominator is n/a. For repeat runs report each attempt and unstable cases, not best-of-N. Exit 0 only for a fully adjudicated all-pass selected set; quality failures and incomplete/error runs are nonzero. Budget exhaustion stops before new calls and marks the remainder NOT RUN.
- **Cost controls:** require an explicit budget for live mode. Gate each outbound request with a conservative reservation using configured rates and bounded output; count retries, search and unreported usage as reserved/unknown rather than zero. This is a local estimate, not a Gemini/Tavily billing cap. Record versioned pricing, model, commit, prompt revision, fixture set and configuration fingerprints without secrets.
- **Comparison and rollout:** require comparable cases, evidence snapshots and graders (or explicitly report mismatch). Show newly passing, newly failing and unstable cases, plus spend and latency delta. A confirmed critical regression blocks promotion even if the overall rate improves. Track cost per passing result by stage; don't declare a winner from a handful of similar cases.

## Acceptance

A fresh checkout can run replay without credentials or services, create and run one new fixture by editing one file, and see why it failed. A user with their own Gemini key and cost config can run a capped real comparison without Studio or production side effects. The selected set cannot report green while a required grade is missing, a provider is down, or the budget prevented execution. No production behavior changes are part of this design; extract reusable seams only where tests show that both callers preserve the existing behavior.
