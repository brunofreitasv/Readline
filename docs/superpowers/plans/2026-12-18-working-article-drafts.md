# Working Article Drafts Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Save often without recording each pause as an immutable revision.

**Architecture:** A private per-article working row, atomically saved or checkpointed by an owner-only RPC and protected by both head and draft tokens. The editor distinguishes pending network changes from recoverable but not checkpointed text.

**Tech Stack:** Next.js, React, Postgres/Supabase, Vitest, Playwright, PGlite.

**Spec:** docs/superpowers/specs/2026-12-18-working-article-drafts.md

- [x] Add failing SQL checks for no revision on autosave, reload persistence, write authorization, stale tokens, exact/deduplicated checkpoints.
- [x] Add a forward-only migration with a private working row and one atomic mutation for autosave and checkpoint.
- [x] Add an owner-only server action and working-copy reads in the editor and article index.
- [x] Add failing editor acceptance coverage, then wire the idle and checkpoint timers, retry and conflict states, and the exact-version review gate.
- [x] Run lint, TypeScript, unit, SQL, and Chromium fixture tests; verify Git changes without applying a hosted migration.
