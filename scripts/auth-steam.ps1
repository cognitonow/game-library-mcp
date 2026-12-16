<#
.SYNOPSIS
    Interactive one-time SteamCMD login helper for Windows.
    Caches your Steam Guard session inside SteamCMD so the MCP server can run
    silent installs and updates without storing your password.
#>
[CmdletBinding()]
param(
    [string]$SteamUsername,
    [string]$SteamCmdPath = "C:\steamcmd\steamcmd.exe"
)

$ErrorActionPreference = "Stop"
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$EnvFile = Join-Path $RepoRoot ".env"

if (Test-Path $EnvFile) {
    foreach ($line in Get-Content $EnvFile) {
        if ($line -match "^\s*STEAM_USERNAME\s*=\s*(.+?)\s*$" -and -not $SteamUsername) {
            $SteamUsername = $Matches[1].Trim('"', "'")
        }
        if ($line -match "^\s*STEAMCMD_PATH\s*=\s*(.+?)\s*$") {
            $configured = $Matches[1].Trim('"', "'")
            if ($configured) { $SteamCmdPath = $configured }
        }
    }
}

if (-not $SteamUsername) {
    $SteamUsername = Read-Host "Enter your Steam login username"
}

if (-not (Test-Path $SteamCmdPath)) {
    Write-Error "SteamCMD not found at '$SteamCmdPath'. Run .\scripts\setup.ps1 first or set STEAMCMD_PATH in .env."
}

Write-Host "Launching SteamCMD to authenticate '$SteamUsername'..." -ForegroundColor Cyan
Write-Host "Enter your password and approve Steam Guard when prompted. SteamCMD will cache your login token and exit." -ForegroundColor Yellow

& $SteamCmdPath +login $SteamUsername +quit

Write-Host "`nDone! If login succeeded, silent SteamCMD installs from game-library-mcp are ready." -ForegroundColor Green
