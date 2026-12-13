# Editorial backup and restore

The backup includes articles, revisions, PT/EN translation links, approved blog snapshots, and the public profile. It includes private drafts: store it in private, encrypted storage. The backup excludes credentials, jobs, review results, distribution records, résumé drafts, and résumé releases.

Use PostgreSQL client tools compatible with the server. Set `PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER`, and the PostgreSQL password file for the source database. In PowerShell, create the archive with `./scripts/backup.ps1 -Archive editorial.dump`.

Apply the migrations to an empty staging database and provision the same owner UUID in `owners`. Point the PostgreSQL environment variables at staging and run `./scripts/restore.ps1 -Archive editorial.dump`. The script validates archive entries and restores within a transaction that requires an empty editorial database. Use only archives created by your own backup script.

In staging, compare revision history, hashes, and the links between PT and EN versions. Confirm that withdrawn articles stay withdrawn. The backup preserves public snapshots, so keep staging private during verification. Restoring does not enqueue new jobs.
