param([Parameter(Mandatory)][string]$Archive)
$ErrorActionPreference = 'Stop'
if (Test-Path -LiteralPath $Archive) { throw 'Archive already exists' }
if (-not ($env:PGHOST -and $env:PGDATABASE -and $env:PGUSER)) {
  throw 'Set PGHOST, PGDATABASE and PGUSER before backing up'
}
pg_dump --format=custom --data-only --no-owner --no-acl --file=$Archive `
  --table=public.articles --table=public.article_revisions --table=public.article_heads `
  --table=public.publication_approvals --table=public.publications --table=public.site_settings
if ($LASTEXITCODE -ne 0) { throw 'Backup failed' }
