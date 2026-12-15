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
  profile and identity drafts, legacy review state, canonical locale markers, and displaced or withdrawn content.
- Shipped article-edition provenance and private snapshots of editions replaced after migration 0019.
- Private translation request rows and completed candidate results. Restore keeps
  retained results for private reference and removes requests without results.
  Latest schema invalidates retired résumé and settings requests, clears any
  remaining résumé pointer, and retains the old PT/EN data as private history.
  The new canonical CV payload is included in the same data-only table dump.
  When restoring pre-0023 data into a compatible current staging schema, the
  COPY column list identifies that it lacks the canonical CV field; after
  guard and cleanup, the restore transaction promotes the legacy published
  settings and recorded meaningful CV draft to the new fields. A modern
  archive preserves its existing canonical payload and untouched sections
  verbatim. No release is republished or reset.

The archive excludes Auth/owners/sessions, credentials, Vault, all jobs,
usage reservations, article review findings, historical social delivery records,
the Readline publication outbox, and all n8n state. It is not a replay source.
The importer requires an empty publication outbox when the target schema has
one, uses data-only writes, and checks that no publication event was created.
Restoring a public snapshot does not republish it or enqueue anything. A
later intentional publication update is a new action, not a replay. Never
requeue retired translation or channel jobs.

## Full disaster recovery

Pause Studio publication writes and both sides of distribution: stop Cron and
manual worker calls, n8n intake/processor/approvals, and any live connector.
Drain in-flight work and record the cutoff. Take coordinated encrypted backups
of the full Readline database (including Auth, Vault, queue, review/spend and
publication outbox identity, envelopes and versions), n8n inbox/destinations
(including watermarks, approval latches, attempts and receipts), and the n8n
application database, credentials and encryption key. Back up secrets
securely/separately. Keep matching app and workflow versions and a recovery
manifest. A consistent cutoff across databases matters more than dump order.

Restore and validate all three stores together in a private environment. Keep
dispatch and approvals off while comparing each article’s current publication
and outbox UUID/version with inbox watermarks/receipts and the remote record.
Reconcile uncertain deliveries/sends and monthly provider usage; never reset a
destination send latch or blindly replay an event. Verify origin/credentials
and explicitly reopen dry-run dispatch first. Do not infer authorization for
live X from a restored credential or a previously dry-run approval.

If only editorial content was recovered, keep the old inbox isolated. Restored
article UUIDs can match retained inbox watermarks even though the event UUIDs
and version counters were not restored. Do not point the recovered app at the
old inbox or try to reseed historical events. Reconcile versions, approvals
and receipts with an operator-approved plan before pairing those stores, or
start a separately isolated dry-run rehearsal. Neither archive nor restore
establishes whether an external send happened.

## Run a disposable restore drill

1. Use compatible PostgreSQL client tools and PowerShell. Set `PGHOST`,
   `PGPORT`, `PGDATABASE`, `PGUSER`, and the PostgreSQL password file for the
   source database. On schema 0019 or later, run
   `./scripts/backup.ps1 -Archive editorial.dump`. Record the source migration
   version alongside the archive and verify recovery before relying on it.
   Do not take/use an intermediate 0022-only archive for direct current-schema
   restoration: its CV COPY marker cannot distinguish it from 0021. Restore
   at the recorded source schema, with writes paused, then migrate forward.
   Use matching historical backup code or the tested full-database backup
   procedure for earlier schemas; the current script intentionally requires
   the private edition archive table.
2. Apply the same migration version to a new **disposable** staging database.
   Keep the app private and scheduled/manual workers off. Provision exactly one
   owner in `public.owners`, using the archive owner's UUID; configure Auth
   separately if testing sign-in. Check the destination settings explicitly.
3. Point the PostgreSQL client at staging and run
   `./scripts/restore.ps1 -Archive editorial.dump -OwnerId <archive-owner-uuid> -ConfirmDisposableTarget`.
   This allows only an exact, duplicate-free set of data-only archive entries.
   Restore is transactional, requires the owner UUID and empty editorial/queue
   state (including the outbox when present), and replaces only the unmodified résumé seed row. Migrations remain
   responsible for ACLs/RLS; the restore does not import or disable them.
4. Compare public URLs, frozen hashes/timestamps, withdraw state, article
   directions and existing pair reviews, generated editions and exact displaced
   copies, the legacy paired or canonical résumé release, both settings sections
   and their source markers, and historic request results. Verify anonymous
   visitors and signed-in non-owners cannot see private copies, withdrawn rows
   or drafts, and that both the job queue and the outbox (when present) are empty.

For a legacy six-table archive, restore it onto a disposable instance at the
**archive's original schema version**, then apply the newer migrations in
order. In particular, restore a pre-0013 archive before applying 0013 so
the generalized links are backfilled from legacy PT links without rehashing.
The six-table format cannot recover résumé drafts/releases, pair reviews or
other omitted state; the restore must not imply that this content was saved.
A six-table restore leaves any untouched migration-seeded résumé row in place.
