# Combined Studio Review Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Make full editorial/factual review one action while retaining independent phase results.

**Architecture:** Keep distinct jobs and immutable inputs. Store the user's selected continuation with the editorial job, then checkpoint and enqueue the factual phase transactionally from the existing editorial-application path. Keep prior results separate from current-revision coverage.

**Tech stack:** Next.js Server Actions, PostgreSQL/Supabase, Playwright/PGlite.

**Spec:** `docs/superpowers/specs/2026-12-20-combined-studio-review.md`.

## Tasks

1. Add a SQL regression: an editorial changes “Original.” to “Revisado.”; the single factual job references “Revisado.”; replay cannot duplicate it, edits in another tab are not overwritten, and nothing is published. Implement persisted continuation options and the owner-only atomic continuation RPC reusing the existing draft/checkpoint functions. Validate source inputs consistently with scoped factual review.
2. Add tests for latest independent phase results surviving a new checkpoint/retry, subject to ownership and current/historical separation. Implement an owner-only prior-results read; retain editorial diff provenance at checkpoint. For a post-checkpoint undo, write only a private draft, preserve optimistic concurrency, and disclose that factual results apply to the prior version.
3. Extend the browser fixture to finish editorial and inspect the next factual job. Exercise one button and both defaults, factual-only, editorial-only, unavailable search, persisted results after reload, non-duplication and exact text. Wire the chooser, progress/cancel state and prior results into Studio without re-coupling review polling to publication.
4. Verify the read-model security and SQL corpus, unit/lint/types, editorial browser compatibility with and without search; update the existing PR separately from deployment.
