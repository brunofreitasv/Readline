# Configurable footer implementation plan

**Goal:** Allow the owner to edit or clear the public footer text from Studio → Identidade, using the existing Save and Publish button.

**Approach:** Add a nullable `site_settings.footer_text` column. NULL preserves the previous author credit, while an empty string deliberately hides the text. Use a versioned identity read/save contract so earlier deployed apps can still use v4 without losing the footer. Reuse existing owner and revision checks, and leave public navigation and profile/resume values alone.

- [x] Add failing schema, form, rendering, and SQL contract tests for customized and blank text.
- [x] Add migration 0030, including owner-only v5 functions and exact revision checks; keep v4 available for rolling deploy.
- [x] Add the optional-to-user field to Identity shared settings and render the configured text as plain React text.
- [x] Update mock/browser contracts and deployment documentation. Verify unit/SQL suites, lint, types and production build.
- [x] Commit and update existing draft PR #8; do not apply hosted migrations or deploy without authorization.

Validation: 381 unit tests passed; 30 SQL migrations including fresh and upgrade footer checks passed; eight security fixture tests passed; lint, typecheck, production build and diff check passed. Hydrated browser suite updated but not run because Chromium is unavailable in the executor. Hosted migration 0030 remains pending authorization.
