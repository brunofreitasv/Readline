# Editorial backup and restore

This is a private editorial archive, not a full disaster-recovery backup. It
contains unpublished content and translation candidates. Store the archive in
private, encrypted storage. Run the commands in a trusted local environment;
restore transiently extracts plaintext SQL to the OS temporary directory,
then deletes it. Use only archives created and retained by your own backup
process; a dump is executable database input, not an interchange format for
untrusted files.

## What it preserves

- Articles, heads, exact reviewed pairs and approvals, selected PT/EN original,
  immutable revision hashes/provenance, and public snapshots (including
  withdrawal records).
- The existing public résumé release and public settings, plus private résumé,
  profile and identity drafts, current review state, and displaced translations.
- Private translation request rows and completed candidate results. Restore keeps
  completed results that still match their drafts, and removes requests without
  results. The draft foreign keys clear their pointers to those removed requests.
  Finished, installed or reviewed drafts and live snapshots are not reset.

The archive excludes Auth users and sessions, the owners table, credentials and
Vault, queue/jobs (all states), usage reservations and metrics, article review
findings, and social connections/adaptations/distribution records. Restoring
does not enqueue jobs, retranslate copy, republish or send anything. A draft
whose queued, running, failed or uncertain translation had no result must be
prepared again or completed manually. **Do not resume workers in a recovery
environment until you reconcile current-month provider usage and uncertain
outcomes against independently retained records.** This archive does not
restore the old budget balance or establish whether an external send occurred.

## Run a disposable restore drill

1. Use compatible PostgreSQL client tools and PowerShell. Set `PGHOST`,
   `PGPORT`, `PGDATABASE`, `PGUSER`, and the PostgreSQL password file for the
   source database. On schema 0017 or later, run
   `./scripts/backup.ps1 -Archive editorial.dump`. Record the source migration
   version alongside the archive and verify recovery before relying on it.
2. Apply the same migration version to a new **disposable** staging database.
   Keep the app private and scheduled/manual workers off. Provision exactly one
   owner in `public.owners`, using the archive owner's UUID; configure Auth
   separately if testing sign-in. Check the destination settings explicitly.
3. Point the PostgreSQL client at staging and run
   `./scripts/restore.ps1 -Archive editorial.dump -OwnerId <archive-owner-uuid> -ConfirmDisposableTarget`.
   This allows only an exact, duplicate-free set of data-only archive entries.
   Restore is transactional, requires the owner UUID and empty editorial/queue
   state, and replaces only the unmodified résumé seed row. Migrations remain
   responsible for ACLs/RLS; the restore does not import or disable them.
4. Compare public URLs, frozen hashes/timestamps, withdraw state, article
   directions and pair reviews, the current bilingual résumé, both private
   settings sections and their archives, and the requests that still have
   results. Verify anonymous visitors cannot see drafts and the job queue is
   empty.

For a legacy six-table archive, restore it onto a disposable instance at the
**archive's original schema version**, then apply the newer migrations in
order. In particular, restore a pre-0013 archive before applying 0013 so
the generalized links are backfilled from legacy PT links without rehashing.
The six-table format cannot recover résumé drafts/releases, pair reviews or
other omitted state; the restore must not imply that this content was saved.
A six-table restore leaves any untouched migration-seeded résumé row in place.
