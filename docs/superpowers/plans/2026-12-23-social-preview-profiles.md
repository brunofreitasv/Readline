# Social Preview Profiles Implementation Plan

> **For agentic workers:** Use superpowers:executing-plans and test-driven development. Run each verification before committing.

**Goal:** Generate more specific social copy without separate full prompts or extra calls.

**Architecture:** Shared system instruction with selected trusted service profiles, validator-derived per-destination budgets, existing JSON and rendering. Keep the original as an eval-only baseline.

**Tech Stack:** TypeScript, Gemini, Vitest, existing eval CLI.

**Spec:** docs/superpowers/specs/2026-12-23-social-preview-profiles-design.md

- [x] In tests/unit/buffer-preview.test.ts, assert the worker sends one request with common editorial instructions, only enabled profiles, and validator-aligned budgets (including loopback). Assert the baseline remains selectable.
- [x] Extract the baseline and add the shared prompt and profiles in src/features/distribution/social-prompt.ts; wire variant and budgets in src/features/distribution/preview.ts and copy-validation.ts. Keep the same trusted rendering and approval flow.
- [x] Add a summary-only comparison option in evals/cli.ts and thread it through evals/stages.ts. Check provenance so comparisons isolate the prompt variant. Label paired synthetic cases; include automated checks and human rubrics.
- [x] Run unit tests, smoke evals, a replay comparison, typecheck and lint. Record whether a live comparison was run; do not infer live quality from fixture responses.

Para comparar qualidade com Gemini, use os mesmos casos, modelo e orçamento nos dois lados. Gere e capture as saídas separadamente; a rubrica do caso fica pendente até ser avaliada.

```sh
npm run eval -- --mode live --stage summary --family buffer-angles --social-prompt baseline --max-usd 0.05 --report social-before --capture social-before-output
npm run eval -- --mode live --stage summary --family buffer-angles --social-prompt profiles --max-usd 0.05 --report social-after --capture social-after-output
npm run eval -- --baseline social-before --candidate social-after
```

Replay usa respostas congeladas: valida orçamento/renderização/contrato, não a qualidade de um prompt.
