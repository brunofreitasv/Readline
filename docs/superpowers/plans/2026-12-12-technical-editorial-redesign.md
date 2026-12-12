# Readline Technical Editorial Redesign Implementation Plan

**Goal** — Give the existing bilingual publication the specified technical editorial identity across every public route.

**Architecture** — Keep the current App Router, locale routes, archive queries, and Supabase publication snapshots. Adapt the public shell and lists. Scope theme tokens to the public experience and keep publishing and Studio separate.

1. **Public foundation** — Update `src/app/portfolio.css` with the exact light tokens and matching dark tokens. Serve the licensed fonts locally. Refactor the shared wordmark, navigation and footer. Add one persistent theme toggle that honors the system preference on first visit.
2. **Editorial home** — Replace the personal bio hero with the specified localized copy. Use configured GitHub and LinkedIn URLs and the existing RSS feed. Use the latest article from the Writing archive as the feature, read its body only for the reading estimate, and omit it from Latest. Use the first existing tag as the category. Keep the bio and résumé accessible from About and the footer.
3. **Secondary pages** — Reuse the same tokens and article list on Writing, Projects, About and Résumé. Restyle long-form article typography, tables, tags, code and blockquotes while preserving URLs and Markdown sanitization.
4. **Verification** — Update Playwright coverage for the new content order, real featured data, mobile navigation and theme persistence. Inspect the running application at 1440 × 900, 768 × 1024 and 390 × 844 with synthetic local content. Verify both locales, dark mode, accessibility, console output, and the existing unit, SQL, integration, lint, TypeScript and build checks.
