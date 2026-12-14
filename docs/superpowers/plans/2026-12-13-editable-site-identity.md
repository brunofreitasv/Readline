# Editable Site Identity Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox syntax for tracking.

**Goal:** Let the owner edit the public wordmark, browser tab name, and bilingual homepage slogans in Studio Settings.

**Architecture:** Extend the existing Supabase settings singleton and reuse its access policies. Save identity independently of the author profile and share the public settings read within each render. Build absolute public tab titles in the existing metadata helpers.

**Tech Stack:** Next.js 16 App Router, React, Zod, Supabase/PostgreSQL, Playwright, Vitest, PGlite.

**Spec:** [Editable site identity](../specs/2026-12-13-editable-site-identity-design.md)

## Global Constraints

- Keep the current bilingual routes, author profile, editorial styling, and publication flow.
- Use the existing dependencies, Studio styles, and owner guard. Keep database access on the server.
- The home tab keeps its localized page title, for example “Início · Readline” or “Home · Readline”. Article tabs keep “[Article title] · Readline”. Apply the configured tab name in both cases.

## Review Focus

- Missing settings row or unavailable Supabase keeps the current public defaults.
- Either form can be the first to save, and neither form resets the other form’s fields.
- Anonymous and authenticated non-owner requests cannot change identity.
- Blank and overlong values produce form feedback and leave the published values intact.
- Long titles fit at 390 px, and a supplied trailing period renders once.

### Task 1: Persist identity and expose defaults

**Files:** Create `supabase/migrations/0012_site_identity.sql`, `src/features/settings/site-identity.ts`, and `tests/unit/site-identity.test.ts`. Modify `src/features/settings/service.ts` and `tests/sql/professional-blog.mjs`.

**Interface:** Export `siteIdentityInput`, `type SiteIdentity = z.infer<typeof siteIdentityInput>`, and `defaultSiteIdentity: SiteIdentity` from `site-identity.ts`. Return the four new properties from `getSiteProfile()` and `getPublicSiteProfile()`.

- [ ] Add SQL checks that identity can be saved first, both forms preserve each other’s fields in either save order, and anonymous/non-owner writes are denied. Add unit checks for trimmed values and rejection of whitespace-only or overlong values.
- [ ] Run `npm run test:sql` and `npm test -- site-identity`. Confirm failures for the absent fields and parser.
- [ ] Add non-null text columns `site_title`, `browser_title`, `slogan_pt`, and `slogan_en` with the spec’s defaults. Add length checks on trimmed values, 1–64 for titles and 1–160 for slogans. Give legacy required author name columns their current app defaults so an identity-only insert can create the singleton. Keep existing row values and policies.
- [ ] Match the bounds in Zod, reject line breaks, and strip a single trailing period from the wordmark title before validating so the existing accent renders exactly once. Include identity fields in the shared profile select and defaults. Use React `cache` for the public profile reader to deduplicate reads within a render, including metadata, public shell, and homepage.
- [ ] Re-run SQL and unit checks. Verify the current defaults on an existing profile and on an empty database.

### Task 2: Add the Studio form and wire the public pages

**Files:** Modify `src/app/studio/settings/page.tsx`, `src/features/blog/metadata.ts`, `src/app/[locale]/page.tsx`, `src/features/blog/public-shell.tsx`, `src/features/blog/header.tsx`, and `src/features/editorial/wordmark.tsx`. Create `src/features/settings/site-identity-form.tsx` and `tests/e2e/site-identity.spec.ts`. Review `src/app/portfolio.css` for wordmark wrapping and modify it if needed.

**Interface:** Add `saveSiteIdentity(previous: SiteIdentityFormState, form: FormData): Promise<SiteIdentityFormState>` as a server action. Define form state in the form module as a discriminated union with `idle`, `saved`, `invalid`, and `error` statuses. Add optional `title?: string` to `ReadlineWordmark`.

- [ ] Add a Playwright test that saves “Linha Editorial”, “Engineering Notes”, “Construindo com IA”, and “Building with AI” as the owner. Assert public wordmark and localized headings on /pt and /en. Assert “Início · Engineering Notes”, “Home · Engineering Notes”, and one published article tab with an article title and the new suffix. Verify invalid submission leaves the previous public values and saving the profile preserves identity. Isolate the settings fixture and restore it on teardown. Run `npm run test:e2e -- tests/e2e/site-identity.spec.ts` and confirm the form is missing before implementation.
- [ ] Add `Identidade do site` as a separate Studio panel with the four labels from the spec, a `Salvar identidade do site` button, and text stating that saving changes the public site immediately. Use existing field styles, `useActionState`, pending feedback, and accessible success or error feedback. Retain submitted values on failure.
- [ ] In the action, call `requireOwner()` before parsing. Upsert only the singleton key and validated identity fields, with existing profile writes still sending only profile fields. Invalidate the root layout on success with `revalidatePath('/', 'layout')` so subsequent public loads and client navigation receive the new identity. Return form errors without exposing database details.
- [ ] Resolve the public wordmark title in `PublicShell` and pass it through `BlogHeader`. Use locale-specific slogans in the homepage heading. Make `sectionMetadata(locale, section): Promise<Metadata>` and `articleMetadata(revision, translated?): Promise<Metadata>` read the memoized public profile and return an absolute title whose value is the localized page or article title plus ` · ` plus the configured browser name. Await `sectionMetadata` before spreading it into the home metadata. The absolute title avoids double suffixes and keeps literal `%s` intact under Next.js 16.4.6. Preserve descriptions and canonical/alternate links.
- [ ] Re-run the targeted Playwright test against disposable migrated Supabase. Extend it to check a literal percent sequence in the configured browser name, a single accent period, and no horizontal overflow for a maximum-length wordmark at 390 px. Verify the Settings form at desktop, tablet, and mobile in light and dark mode.
- [ ] Run `npm run lint`, `npm run typecheck`, `npm run build`, and `git diff --check`. Apply migration before deploying the app.
