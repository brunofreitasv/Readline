# Research: Professional Blog Presentation

## Public visual system

**Decision** — Adapt the [reference home](https://www.taniarascia.com/), [archive](https://www.taniarascia.com/blog/), and [project list](https://www.taniarascia.com/projects/) to Readline's typography and accent colors. Use a compact navigation row, author-first home, compact archive rows, and a small project grid. Keep the article column narrow for long-form reading.

**Rationale** — The reference gives priority to the author and their work. Existing type and scoped CSS let the site achieve the same hierarchy with a distinct identity.

**Alternatives considered** — A new UI library or client-rendered navigation. The current components and CSS cover the required layout and interactions.

## Discovery and performance

**Decision** — Query active publication summaries by locale on the server, using bounded pages and deterministic ordering. Use native GET search and topic controls. Check query plans against a representative fixture before adding indexes beyond those required for archive ordering and tag filtering.

**Rationale** — The existing query reads full article bodies for list rendering and returns an empty list on errors. A summary projection, bounded result and explicit error state protect load time and improve feedback.

**Alternatives considered** — Loading the entire archive for browser filtering or operating a separate search service. Both add work outside the needs of the current archive.

## Résumé publish lifecycle

**Decision** — Use one private bilingual draft and a separate public bilingual snapshot. An owner-only database function verifies the expected draft revision and validates both sections and the English review reference in one transaction. A separate owner-only action withdraws the pair atomically.

**Rationale** — This matches the repository's database-enforced publication pattern and makes partial-language exposure impossible at the storage boundary.

**Alternatives considered** — Public profile fields overwritten on save, or separate PT and EN release records with separate publish actions. Both conflict with the clarified workflow.
