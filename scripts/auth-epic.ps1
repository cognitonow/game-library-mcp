<#
.SYNOPSIS
    Interactive one-time Epic Games authentication helper via Legendary CLI.
    Caches your Epic Games session so the MCP server can list your full Epic
    library and run silent installs/updates.
#>
[CmdletBinding()]
param(
    [string]$LegendaryPath = "C:\legendary\legendary.exe"
)

$ErrorActionPreference = "Stop"
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$EnvFile = Join-Path $RepoRoot ".env"

if (Test-Path $EnvFile) {
    foreach ($line in Get-Content $EnvFile) {
        if ($line -match "^\s*LEGENDARY_PATH\s*=\s*(.+?)\s*$") {
            $configured = $Matches[1].Trim('"', "'")
            if ($configured) { $LegendaryPath = $configured }
        }
    }
}

$resolved = if (Test-Path $LegendaryPath) {
    $LegendaryPath
} elseif (Get-Command $LegendaryPath -ErrorAction SilentlyContinue) {
    (Get-Command $LegendaryPath).Source
} else {
    $null
}

if (-not $resolved) {
    Write-Error "Legendary not found at '$LegendaryPath'. Run .\scripts\setup.ps1 first or install via 'pip install legendary-gl'."
}

Write-Host "Launching Epic Games login via Legendary..." -ForegroundColor Cyan
Write-Host "Sign in through your browser and paste the authorizationCode when prompted." -ForegroundColor Yellow

& $resolved auth

Write-Host "`nChecking Legendary auth status:" -ForegroundColor Cyan
& $resolved status
