param([Parameter(Mandatory)][string]$Archive)
$ErrorActionPreference = 'Stop'
if (Test-Path -LiteralPath $Archive) { throw 'Archive already exists' }
if (-not ($env:PGHOST -and $env:PGDATABASE -and $env:PGUSER)) {
  throw 'Set PGHOST, PGDATABASE and PGUSER before backing up'
}
$tables = @(Get-Content -LiteralPath (Join-Path $PSScriptRoot 'editorial-archive-tables.txt'))
$tables += @(Get-Content -LiteralPath (Join-Path $PSScriptRoot 'published-edition-archive-tables.txt'))
$tableArgs = @($tables | ForEach-Object { "--table=public.$_" })
pg_dump --format=custom --data-only --no-owner --no-acl --strict-names --file=$Archive @tableArgs
if ($LASTEXITCODE -ne 0) { throw 'Backup failed; do not use the output archive' }
