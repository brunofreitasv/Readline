# Implementation Plan: Professional Blog Presentation

**Branch**: `001-professional-blog` (Speckit feature identifier) | **Date**: 2026-12-12 | **Spec**: [spec.md](spec.md)

**Input**: Feature specification from `specs/001-professional-blog/spec.md`.

## Summary

Build an author-led home and dedicated Blog, Projects, About, and Resume pages in PT and EN. Use the personal introduction, compact article archive, and project collection of [Tania Rascia’s site](https://www.taniarascia.com/) as the visual reference. Keep Readline's own palette, typography, and article presentation. Add private résumé editing, preview, and an explicit action that publishes PT and EN together.

## Technical Context

- **Language/Version** — TypeScript 5.9 on the repository's supported Node 22.14+ or 24 releases.
- **Primary Dependencies** — Existing Next.js App Router, React, Supabase client, and Zod. Use Server Components, Server Actions, and scoped CSS.
- **Storage** — Supabase PostgreSQL. Reuse public profile and publication snapshots. Add the next ordered migration for résumé drafts and releases.
- **Testing** — Existing Vitest, embedded PostgreSQL, Supabase integration, and Playwright lanes.
- **Target Platform** — Public and private web pages on mobile and desktop.
- **Project Type** — Existing full-stack web app.
- **Performance Goals** — Use the [performance protocol](quickstart.md#performance-protocol). Every measured route must meet median LCP ≤ 2.5 s and median CLS ≤ 0.1. Existing measured routes must also meet median LCP ≤ 110% of baseline.
- **Constraints** — Keep presentation and archive browsing server rendered. Select summary fields only, bound list sizes, and keep editing code in Studio. Reuse existing fonts and avoid adding external requests or dependencies.
- **Scale/Scope** — A single owner, two public locales, complete paginated archives, one active bilingual résumé release.

## Constitution Check

| Gate | Before research and after design |
| --- | --- |
| Bilingual experience | Each section has a localized counterpart. Article links and published translation checks, RSS, and canonical metadata are preserved. |
| Publication integrity | Archive and project discovery use active snapshots. Résumé publication and withdrawal each update both languages in one transaction. English review is tied to the Portuguese source revision. |
| Studio privacy | Owner authorization at route and action boundaries and least privilege in PostgreSQL. Public reads access releases only. |
| Verification | Plan includes automated archive visibility and classification coverage, access denial, atomic résumé publication and withdrawal, and localized browser flows using existing test lanes. |
| Simplicity and operations | Existing stack, ordered migration, scoped CSS, and visible draft/published status. No exception required. |

## Project Structure

### Documentation (this feature)

- [Research](research.md)
- [Data model](data-model.md)
- [Public and Studio contracts](contracts/web.md)
- [Validation quickstart](quickstart.md)

### Source Code (repository root)

| Area | File and responsibility |
| --- | --- |
| Public layout | `src/app/portfolio.css` and `src/features/blog/header.tsx` for scoped public styles, navigation, and accessible social links. |
| Public pages | `src/app/[locale]/page.tsx`, `about/page.tsx`, and new `blog/page.tsx`, `projects/page.tsx`, `resume/page.tsx` under that locale. Apply the public shell to current PT and EN article pages. |
| Content and locale | `src/features/blog/queries.ts`, `language-switcher.tsx`, `metadata.ts`, and `src/app/sitemap.ts` for archive summaries, matching language destinations, and discovery. |
| Résumé | New `src/app/studio/resume/page.tsx` and `src/features/resume/` module for validation, public reads, owner writes and presentation. Add entry point in `src/app/studio/page.tsx`. |
| Persistence and coverage | `supabase/migrations/0011_professional_blog.sql`, `tests/sql/workflow.mjs`, and the existing `tests/unit/`, `tests/integration/`, and `tests/e2e/` lanes. |

**Structure Decision** — Keep the current app router and feature folders. Use a shared public shell at the existing public route locations to avoid moving article URLs or affecting Studio.

## Delivery Sequence

1. **Public shell and home (FR-001–003, 006, 010–013)** — Use a compact masthead, aligned content grid, clear current-section state, and author intro with an optional summary, configured social links, and a distinct Latest section above selected projects. Use the existing green accent and serif hierarchy, with a readable article column, restrained borders, responsive spacing, and visible keyboard focus. Carry active locale through navigation, headings and dates. Add public section metadata with equivalents and correctly mark the language of public content. Keep keyboard focus visible and in visual reading order. Keep URLs and images within the reading column and wide code scrolling within its container.
2. **Blog and Projects (FR-004–005, 012, 018)** — Add a compact title/date/topic archive, date grouping, and native search and filters. Project entries use a short summary and link to the canonical article. Preserve old tag links and article, feed and sitemap behavior. Cover content available in only one locale, archive paging and withdrawn posts. Give the empty Blog a Projects link, no matches a clear-filters action, and temporary failures a retry that preserves the query and topic.
3. **Résumé editor and public pages (FR-007–010, 012, 014–017)** — Add the ordered migration and ownership tests first. Implement the Studio editor, bilingual preview and English review confirmation, plus explicit Discard draft, Publish and Withdraw actions against the versioned draft contract. Format public experience and education as scan-friendly dated entries and skills as grouped lists. Cover failed validation and stale or repeated publish attempts. Specify keyboard order and the programmatically selected preview tab and language in Studio.
4. **Integration and release checks** — Use the quickstart to verify keyboard flows, small and large layouts, locale and content boundaries, production rendering, and performance. Include migration and staging checks in operational release notes where applicable.

## Complexity Tracking

No constitution exceptions.
