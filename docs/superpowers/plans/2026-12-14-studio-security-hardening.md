# Readline Studio Security Hardening Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Harden Readline's authentication/session handling and browser security without changing its owner-only authorization model or editorial workflow.

**Architecture:** Retain the existing server-side Supabase client, Google OAuth PKCE callback, database RLS and per-action owner checks. Centralize cookie options, add a current-session logout, and use the existing Next.js proxy to enforce a per-request nonce-based CSP, with baseline response headers configured centrally. Verify each change in isolation and then as an end-to-end user flow.

**Tech stack:** Next.js 16.4.6 App Router, TypeScript, React 19, @supabase/ssr 0.6.1, @supabase/supabase-js 2.57.4, Vitest, Playwright, PGlite.

**Spec:** Embedded design brief below. Baseline: [Readline main f21eb050](https://github.com/brunofreitasv/Readline/commit/f21eb05074aea207b47c009fd5dea3a4431c0440), verified 2026-12-14. Intended repository location: `docs/superpowers/plans/2026-12-14-studio-security-hardening.md`.

**Status:** Proposed implementation plan; no product code, GitHub changes, migrations, or deployment performed.

## Design brief (spec)

The local audit confirmed three defense-in-depth gaps: Supabase session and PKCE cookies lacked HttpOnly, login responses lacked security headers, and no owner sign-out was available. It did not demonstrate authentication bypass or an exploitable XSS. The audit used a simulated Auth API and embedded PostgreSQL; real Google authentication, full E2E, and production headers remain unverified.

### Chosen approach and alternatives
- **Recommended:** Keep server-only authentication, share cookie policy between existing server client and proxy, add a small server action for logout, and enforce nonce CSP. This fits the existing architecture and requires no database change.
- Header-only patch: simpler, but leaves session theft exposure and no logout.
- Full authentication redesign/BFF or formal Spec Kit cycle: disproportionate to these well-defined behaviors; introduces new security and migration risks.
- Assumed product decision: logout affects only the current Readline session, not other devices, Google, or the connected LinkedIn account.

### Acceptance requirements
| ID | Required behavior |
|---|---|
| S1 | OAuth verifier, new session, refreshed/chunked cookies: HttpOnly, SameSite=Lax, Path=/, host-only; Secure on HTTPS. Plain HTTP permitted only on loopback development/test. Preserve SDK expiry and deletion semantics. |
| S2 | Owner can click accessible **Sair** from every Studio route. Successful POST revokes this session's refresh credential and removes its cookies; redirects to /login. Repeated/anonymous logout is harmless; failures are visible and never reported as confirmed revocation. |
| S3 | Login/Studio and public HTML enforce a per-document CSP with unique nonce, no production unsafe-inline/unsafe-eval in script-src, no framing, no plugins; one policy on both request and response. All routes get appropriate baseline headers; private responses and callbacks are non-cacheable. |
| S4 | Owner can still complete Google PKCE, refresh session, navigate Studio, save content, download exports, use PT/EN public site/theme, and initiate LinkedIn OAuth when configured. Anonymous, signed-in non-owner, and invalid sessions cannot read/write private data or invoke owner actions. |
| S5 | A reviewable evidence trail records baseline red, fixed green, exact SHA/commands/exit status, and PASS/FAIL/NOT RUN. No hosted database mutation, actual social publishing, or production deployment in this plan. |

Supabase access tokens already issued may remain valid until their expiry even after logout; do not claim immediate revocation of all JWTs. Do not add a new token/session store or global logout. A shorter JWT lifetime or online session validation is separate policy work.

## Global constraints
- Use Node.js 22 or 24, npm 10 or 11; preserve pinned dependencies and lockfile unless an independently demonstrated compatibility problem warrants review.
- Keep project conventions and read AGENTS.md and installed Next.js documentation before coding.
- Never use hosted Supabase credentials/data, real AI/LinkedIn credentials, or a production deployment as a test target. Provision a loopback disposable stack and unique test users; stop the worker.
- Preserve owner UUID authorization (`requireOwner`, RLS), callback PKCE, server action origin protections, content sanitization, export headers, and routes. No service-role keys or session values in logs, screenshots, fixtures or client bundles.
- Changes on a dedicated local branch/worktree. No merge/deploy or hosted configuration changes without separate authorization.
- No migrations required for these three fixes. Do not change RLS or mask a failing check by weakening it.

## Review focus
1. HTTPS behind a proxy vs local HTTP production build: a configured HTTPS origin must yield Secure, regardless of internal HTTP transport.
2. SDK refresh/deletion and multi-part cookies: all chunks use identical flags; expiry/delete semantics and rotated token persistence remain intact.
3. Logout network errors, expired session, double-click and browser back: user sees honest failure/success, stale session cannot silently return after a successful logout.
4. Nonce changes and response reconstruction: hydration, inline theme restoration, RSC navigation and token refresh must not lose CSP or a cookie.
5. External auth redirects and public assets: only required OAuth origins are allowed; no browser CSP errors blocking legitimate navigation, images or fonts.

---

## Task 0 — Prepare isolated, reproducible verification

**Files:** Modify `playwright.config.ts` (dedicated security test mode only), `docs/operations/testing.md`; create `tests/security/README.md` and a loopback-only fixture harness `tests/security/mock-auth.mjs`. No product changes.

- [ ] **Record baseline.** Verify git SHA/clean state, create an isolated worktree from main (`git worktree` or Superpowers skill). Run `npm ci`, `npm test`, `npm run test:sql`, `npm run lint`, `npm run typecheck`, `npm run build`. Never let the build use a hosted .env.local; the Next public URL is inlined at build time. Record results rather than assuming the audit's historical passes.
- [ ] **Write fixture/harness.** Use Node HTTP loopback mock Auth/Data API on dedicated port (e.g. 54389), a separate Next production instance on 3039, with fake owner/non-owner identities, valid/invalid fixture tokens, PKCE exchange, refresh, logout, and private marker rows. The mock must refuse mutations and all outbound provider calls. Set the same loopback URL at build and runtime. Assert the mock receives expected Auth requests so a dead backend cannot falsely pass denial tests.
- [ ] **Write safety checks.** Refuse non-loopback Supabase URL, test if owner and other IDs are distinct, abort if app port already occupied, and require a fresh server (do not reuse the old hosted-backed app on port 3000). Test harness exits nonzero on failed assertions. Browser install check: run `npx playwright install chromium`; use actual browser launch rather than presence of a wrapper executable.
- [ ] **Reproduce all three findings.** Capture cookie attribute booleans (never values), header names/values without secrets, absent owner logout, and owner/non-owner contrast. Record that a deliberate protected-mutation request is stopped before Data API writes. Use disposable Supabase for actual auth/integration, mock only for synthetic OAuth behavior. Validate the harness itself in baseline; red finding assertions belong to Tasks 1–3.
- [ ] Commit the harness and testing notes separately if approved to execute: `test: establish isolated Studio security harness`.

## Task 1 — Harden session cookie writes

**Files:**
- Create `src/lib/supabase/cookie-options.ts`
- Modify `src/lib/supabase/server.ts`, `src/proxy.ts`
- Test `tests/unit/auth-cookie-options.test.ts`, `tests/security/auth-cookies.mjs`

**Interface:** `authCookieOptions(siteUrl: string): Pick<CookieOptions, 'httpOnly' | 'secure' | 'sameSite' | 'path'>` using SDK cookie types available at the pinned version. Validate SITE_URL as an origin with http://localhost or loopback permitted solely for local/test; external origins must use HTTPS. Do not derive security from arbitrary incoming Host or X-Forwarded-Proto.

- [ ] **Write failing unit tests and assertions.**
  - `authCookieOptions('https://readline.example.test')` equals `{httpOnly:true, secure:true, sameSite:'lax', path:'/'}`.
  - `authCookieOptions('http://127.0.0.1:3039').secure` is false; HTTPS loopback is Secure.
  - Reject remote HTTP, malformed URL, credentials, path/query/fragment; missing production configuration must fail closed. No Domain option.
  - Run `npx vitest run tests/unit/auth-cookie-options.test.ts`; expect red before implementation.
- [ ] **Write failing behavioral tests:** For actual app responses, start PKCE via login server action; confirm callback only accepts fixture owner and valid code. Inspect each auth cookie's flags at verifier creation, successful exchange, refresh and chunked-cookie rotation. Assert cookie clearing retains the correct name/path and Max-Age=0 (or expired date). For HTTP loopback expect no Secure; for a dedicated HTTPS test origin expect Secure. In a browser with the real app-set cookie, confirm session is visible in cookie metadata but absent from document.cookie; do not merely inject an HttpOnly cookie in the fixture.
- [ ] **Implement helper and wire both clients.** Pass `cookieOptions: authCookieOptions(validatedOrigin)` to createServerClient in server.ts and proxy.ts; ensure SDK setAll options are preserved, including expiration and delete, while the required security flags are enforced on every outgoing chunk. Inspect pinned SSR source rather than assuming latest APIs. Preserve getUser() and requireOwner(). Check no createBrowserClient reads the session; theme state remains separate localStorage. Do not change cookie names.
- [ ] **Green:** unit test above; local HTTP harness; disposable owner/non-owner integration/refresh; HTTPS cookie check. Test that owner callback reaches /studio and refresh does not unauthenticate a valid owner. Inspect only attribute booleans. If a browser/HTTPS service is missing, report NOT RUN instead of substituting a fixture assertion.
- [ ] Commit `fix(auth): enforce server-only session cookie policy`.

## Task 2 — Add explicit current-session logout

**Files:**
- Create `src/features/auth/actions.ts`
- Modify `src/app/studio/layout.tsx`, `src/app/login/page.tsx` (logout-failure notice), `src/app/studio-ui.css` only if needed
- Test `tests/e2e/studio-logout.spec.ts`, extend local mock Auth harness

**Interface:** `export async function signOutAction(): Promise<never>` (server action). Redirect destinations: `/login` on successful logout or already signed out; `/login?error=logout` for a revocation failure, with visible retry message “Não foi possível confirmar o encerramento da sessão. Volte ao estúdio e tente novamente.” and a fixed link to /studio. Never echo provider error/token.

- [ ] **Write failing tests:** owner sees `getByRole('button',{name:'Sair',exact:true})` on each Studio page; click sends POST and redirects to /login, refresh credentials removed in disposable Auth, SDK expires all session chunks, and reload/direct /studio/settings/export requests redirect to login. Browser back/reload must not restore server-authorized private content. Assert non-owner/anonymous repeated logout is harmless. Cross-origin action request is rejected; no mutating GET endpoint. Inject Auth failure and verify clear retry message, not a false success. Two independent local sessions: signing out one must not revoke the other. Verify the test uses a real server response, not a hand-cleared browser cookie.
- [ ] Run `npx playwright test tests/e2e/studio-logout.spec.ts` in dedicated browser configuration; expect red on missing control before implementing. Also run mock HTTP logout checks to cover failure, idempotency and origin handling.
- [ ] **Implement action:** createClient().auth.signOut({scope:'local'}); inspect returned error. Treat only SDK's actual no-session case as already signed out, not arbitrary failures. On success preserve SDK cookie deletions from Task 1 and redirect; invalidate Studio layout/router data as needed. Do not catch Next redirect exceptions; don't use admin key, global signout, or disconnect external providers.
- [ ] Render a `<form action={signOutAction}>` with `<button type="submit">Sair</button>` in Studio layout; style as existing button, ensure keyboard and mobile layout. Render the distinct retry notice and Studio link on /login for the fixed error=logout value; retain existing generic unauthorized handling for other values. The pinned SDK leaves the local session intact for an unexpected signOut API error and ignores already-invalid 401/403/404 sessions; verify these behaviors. Never misreport server revocation when it is uncertain.
- [ ] **Green:** rerun targeted E2E plus `npm run test:integration`, mock logout negative checks and existing Studio navigation tests. Document the remaining JWT expiry window in testing notes.
- [ ] Commit `feat(auth): support explicit Studio logout`.

## Task 3 — Enforce browser security headers and nonce CSP

**Files:**
- Create `src/lib/security/headers.ts`
- Modify `src/proxy.ts`, `src/app/layout.tsx`, `next.config.ts`, `src/app/auth/callback/route.ts` (no-store/no-referrer)
- Test `tests/unit/security-headers.test.ts`, `tests/security/headers.mjs`, `tests/e2e/security-headers.spec.ts`

**Interfaces:** `buildContentSecurityPolicy(nonce: string, options: {development: boolean; supabaseOrigin: string}): string`; `createSecurityNonce(): string`, 128+ bits of randomness encoded base64. Generate internally on each matching HTML/document request; never accept header-supplied nonce. Forward CSP on the modified request and response; set `x-nonce` request header for layout. Preserve locale header and all response cookies through refresh.

- [ ] **Write failing tests:** two separate /login document responses have distinct nonces; request/response nonce and theme script nonce match; no prod script unsafe-inline/unsafe-eval; browser blocks an un-nonced inline test script in a synthetic fixture and blocks framing from a separate local origin. Confirm allowed hydrated React actions, saved theme, public links/assets, PT/EN navigation, OAuth initiation+callback and owner Studio navigation work. Confirm a forged inbound x-nonce/CSP does not set the response policy.
- [ ] **Baseline headers test:** /, /pt, /en, /login, /studio, /auth/callback and relevant APIs return X-Content-Type-Options: nosniff, X-Frame-Options: DENY and Referrer-Policy: strict-origin-when-cross-origin (callback/private responses may be no-referrer). Private response Cache-Control includes no-store. Verify exports preserve attachment disposition, media type and nosniff. HSTS max-age=31536000 only on configured HTTPS production; no includeSubDomains/preload without separate decision.
- [ ] Run `npx vitest run tests/unit/security-headers.test.ts`; run fixture header checks and `npx playwright test tests/e2e/security-headers.spec.ts` with a **production** build (dev CSP allows HMR); expect red.
- [ ] **Implement baseline headers centrally** via next.config.ts headers() for app responses, using explicit route overrides when needed. Keep existing CSRF config and export-specific headers. Add no-store/no-referrer to Google callback and private redirects; avoid caching any response with auth cookies. Do not add broad CORS or global permissive policy.
- [ ] **Implement CSP:** use Next 16's documented nonce pattern in proxy; expand matcher to all HTML routes (/ including redirect, /login, /studio/:path*, /pt/:path*, /en/:path*) while excluding static assets. Continue owner session refresh only on Studio. If setAll recreates response, reapply CSP and request headers/cookies to the final response. RootLayout reads `x-nonce` via headers() and attaches nonce to the existing restoreTheme script. Ensure Next runtime scripts also get nonce; do not remove theme script or disable hydration.
- [ ] Start from this policy, then prove actual browser compatibility: `default-src 'self'; script-src 'self' 'nonce-<nonce>' 'strict-dynamic'; style-src 'self' 'unsafe-inline'; img-src 'self' https: data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-src 'none'; frame-ancestors 'none'; form-action 'self' <exact Supabase origin> https://accounts.google.com https://www.linkedin.com`. Explicit form destinations accommodate OAuth redirect chains; verify both Google and LinkedIn in disposable/staging or mark unverified. Do not add wildcards for script or form destinations; retain the conservative inline-style allowance only for compatibility during this patch and document it; narrow if actual browser verification demonstrates it is unnecessary. Dev-only HMR may require explicit loopback WebSocket and unsafe-eval; never production. Existing remote Markdown images are restricted to HTTPS/data and same origin.
- [ ] **Green:** targeted unit/header tests, actual Playwright production-build checks (no unexpected CSP violations, hydrated controls, both mobile and desktop, owner/non-owner and OAuth boundaries). Test refreshed cookies remain present after proxy response recreation. Browser CSP report-only can be used temporarily in disposable tests but enforcement must be present in the final patch. If browser evidence remains blocked, keep enforcement change unmerged pending validation.
- [ ] Commit `fix(security): enforce headers and nonce-based CSP`.

## Task 4 — Independent regression, evidence and delivery gate

**Files:** Extend `docs/operations/testing.md` with command matrix; create `docs/security/studio-hardening-validation.md` recording candidate SHA, commands, results, and remaining limitations. Reuse existing `tests/sql/workflow.mjs`, integration and E2E suites.

- [ ] Verify no hosted configuration was used. Run from fresh isolated candidate: `npm ci`; `npm test`; `npm run test:sql`; `npm run lint`; `npm run typecheck`; `npm run build`; `npm audit --json` (record registry access and findings); `npm run test:integration` using the documented disposable stack runner; `npm run test:e2e` using fresh loopback server with both accounts; run additional production-build security harness checks.
- [ ] Run the previous authorization matrix: anonymous, non-owner, invalid token, valid owner across all seven Studio routes and three protected APIs; direct mutation action, worker missing/invalid bearer, public read of only published snapshot. Validate 19 tables' RLS and private row isolation using the disposable database, and all 12 migrations. Existing test counts may increase; report observed counts, not historical counts.
- [ ] With a **disposable HTTPS staging or local TLS environment**, verify actual Set-Cookie flags, application session refresh, logout/revoked refresh token and anti-framing; confirm real Google PKCE using explicitly authorized test OAuth client/accounts. No actual LinkedIn publication, Gemini/Tavily charge or production data. A mock token exchange and password-based Playwright fixture do not certify actual Google OAuth. Record any external checks as NOT RUN until allowed and available.
- [ ] Verify private and public UI: theme restoration, login, all Studio screens, RSC navigation, saved draft and published visibility in PT/EN; exports and public assets. Check nonce CSP is enforced, private response no-store, no regressions in stylesheet/fonts; use screenshots without session values or confidential content. Compare baseline public LCP if CSP proxy expands dynamic rendering.
- [ ] **Review gate:** independently inspect final diff for all cookie writers, redirects, nonce injection, cache behavior, action authentication, key exposure, test bypasses/skip logic and unintended migrations or dependency updates. Re-run verification on the exact candidate SHA after fixes. Do not accept a green test that skipped critical cases. Do not label the application “secure” based solely on these checks.
- [ ] Record evidence in validation report: `SHA | check | expected | observed | exit code | safe artifact | PASS/FAIL/NOT RUN`. Reject merge recommendation for any critical failure or incomplete mandatory browser/auth verification. If staging Google OAuth cannot be run yet, deliver the candidate as a draft PR with an explicit release blocker; no deployment.
- [ ] Review scope and diff; commit documentation as `docs: record Studio security validation`. Deliver a draft PR/branch only if authorized. No automatic merge/deploy.

## Primary references
- [Next.js Content Security Policy](https://nextjs.org/docs/app/guides/content-security-policy) (use the installed-version documentation for exact APIs)
- [Next.js Server Actions config and same-origin protections](https://nextjs.org/docs/app/api-reference/config/next-config-js/serverActions)
- [Supabase SSR advanced guide](https://supabase.com/docs/guides/auth/server-side/advanced-guide) (HttpOnly is appropriate for Readline's server-only auth architecture; validate no browser-side auth client relies on session access)
- [Supabase signOut](https://supabase.com/docs/reference/javascript/auth-signout) (current-session scope, revocation limitations)
- [Readline testing guide at baseline](https://github.com/brunofreitasv/Readline/blob/f21eb05/docs/operations/testing.md)

**Suggested execution:** Implement Tasks 0–4 in order, small commits and independent review gates. The auth cookie and logout work must coordinate with CSP in proxy.ts. Stop for review if valid owner auth, Google redirect, or browser verification fails; do not weaken the security policy to obtain a green check.
