# Isolated Studio security checks

Install dependencies in a dedicated worktree with **no** Next.js production
environment files (`.env`, `.env.local`, `.env.production`,
`.env.production.local`). Do not copy files from the original checkout or
run another build concurrently; the harness replaces the local `.next` output.

```sh
node --test tests/security/fixture.test.mjs
node tests/security/smoke-http.mjs
node tests/security/auth-cookies.mjs
node tests/security/logout.mjs
node tests/security/headers.mjs
node tests/security/headers.mjs --https-site
node tests/security/headers.mjs --https-site --local-tls # requires OpenSSL
npx playwright install chromium
READLINE_SECURITY_TEST=1 npm run test:e2e
node tests/security/single-language-browser.mjs
```

Next is bound to IPv4 loopback at `http://localhost:3039` (using localhost
matches Next's absolute callback redirects). The fake Auth/Data API is at
`http://127.0.0.1:54389`. The runner uses the same synthetic settings to
build and start, disallows other target URLs, and refuses occupied ports.
It never reuses port 3000 or uses a hosted credential or provider.

The HTTP smoke test submits the actual login form, checks the mock received
the PKCE exchange, verifies owner, non-owner and anonymous outcomes, and
prints only selected response headers, cookie attribute booleans, and whether
the owner logout control is rendered. Failed assertions exit nonzero.
It also asserts the role boundary of all seven Studio paths and three protected
APIs for anonymous, invalid-session, non-owner and owner requests. The normal
profile-save form must deny non-owners without calling the Data API; the worker
must reject missing or invalid bearer credentials. A synthetic published
article is public, while a draft is not. Printed header values are observations;
the dedicated headers check asserts header policy.
The auth-cookie check asserts the policy on real loopback Next.js responses,
including PKCE, denied callbacks, refresh, and expired/stale cookie clearing
when sessions switch between single and chunked cookies.
The logout check POSTs the actual Studio form to a fresh production build.
It tests local scope, another session for the same owner, cookie deletion,
protected redirects, mismatched Origin rejection, and a visible retry on an
unexpected Auth error. Supabase access JWTs already issued may remain valid
until expiry; signing out revokes the current session's refresh credential.

- `mock-auth.mjs`: `startFixtureApp()` returns `{appOrigin, fixture, done,
  close}`; wait for `/login` to respond and always call `await app.close()`
  in a `finally` block. Running the module directly starts the stack for
  Playwright.
- `startMockAuth({port, ownerId, otherId})` starts only the mock. Use
  `port: 0` for an ephemeral unit-test port. The returned fixture exposes
  `nextSignIn('owner' | 'other')`, `issueSession(role, {expired, large, largeOnRefresh})`,
  `request(path, {method, body, session})`, `rejectNextLogout(status)`, `events()`,
  and `close()`. Event summaries omit raw query strings, headers, bodies, and tokens.
- `http-fixture.mjs`: `request()` permits only the two fixture origins
  and never follows redirects. `signIn(app, identity)` submits the rendered
  login form and returns the callback response, an in-memory cookie jar, and
  safe cookie attribute summaries. `setCookies` updates a jar from a
  response; `cookieHeader` serializes it for the next local request.
  Never log session objects or cookie values. Keep tracing and HAR off.

The headers check compares each production HTML response's CSP nonce with its
rendered theme and Next.js scripts. It also checks spoofed request headers,
RSC navigation responses, private and OAuth callback cache controls, download
headers and cookie refresh. The HTTPS variant configures only a synthetic HTTPS
site origin, still uses the same loopback HTTP transport, and does not start
OAuth. Add `--local-tls` to check the wire response over a disposable trusted
TLS connection into the same loopback production app. It asserts Secure flags
on refreshed chunks and deletion, and anti-framing response headers. It does not
verify browser enforcement, browser cookie handling, or external OAuth. To
select the browser CSP suite after installing Chromium:

```sh
READLINE_SECURITY_TEST=1 npx playwright test tests/e2e/security-headers.spec.ts
```

The mock exercises the app's HTTP path and Supabase SDK, not actual Google
sign-in, real Supabase authentication, RLS, or token revocation. The default mock
Data API rejects writes; supported POST RPCs read Studio status. The
single-language browser test opts into a disposable migrated PGlite database
for actual Settings/CV mutations, with synthetic Auth and an allowlisted HTTP
adapter. Set PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH to an installed Chromium binary
only when the regular browser is unavailable, and READLINE_SCREENSHOT_DIR to
retain screenshots. Browser enforcement and workflows requiring real
Supabase need separate checks in [disposable local environments](../../docs/operations/testing.md).

### Hydrated editorial workflow

Run the isolated article checks with the production Next.js bundle, fixture Auth, and a disposable PGlite database migrated through the latest SQL:

```sh
READLINE_SECURITY_TEST=1 READLINE_EDITORIAL_ARTICLE=1 npm run test:e2e -- editorial-studio.spec.ts
```

Use `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` if a local Chromium binary is needed. The fixture seeds synthetic review findings and preview evidence. Working-draft autosaves update the isolated draft projection; only explicit saves create immutable revision history. Its loopback HTTP adapter invokes real SQL for article saves, review queue/cancel, batch application, publication, and disabled Buffer distribution status. The browser verifies that the original and its update publish without configured Buffer channels. This fixture runs neither the Gemini/Tavily worker nor external delivery and does not replace real PostgREST testing. `npm run test:sql` separately exercises the Buffer ledger with synthetic previews and receipts.
