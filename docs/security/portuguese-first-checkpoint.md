# Portuguese-first migration checkpoint

This is local test evidence, not a deployment verification. Baseline `250fc04`
includes the design and plan on top of application main `4970c38`. Node
24.24.0 / npm 11.21.3, locked dependencies, embedded PGlite, synthetic data.

- Baseline: `npm test` 120/120 in 22 files; `npm run test:sql` applied all
  17 migrations and passed both 0012 upgrade cases. The disposable migration
  input is the checked-in, ordered ledger `0001_owner.sql` through
  `0017_settings_translation.sql`, with sequence assertions and a 24-table
  public schema with RLS. This does not read or simulate Supabase remote
  migration history. The previously reported hosted ledger ending at 0012
  despite schema changes through 0017 remains an unresolved release gate.
- RED: checking that the new fixture covers both source directions failed on
  the existing 0012→0017 seed, whose only original language was Portuguese.
- GREEN: all legacy SQL passes at 0017, and both reviewed and unreviewed résumé
  fixtures pass the new preservation check at the checkpoint. Zero product
  successor migrations existed in Task 0.
- Rehearsal: a temporary synthetic successor added a column and retired pending
  translation work while preserving uncertain usage and original data. Both
  fixture variants passed. Separate temporary destructive mutations were
  rejected for rewriting an unrelated review job, making a withdrawn
  publication live, and granting anonymous access to private settings drafts.
  None of those rehearsal migrations were retained.

## What the checkpoint captures

The 0017 fixture extends the original 0012 data through the actual owner and
service-role SQL paths. It captures active, absent and stale alternate
publications in both authoring directions, a curated stale English translation,
an unpublished current draft, a withdrawn snapshot, and exact publication
IDs, revision provenance, hashes and URL slugs. It also captures pair reviews,
unpublished résumé and settings edits, translation history, frozen public
résumé/settings, pending subject translation requests, queued and leased
article translation jobs, review/adaptation jobs, usage ledger rows with
reserved/uncertain/settled charges, a manual Substack publication and a
simulated uncertain LinkedIn dispatch. No message is sent.

Snapshot comparisons retain all legacy fields and rows, allow additive
columns, and explicitly permit only scoped retirement bookkeeping for obsolete
translation jobs and their reservations/request links. They also check table
grants, enabled RLS and real anonymous/non-owner reads of the seeded rows.
Any new RPC grants, public representation additions or successor-specific
business rules still need their own tests. Legacy assertions, including the
0017 restore contract, continue to execute at 0017 without being relaxed.

Not run: browser UI; real Supabase/PostgREST/Auth; physical backup/restore;
real providers, OAuth or social sends; hosted schema or ledger checks;
production deployment. No production credentials were used.
