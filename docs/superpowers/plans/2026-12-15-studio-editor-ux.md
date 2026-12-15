# Studio editor UX refresh Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Calmer bilingual authoring with one primary next action.
**Architecture:** Derive presentation from existing editor guards; keep all action handlers and buffers intact. Use accessible mounted tab panels and scoped styles.
**Tech Stack:** Next.js, React, TypeScript, Vitest, Playwright.
**Spec:** docs/superpowers/specs/2026-12-15-studio-editor-ux-design.md

1. Shared stage derivation and accessible keyboard tabs. Unit test stage priority, pending/confirmation suppression and wraparound. Add scoped CSS.
2. Settings: keep profile, identity and usage mounted in separate tabs. Show source/shared fields, separate translation/review, conditionally emphasize one action, maintain candidate preview, confirmations and private history. Test initial tab visibility, candidate status and dirty-buffer locks; browser regression covers switching without losing edits, public snapshot and job assertions.
3. Curriculum: grouped original sections, review view with saved-pair preview, manual translation, prepared candidate and private history. Preserve form submissions, review/publication guards and original confirmation semantics. Test initial stage and candidate gating; browser regression covers keyboard, dirty switch, protected facts, exact publication and responsive layout in both themes.
4. Verify units, SQL, typecheck, lint and synthetic production build/HTTP security; collect browser suites and report limits. No hosted writes or provider calls.
