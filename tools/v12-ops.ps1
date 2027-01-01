# State Conquest v12 ops: email-only count + history reset dry run (read-only).
#
# Usage:
#   powershell -File tools\v12-ops.ps1 -ServiceAccount C:\path\serviceAccount.json
#
# This NEVER applies the reset. It prints:
#   1) how many accounts are email-only (password, no Google) and how they keep progress;
#   2) the history-reset dry run: a full backup, the exact deletions, and the apply command.
# After reviewing, apply with:
#   node tools\history-reset.js --apply --backup backups\<file> --confirm RESET_HISTORY --i-understand-that-history-will-be-empty
param(
  [Parameter(Mandatory = $true)]
  [string]$ServiceAccount
)

$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
if (-not (Test-Path $ServiceAccount)) { throw "Service account file not found: $ServiceAccount" }

$env:FIREBASE_SERVICE_ACCOUNT = (Get-Content -Raw -LiteralPath $ServiceAccount)

Write-Output "=========== EMAIL-ONLY ACCOUNT COUNT ==========="
node (Join-Path $root 'tools\email-only-count.js')
if ($LASTEXITCODE -ne 0) { throw "email-only-count.js failed with exit $LASTEXITCODE" }

Write-Output ""
Write-Output "=========== HISTORY RESET DRY RUN (nothing is cleared) ==========="
node (Join-Path $root 'tools\history-reset.js')
if ($LASTEXITCODE -ne 0) { throw "history-reset.js dry run failed with exit $LASTEXITCODE" }

$latest = Get-ChildItem (Join-Path $root 'backups') -Filter 'history-backup-*.json' -ErrorAction SilentlyContinue |
  Sort-Object LastWriteTime -Descending | Select-Object -First 1
if ($latest) {
  Write-Output ""
  Write-Output "Latest backup: $($latest.FullName)"
  Write-Output "Review the backup and the deletion list above, then apply with:"
  Write-Output ("  node tools\history-reset.js --apply --backup `"{0}`" --confirm RESET_HISTORY --i-understand-that-history-will-be-empty" -f $latest.FullName)
} else {
  Write-Output "No backup file found in backups\ — the dry run should have written one."
}
Write-Output ""
Write-Output "No reset was applied. A second dry run/apply is blocked by the one-time marker after a real apply."