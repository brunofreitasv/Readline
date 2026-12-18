# Interface Language Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task.

**Goal:** Let an owner configure the public and Studio UI in Portuguese or English without touching authored content, canonical URLs, or public state.

**Architecture:** A singleton Supabase preference has anonymous read access and an owner-only compare-and-set RPC. A React request cache resolves the language with a safe Portuguese fallback. Root layout emits the document language and provides the locale to interactive controls. Local typed copy covers static interface labels, errors, dates and vocabulary; authored blocks retain their language and are never rewritten.

**Tech stack:** Next.js server actions and layouts, React, PostgreSQL/RLS, Vitest, PGlite and Playwright.

1. Add a failing SQL integration check of defaults, permissions, invalid and stale writes and content independence; introduce migration 0033 and run the upgrade, fresh and role-boundary checks.
2. Add failing tests for locale read/fallback and successful owner-side preference change. Implement the server service, same-origin owner action, locale provider, Settings tab and root integration. Localize Studio shell, sign-in and settings.
3. Cover public UI and metadata in both languages with mixed content and canonical/redirect parity. Update mounted static UI without changing URLs, authored text or publication state.
4. Localize Studio writing/review, résumé, metrics and distribution chrome, preserving semantic language tags, status transitions and action gates. Remove redundant original-language copy.
5. Run type, lint, unit, SQL, build and route/UI checks. Keep migration unapplied in production.
