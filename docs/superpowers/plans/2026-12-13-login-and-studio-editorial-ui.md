# Readline Login and Studio Editorial UI Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Extend Readline’s editorial design to sign-in and every Studio screen while keeping editorial workflows familiar.

**Architecture:** Extract shared fonts, theme tokens, and the wordmark from the current public implementation. Give Login and Studio their own chrome and scoped controls, with a single Studio layout around the existing page components. Keep the current server actions, authorization checks, and data access in place.

**Tech Stack:** Next.js App Router, React, TypeScript, CSS, Supabase Auth, Playwright, Vitest, and embedded PostgreSQL.

**Spec:** The design agreed in the December 13 discussion covers Login, all Studio routes, and their workflow panels. The [public editorial redesign plan](2026-12-12-technical-editorial-redesign.md) defines the visual baseline. The [Studio contract](../../../specs/001-professional-blog/contracts/web.md#studio-résumé) defines the résumé workflow.

## Global constraints

- Build from the combined `001-professional-blog` and public editorial redesign. Preserve the existing public design in both languages.
- Keep Studio copy in Portuguese, including status and validation messages. Preserve routes, queries, server actions, Google OAuth callbacks, session refresh, owner checks, review requirements, and publishing rules. Continue to enforce permissions on the server.
- Reuse the current package versions and locally served fonts. Preserve the exact public theme tokens. Use neutral surfaces, restrained cobalt accents, 4 px or 8 px spacing increments, and 4–8 px radii.
- Keep the existing `readline-editorial-theme` storage key and system default. Use the same preference on public pages, Login, and Studio. Keep that preference independent of the auth session.
- Use Geist for headings and controls, Geist Mono for dates and technical metadata, JetBrains Mono for Markdown inputs and code, and Source Serif 4 for existing reader-facing previews where appropriate.
- Keep keyboard order aligned with visual order. Use one main landmark per page, a skip link, visible focus, accessible action names, and explicit text for destructive actions and status. Avoid color as the sole status cue.

## Review focus

- A saved dark or light preference must survive a full page load between the public site, Login, and Studio, including an override of the system theme.
- An anonymous visitor and a signed-in non-owner must reach the existing denial paths without seeing Studio data, even on deep links.
- At 390 px, the header, long article titles, draft fields, and action groups must fit. A wide metrics table may scroll inside its container.
- While a draft is dirty or an operation is pending, existing controls must retain their disabled and pending behavior.
- A stale translation, unavailable revision, unconnected LinkedIn account, and incomplete résumé must produce visible feedback and preserve their current action restrictions.

## Task 1: Shared theme and branded Login

**Files:** Create `src/app/editorial-theme.css`, `src/app/studio-ui.css`, `src/features/editorial/wordmark.tsx`, and `tests/e2e/studio-ui.spec.ts`. Move `src/features/blog/theme-toggle.tsx` to `src/features/editorial/theme-toggle.tsx`. Modify `src/app/portfolio.css`, `src/app/layout.tsx`, `src/features/blog/header.tsx`, and `src/app/login/page.tsx`.

**Interfaces:** `ReadlineWordmark({ href, current }: { href: string; current?: boolean })` renders the existing Readline link and cobalt period. `ThemeToggle({ locale }: { locale: Locale })` retains its existing behavior. `.portfolio` and `.studio-surface` consume the same `--editorial-*` tokens.

- [ ] Add a Playwright test that selects dark on `/en`, hard-navigates to `/login` with the system set to light, and asserts the root theme attribute is `dark` and the Login surface background is `rgb(23, 23, 25)`. Assert the accessible button name remains `Entrar com Google`, the wordmark links to `/pt`, and `/login?error=unauthorized` exposes the existing alert. Check `/login?error=auth` as well. Confirm that a fresh context without a stored preference follows the system theme.
- [ ] Run `npm run test:e2e -- tests/e2e/studio-ui.spec.ts`. Confirm the test fails on the missing themed Login surface.
- [ ] Move the public font declarations and exact palette to `editorial-theme.css`, scoped to the editorial surfaces. Import the stylesheet in the root layout. Restore the preference in the existing early script on all rendered app pages and preload the existing Geist font once. Continue to set the document language through the existing locale header. Keep the public header’s layout and selectors working after switching to the shared wordmark and theme button.
- [ ] Give Login a muted page background, a centered panel with a maximum width of about 28rem, the Readline wordmark, and the Google sign-in control. Keep the error adjacent to the form and the existing inline server action intact. Define shared form controls, a cobalt primary action, a neutral secondary action, and a clearly labeled destructive variant in `studio-ui.css`. Use theme-aware foreground colors for accent buttons and disabled controls. Confirm the login panel fits at 390 px.
- [ ] Rerun the Studio UI and existing public theme tests. Commit the shared theme and Login files.

## Task 2: Studio shell and article index

**Files:** Create `src/app/studio/navigation.tsx`. Modify `src/app/studio/layout.tsx`, `src/app/studio/page.tsx`, `src/features/channels/linkedin/panel.tsx`, `src/app/studio-ui.css`, and `tests/e2e/studio-ui.spec.ts`. Add the skip-link target to the page mains in `src/features/articles/editor.tsx`, `src/app/studio/distribution/[revisionId]/page.tsx`, `src/app/studio/resume/page.tsx`, `src/app/studio/metrics/page.tsx`, and `src/app/studio/settings/page.tsx`. Add `tests/e2e/studio-session.ts` for authenticated local browser checks.

**Interfaces:** `StudioNavigation()` renders Articles (`/studio`), Résumé (`/studio/resume`), Metrics (`/studio/metrics`), and Settings (`/studio/settings`) in that order, using existing Portuguese labels. Match article and distribution routes to Articles and distinguish page links from section links in `aria-current`. `signInStudio(context: BrowserContext, baseURL: string, account: 'owner' | 'other'): Promise<void>` establishes a real local test session in the browser.

- [ ] Use the existing loopback guard in `tests/integration/fixtures.ts`. With the local test users described in the [testing guide](../../operations/testing.md#run-without-copying-tokens), sign in through `createServerClient`, collect its session cookies, and add them to the Playwright context for `baseURL`. Read the session account’s email and password from the documented test variables. Keep session values out of logs. Run these tests with the disposable database configured and the worker stopped.
- [ ] Add browser assertions for anonymous `/studio/metrics` → `/login`, signed-in non-owner `/studio/settings` → `/login?error=unauthorized`, and owner access to each navigation destination. Assert the active nav entry, one main landmark, and no horizontal page overflow at 390 px. Tab through the header from the skip link and check the rendered order. Verify that a large seeded article title wraps on the index and its link remains usable.
- [ ] Run `npm run test:e2e -- tests/e2e/studio-ui.spec.ts` against the fixture. Confirm the shell assertions fail before styling.
- [ ] Wrap Studio pages in `.studio-surface` from the existing layout. Keep the wordmark and an explicit link back to the publication in the header. Add Studio navigation and the theme control in DOM order. Keep page-level mains and give each the skip-link target `studio-content`, including distribution’s unavailable state. Use an outer surface and a centered content column with a maximum width of 1120 px. Preserve each existing authorization check, including checks in server actions.
- [ ] Make `Novo artigo` the index’s primary action. Use divider-separated article rows with the existing title and ordering. Style the empty state and LinkedIn connection panel within the shell. Keep article metadata that is already fetched and useful. Avoid adding status queries for decoration.
- [ ] Rerun the Studio UI tests with the owner and non-owner fixtures. Commit the shell and index files.

## Task 3: Article editor, review, translation, and distribution

**Files:** Modify `src/app/studio/articles/[id]/page.tsx` if its page wrapper needs adjustment, `src/features/articles/editor.tsx`, `src/features/ai/review-panel.tsx`, `src/features/translations/panel.tsx`, `src/features/translations/workflow.tsx`, `src/app/studio/distribution/[revisionId]/page.tsx`, `src/features/channels/panel.tsx`, `src/features/channels/forms.tsx`, `src/features/channels/linkedin/controls.tsx`, `src/app/studio-ui.css`, and `tests/e2e/studio-ui.spec.ts`.

**Interfaces:** Apply the Task 1 control styles to the existing components and preserve their props and action calls. Use a visibly distinct section heading and status area for each workflow.

- [ ] Add checks for an owner opening `/studio/articles/new`, editing the title, and observing the existing disabled-to-enabled Save transition. Seed an article and a published revision in the isolated fixture to check review, translation, and distribution panels. Cover the unavailable-publication branch and a disconnected LinkedIn account. Assert the new visual action hierarchy uses explicit labels and wrapping action groups. Assert that the translation columns stack at 390 px and status messages remain available to assistive technology.
- [ ] Run `npm run test:e2e -- tests/e2e/studio-ui.spec.ts`. Confirm the new layout assertions fail while the existing workflow assertions still pass.
- [ ] Give the editor a focused writing surface with clearly labeled fields, monospaced Markdown, and adjacent save and status feedback. Use dividers and headings for history, review findings and sources, translation, and publication controls. Preserve all job states, locks, dirty-state notifications, revision actions, and existing scroll behavior.
- [ ] Style distribution’s channel sections, textareas, export links, approval controls, and outcomes. Keep the prerequisite for a published revision, the editor backlink, LinkedIn’s account and approval checks, and Substack’s manual publication workflow. Use the same Studio chrome for unavailable revisions.
- [ ] Rerun the browser probes. Walk through save, review, translation, publication, and distribution on synthetic content with local test services. Verify generated adaptations or use seeded adaptation states for UI verification when provider credentials are unavailable. Leave external posting untriggered. Commit the editor and distribution files.

## Task 4: Résumé, Settings, and Metrics

**Files:** Modify `src/app/studio/resume/page.tsx`, `src/features/resume/editor.tsx`, `src/app/resume.css`, `src/app/studio/settings/page.tsx`, `src/app/studio/metrics/page.tsx`, `src/app/studio/metrics/metrics.css`, `src/app/studio-ui.css`, `src/app/globals.css`, and `tests/e2e/studio-ui.spec.ts`. Use `src/features/resume/resume-content.tsx` for the existing public and private preview markup.

**Interfaces:** Use shared Studio control styles. Keep résumé’s public presentation styles independent of its Studio controls. Use the existing Metrics data and native table markup.

- [ ] Add browser coverage for the résumé’s Portuguese and English fieldsets, keyboard-operable preview tabs, and the disabled publish action for an incomplete draft. Check that Settings inputs and Metrics surfaces inherit the active theme. Test Metrics with populated and empty data, and assert that a wide table has an internal scroll area at 390 px.
- [ ] Run `npm run test:e2e -- tests/e2e/studio-ui.spec.ts`. Confirm the new surface and table assertions fail before the migration.
- [ ] Apply shared styles to résumé fieldsets, preview, and action feedback. Preserve two columns on wide screens, Portuguese then English in DOM order, and stack them at narrow widths. Keep the confirmation copy and focus behavior for discarding the draft, publishing both languages, and withdrawing the release.
- [ ] Style Settings as labeled field groups and use the shared save action. Apply the palette to Metrics summaries, the budget meter, status and timestamps, and tables. Replace legacy green Studio declarations and hard-coded white Metrics cards. Remove old selectors from `globals.css` only after confirming they have no remaining callers.
- [ ] Rerun the browser tests and the SQL suite. In the local fixture, verify that a published résumé pair survives draft edits and discard, that withdrawal affects both public pages, and that keyboard preview selection still works. Commit the remaining page styles.

## Task 5: Cross-route visual verification and regression checks

**Files:** Record results in `docs/operations/testing.md` if the new verification instructions are reusable. Keep screenshots in the session’s artifact directory.

- [ ] Build and run the production app against the isolated Supabase fixture. Use actual browser rendering at 1440 × 900, 768 × 1024, and 390 × 844. Visit Login, Studio home, a populated article editor, distribution, résumé, metrics, and settings at every width. Capture the key layouts in both light and dark mode and inspect focus, text contrast, wrapping, form spacing, and status visibility.
- [ ] In Chromium, confirm page-level horizontal scroll stays within the viewport, wide tables and code scroll internally, focus follows the layout, and no page or browser console errors occur. Reload private and public pages with each explicit theme selection. Compare the public home and a published article against the pre-change baseline in both locales.
- [ ] Run `npm run lint`, `npm run typecheck`, `npm test`, `npm run test:sql`, `npm run test:integration`, `npm run test:e2e`, and `npm run build`. Record command outcomes and fixture or provider coverage. For a real Google OAuth walkthrough, use the configured test owner and test callback. Record whether real OAuth was exercised separately from the authenticated fixture checks.
- [ ] Verify the feature diff contains UI, tests, and related documentation. Report the captures and any unresolved behavior. Commit any final verified adjustments by path.
