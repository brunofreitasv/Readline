param(
  [Parameter(Mandatory)][string]$Archive,
  [Parameter(Mandatory)][guid]$OwnerId,
  [switch]$ConfirmDisposableTarget
)
$ErrorActionPreference = 'Stop'
if (-not $ConfirmDisposableTarget) { throw 'Restore only to a disposable staging database; specify -ConfirmDisposableTarget' }
if (-not ($env:PGHOST -and $env:PGDATABASE -and $env:PGUSER)) {
  throw 'Set PGHOST, PGDATABASE and PGUSER for the staging database'
}
$archivePath = (Resolve-Path -LiteralPath $Archive).Path
$current = @(Get-Content -LiteralPath (Join-Path $PSScriptRoot 'editorial-archive-tables.txt'))
$publishedEditions = $current + @(Get-Content -LiteralPath (Join-Path $PSScriptRoot 'published-edition-archive-tables.txt'))
$legacy = @('articles', 'article_revisions', 'article_heads', 'publication_approvals', 'publications', 'site_settings')
$entries = @(pg_restore --list $archivePath)
if ($LASTEXITCODE -ne 0) { throw 'Cannot read archive' }
$records = @($entries | Where-Object { $_ -match '\S' -and $_ -notmatch '^\s*;' })
$tables = @(foreach ($record in $records) {
  if ($record -notmatch '^\s*\d+;\s+\d+\s+\d+\s+TABLE DATA public ([a-z_]+)\s+\S.*$') { throw 'Unexpected archive entry' }
  $Matches[1]
})
$format = if (($tables.Count -eq $publishedEditions.Count) -and (($tables | Sort-Object) -join ',') -ceq (($publishedEditions | Sort-Object) -join ',')) {
  'published-editions'
} elseif (($tables.Count -eq $current.Count) -and (($tables | Sort-Object) -join ',') -ceq (($current | Sort-Object) -join ',')) {
  'bilingual'
} elseif (($tables.Count -eq $legacy.Count) -and (($tables | Sort-Object) -join ',') -ceq (($legacy | Sort-Object) -join ',')) {
  'legacy'
} else { throw 'Unexpected archive table set (including duplicate, missing, or extra entries)' }
$guardPath = Join-Path $PSScriptRoot 'restore-guard.sql'
$cleanupPath = Join-Path $PSScriptRoot 'restore-cleanup.sql'
$canonicalPath = Join-Path $PSScriptRoot 'restore-canonical.sql'
$restoreFile = New-TemporaryFile
try {
  pg_restore --data-only --no-owner --no-acl --file=$($restoreFile.FullName) $archivePath
  if ($LASTEXITCODE -ne 0) { throw 'Cannot extract archive data' }
  # The table inventory is unchanged in 0023. The COPY column list, not the
  # archive title or timestamp, identifies whether the canonical CV is present.
  $resumeCopy = @(Select-String -LiteralPath $restoreFile.FullName -Pattern '^COPY public\.resume_draft \(([^)]*)\) FROM stdin;$')
  if (($format -ne 'legacy' -and $resumeCopy.Count -ne 1) -or ($format -eq 'legacy' -and $resumeCopy.Count -ne 0)) {
    throw 'Unexpected resume_draft COPY entry'
  }
  $hasCanonicalResume = if ($resumeCopy.Count -eq 1 -and ($resumeCopy[0].Matches[0].Groups[1].Value -split ',\s*') -contains 'canonical_content') { 'true' } else { 'false' }
  $psqlArgs = @('-X', '--quiet', '--single-transaction', '--set=ON_ERROR_STOP=1',
    "--command=select set_config('readline.restore_owner','$OwnerId',true), set_config('readline.restore_format','$format',true), set_config('readline.restore_canonical_resume','$hasCanonicalResume',true)",
    "--file=$guardPath", "--file=$($restoreFile.FullName)")
  if ($format -ne 'legacy') { $psqlArgs += "--file=$cleanupPath" }
  $psqlArgs += "--file=$canonicalPath"
  psql @psqlArgs
  if ($LASTEXITCODE -ne 0) { throw 'Restore failed and was rolled back' }
} finally {
  Remove-Item -LiteralPath $restoreFile.FullName
}
