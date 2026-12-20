# Readline Editorial Evals Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Do not start before design approval.

**Goal:** Run versioned PASS/FAIL editorial regressions locally without the Studio or database.

**Architecture:** A standalone Vitest-backed TypeScript CLI shares the existing AI entry points and validation code. Replay substitutes upstream responses, while live mode changes only provider access and uses a CLI-local budget.

**Tech Stack:** Existing Node.js, TypeScript, Zod and Vitest.

**Spec:** `docs/superpowers/specs/2026-12-18-editorial-evals-design.md`.

## Global constraints

No edits to Studio screens, no DB schema, no Supabase/Buffer traffic, no deployment, no dependency for a hosted eval platform. No secrets/drafts/raw completions in the repo or default report. Normal PR CI stays offline. Keep runtime changes to extracted reusable boundaries with parity tests.

## Review focus

1. A budget or credential failure cannot inflate pass rate or yield a green exit.
2. A replay pass cannot be presented as evidence that a new prompt works.
3. The app's sanitizer/formatter can reject acceptable output; do not attribute that to Gemini.
4. A factual citation must match specific evidence, not merely exist.
5. A grader or fixture must not leak expected answers into prompt inputs, or conflate human-pending and pass.

## 1. Establish scenario and result contracts

**Files:** `evals/schema.ts`, `evals/cases/`, `evals/report.ts`, `tests/unit/editorial-eval-contracts.test.ts`, `tests/unit/editorial-eval-report.test.ts`.

- [ ] Add failing tests for strict stage schemas, duplicate IDs, invalid evidence, missing rubrics, test selection matching zero cases, and PASS/FAIL/ERROR/PENDING/NOT RUN accounting. Include empty denominator and repeated mixed results.
- [ ] Implement schemas and report types. Return per-criterion reasons and stable JSON alongside concise terminal output; keep raw text out of default output. Use stable exit statuses documented in CLI help.
- [ ] Compare reports by dataset/fixture evidence/grader fingerprint and selected repeats; reject silent mismatches and list regressions explicitly. Test critical regression precedence and cost denominator when no case passed.
- [ ] Run `npm exec -- vitest run tests/unit/editorial-eval-contracts.test.ts tests/unit/editorial-eval-report.test.ts`.

## 2. Exercise the real stage paths in replay

**Existing seams:** `src/features/ai/gemini.ts` (extractEditorial, extractFactualClaims, assessFact), `src/features/ai/review.ts` (edit application and assessment), `src/features/ai/search.ts` (searchCommunity), `src/features/jobs/runner.ts` (factual orchestration), `src/features/distribution/preview.ts` (generateDistributionPreview/buildChannelCopy).

**Files:** `evals/stages.ts`, `evals/replay.ts`, `tests/unit/editorial-eval-stages.test.ts`; extract narrow production seams only if existing signatures are insufficient.

- [ ] Write parity tests using mixed good/bad upstream responses, absent frozen support, malformed output, and technically valid text going through the real validator. Add a fixture spy that fails if labels go into provider requests.
- [ ] Inject replay responses at provider transport, not post-parse findings. For factual cases, support extraction-only, assessment-only and combined evaluation; preserve production fallback and evidence contract. For copy, call the same formatter and validator as the worker.
- [ ] Separate stable replay smoke checks (always green when working) from known open defects (negative controls/explicit runs, still observable as FAIL).
- [ ] Run new stage tests and the existing AI review, worker and Buffer preview suites; no network or service credentials.

## 3. Deliver the local CLI and starter dataset

**Files:** `evals/cli.ts`, `evals/cases/`, `evals/grade.ts`, `tests/unit/editorial-eval-cli.test.ts`, `package.json`, eval-only ignores and `evals/README.md`.

- [ ] Test create-one-file behavior with invalid/duplicate IDs and traversal strings, repeat and family filters, nonzero empty or incomplete runs, and human-grade import keyed to the exact output/rubric fingerprint.
- [ ] Add `npm run eval` and `npm run eval:case`. Keep eval fixtures out of the app runtime. Include a workflow combining an objective assertion with a human PASS/FAIL rubric. No human grade means PENDING.
- [ ] Add 12 labeled cases from the spec; include explicit positives, negative controls and disjoint tuning/holdout article families. Preserve fixture provenance for frozen sources.
- [ ] From a fresh shell without provider keys, create a disposable fixture, run replay with the frontend stopped, confirm an intentional bad reply reports its reason and exits nonzero, then rerun the positive controls.

## 4. Add bounded live mode and compare results

**Files:** `evals/live.ts`, `evals/budget.ts`, `tests/unit/editorial-eval-live.test.ts`, `evals/README.md`.

- [ ] Test missing key/rate/budget, pre-request reservation, token/search settlement, timeout/429 usage, budget exhaustion mid-scenario, and explicit live Tavily opt-in against frozen output isolation. Assert no calls occur before mode and budget validation.
- [ ] Use Gemini provider with explicitly selected model and bounded per-call requests; reuse existing pricing math if separable from Supabase ledger. Enforce local cap before each call, record unknown usage, no background retries. Tavily is a separate opt-in limited to public cases.
- [ ] Save baseline/candidate summaries under ignored paths; surface model/commit and fixture versions, raw counts, estimated cost per pass, latency and flipped cases.
- [ ] Verify `npm test`, `npm run typecheck`, `npm run lint` and offline CLI smoke. If private local credentials are configured, run one low-cap Gemini case and report observed results; otherwise state live validation was not run. Never print or request a token in chat.

## Execution record

- Contracts, production-path replay, CLI plus starter fixtures, and bounded live adapters are implemented.
- Offline verification: unit suite, typecheck, lint, CLI scaffolding, smoke, known negative control, saved-report adjudication and comparison. The positive smoke and the intentionally failing negative control were both checked through the npm command.
- Ruling: preserve the known `Node.js` validator rejection as an explicit negative control, not a product fix on this branch.
- Ruling: support offline adjudication of saved results. Asking Gemini to regenerate the exact output would make human grading and spend comparisons unreliable.
- Live Gemini and Tavily were not called. Missing-credential behavior and provider accounting were verified without external services.
