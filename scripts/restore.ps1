param([Parameter(Mandatory)][string]$Archive)
$ErrorActionPreference = 'Stop'
if (-not ($env:PGHOST -and $env:PGDATABASE -and $env:PGUSER)) {
  throw 'Set PGHOST, PGDATABASE and PGUSER for the staging database'
}
$archivePath = (Resolve-Path -LiteralPath $Archive).Path
$validTables = 'articles|article_revisions|article_heads|publication_approvals|publications|site_settings'
$entries = @(pg_restore --list $archivePath)
if ($LASTEXITCODE -ne 0) { throw 'Cannot read archive' }
$records = @($entries | Where-Object { $_ -and $_ -notmatch '^\s*;' })
if ($records.Count -ne 6 -or @($records | Where-Object { $_ -notmatch " TABLE DATA public ($validTables) " }).Count) {
  throw 'Unexpected archive contents'
}
$guardPath = Join-Path $PSScriptRoot 'restore-guard.sql'
$restoreFile = New-TemporaryFile
try {
  pg_restore --data-only --no-owner --no-acl --file=$($restoreFile.FullName) $archivePath
  if ($LASTEXITCODE -ne 0) { throw 'Cannot extract archive data' }
  psql -X --quiet --single-transaction --set=ON_ERROR_STOP=1 --file=$guardPath --file=$($restoreFile.FullName)
  if ($LASTEXITCODE -ne 0) { throw 'Restore failed and was rolled back' }
} finally {
  Remove-Item -LiteralPath $restoreFile.FullName
}
