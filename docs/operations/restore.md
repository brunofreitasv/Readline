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

The archive excludes Auth/owners/sessions, credentials, Vault, jobs and usage
accounting, article review findings, historical social receipts, the immutable
publication outbox, Buffer settings/channels/destination records, and any
retired connector database. Private editorial content is included as listed
above; private distribution payload and provider credentials are not. The
database never holds the Buffer API key.

The importer accepts only data for the editorial tables and refuses a target
with existing outbox or Buffer state. It verifies that the restored content
did not create events, jobs, or distribution configuration or receipts.
Restoring a public snapshot does not republish it. A later intentional update
is a new action, not a replay. Never reseed historical events, queue retired
work, or use this archive to recover a publication version watermark.

## Full disaster recovery

Before restoring or re-enabling anything, pause publication writes, disable
distribution and stop Cron, manual worker calls and any legacy connector.
Drain in-flight requests where possible and record a cutoff; a request already
armed could still have created an external item. Take an encrypted full database
backup covering Auth, Vault, jobs, review/spend, the immutable publication
outbox UUIDs/version watermarks and both old and new distribution receipts,
approvals and arm state. Retain secured legacy connector backups/volumes if
needed for historical reconciliation; leave those services off. Store server
keys separately from the backup and keep the matching app version and a
recovery manifest.

Restore the full database and matching app in private isolation with no
scheduler or active connector. Compare the restored data to the last known
cutoff: current public snapshot, latest event version per article, account and
channel identities, outstanding previews/approvals, armed or uncertain sends,
provider post IDs and known receipts. Reconcile against the matching external
Buffer items and any legacy receipts before reconnecting or enabling delivery;
include external posts created after the backup. A stale backup can omit the
very evidence that a send happened. Never reset one-time authorization,
convert unknown into failed, or replay missing intents to make records match.
Keep dispatch off until you can rule out replay. Reconcile provider spend as
well. Test the matching connection in draft mode first; production live
authority must be explicit and cannot come from restored configuration or a
previous draft.

If only editorial content was recovered, keep it isolated from retained
distribution state. The article UUIDs can match old receipts, but the archive
does not have the event UUIDs, versions, approvals, or send outcomes needed to
recover that history. Use a separately isolated draft rehearsal or restore the
full backup and reconcile it. Do not manually pair an editorial-only restore
with an old external queue, recreate historical events, or assume that an
empty local queue means nothing was sent.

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
   state (including outbox and Buffer tables when present), and replaces only the unmodified résumé seed row. Migrations remain
   responsible for ACLs/RLS; the restore does not import or disable them.
4. Compare public URLs, frozen hashes/timestamps, withdraw state, article
   directions and existing pair reviews, generated editions and exact displaced
   copies, the legacy paired or canonical résumé release, both settings sections
   and their source markers, and historic request results. Verify anonymous
   visitors and signed-in non-owners cannot see private copies, withdrawn rows
   or drafts, and that the job queue, outbox and Buffer settings/channels/destinations (when present) are empty.

For a legacy six-table archive, restore it onto a disposable instance at the
**archive's original schema version**, then apply the newer migrations in
order. In particular, restore a pre-0013 archive before applying 0013 so
the generalized links are backfilled from legacy PT links without rehashing.
The six-table format cannot recover résumé drafts/releases, pair reviews or
other omitted state; the restore must not imply that this content was saved.
A six-table restore leaves any untouched migration-seeded résumé row in place.
