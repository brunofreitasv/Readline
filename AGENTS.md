# Agent Instructions

## Project Overview

This repository contains a bilingual (Portuguese and English) publishing platform with a public blog and a private editorial studio. Read `README.md` and the relevant documentation before making project-specific changes.

## Development Environment

- Use Node.js 22 or 24 and npm 10 or 11, as declared in `package.json`.
- Install dependencies with `npm ci` when needed.
- Configure local environment variables from `.env.example`; never expose or commit `.env.local` or other secrets.
- Run the app with `npm run dev`. Supabase migrations and an owner account are required for a fully configured instance.
- Consult `docs/operations/deployment.md` for deployment and `docs/operations/restore.md` for backup and recovery.

## Project Structure and Behavior

- Public blog routes are `/pt` and `/en`; the editorial studio is under `/studio`.
- Private editorial metrics are at `/studio/metrics`.
- Professional profile and links are managed at `/studio/settings`.
- Preserve the bilingual experience and existing publication workflow when changing related code.
- Follow existing conventions in `src`, `supabase`, `scripts`, `tests`, and `docs`; do not introduce a new framework or architectural pattern without a task-specific reason.

## Working Agreements

- Read relevant code, tests, and documentation before editing. Treat `.env*` files, credentials, and production data as sensitive; use `.env.example` for configuration guidance.
- Keep changes scoped to the requested outcome and avoid unrelated refactors or generated build files.
- Prefer the existing dependencies and scripts. Do not add dependencies unless the requested work requires them.
- Update relevant documentation when setup steps, user-visible behavior, or operational procedures change.
- Ask a focused question when a missing requirement would materially change the implementation; otherwise make the smallest reasonable assumption and state it.

## Subagent Model Selection

- Use Luna whenever available for subagent-driven development and code reviews.
- Reserve Sol for very high complexity work.
- Never use Astra.

## Verification

Choose checks relevant to the change and report exactly what was run:

- `npm test` runs unit tests.
- `npm run test:sql` checks migrations and publication rules with embedded PostgreSQL.
- `npm run test:integration` requires local Supabase and test credentials.
- `npm run test:e2e` runs Playwright tests.
- `npm run lint`, `npm run typecheck`, and `npm run build` are available for static checks and production build validation.

Do not claim a check passed unless it completed successfully. Do not run integration or end-to-end checks without their required services and configuration.

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
