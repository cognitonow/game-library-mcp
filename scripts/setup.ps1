<#
.SYNOPSIS
    One-step Windows setup script for game-library-mcp.
    Installs Node dependencies, compiles TypeScript, optionally downloads SteamCMD
    and Legendary, creates .env, and prints ready-to-paste MCP client JSON configs.
#>
[CmdletBinding()]
param(
    [switch]$SkipDownloads
)

$ErrorActionPreference = "Stop"
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
Set-Location $RepoRoot

Write-Host "=== game-library-mcp Windows Setup ===" -ForegroundColor Cyan
Write-Host "Repo path: $RepoRoot"

# 1. Check Node.js
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    Write-Error "Node.js 20+ is required. Install it from https://nodejs.org/ or run: winget install OpenJS.NodeJS.LTS"
}
$nodeVersion = (node -v).Trim()
Write-Host "[OK] Found Node.js $nodeVersion" -ForegroundColor Green

# 2. Install dependencies & build
Write-Host "`nInstalling npm dependencies and building TypeScript..." -ForegroundColor Cyan
npm install
npm run build

# 3. Create .env from .env.example if missing
$envFile = Join-Path $RepoRoot ".env"
if (-not (Test-Path $envFile)) {
    Copy-Item (Join-Path $RepoRoot ".env.example") $envFile
    Write-Host "[OK] Created .env from .env.example" -ForegroundColor Green
} else {
    Write-Host "[OK] .env already exists (leaving untouched)" -ForegroundColor Yellow
}

# 4. Optional: Download SteamCMD to C:\steamcmd\
$steamCmdExe = "C:\steamcmd\steamcmd.exe"
if (-not $SkipDownloads -and -not (Test-Path $steamCmdExe)) {
    $ans = Read-Host "`nSteamCMD not found at $steamCmdExe. Download Valve's official SteamCMD now? (Y/n)"
    if ($ans -eq "" -or $ans -match "^[Yy]") {
        New-Item -ItemType Directory -Force -Path "C:\steamcmd" | Out-Null
        $zipPath = Join-Path $env:TEMP "steamcmd.zip"
        Write-Host "Downloading SteamCMD..." -ForegroundColor Cyan
        Invoke-WebRequest -Uri "https://steamcdn-a.akamaihd.net/client/installer/steamcmd.zip" -OutFile $zipPath
        Expand-Archive -Path $zipPath -DestinationPath "C:\steamcmd" -Force
        Remove-Item $zipPath -Force
        Write-Host "[OK] SteamCMD extracted to C:\steamcmd\steamcmd.exe" -ForegroundColor Green
    }
} elseif (Test-Path $steamCmdExe) {
    Write-Host "[OK] SteamCMD found at $steamCmdExe" -ForegroundColor Green
}

# 5. Optional: Download Legendary CLI for Epic Games to C:\legendary\
$legendaryExe = "C:\legendary\legendary.exe"
$legendaryOnPath = Get-Command legendary -ErrorAction SilentlyContinue
if (-not $SkipDownloads -and -not (Test-Path $legendaryExe) -and -not $legendaryOnPath) {
    $ans = Read-Host "`nLegendary (Epic Games CLI) not found. Download latest legendary.exe to C:\legendary\ now? (Y/n)"
    if ($ans -eq "" -or $ans -match "^[Yy]") {
        New-Item -ItemType Directory -Force -Path "C:\legendary" | Out-Null
        Write-Host "Fetching latest Legendary release from GitHub..." -ForegroundColor Cyan
        $release = Invoke-RestMethod -Uri "https://api.github.com/repos/derrod/legendary/releases/latest" -Headers @{ "User-Agent" = "game-library-mcp-setup" }
        $asset = $release.assets | Where-Object { $_.name -eq "legendary.exe" } | Select-Object -First 1
        if ($asset) {
            Invoke-WebRequest -Uri $asset.browser_download_url -OutFile $legendaryExe
            Write-Host "[OK] Downloaded $legendaryExe ($($release.tag_name))" -ForegroundColor Green
        } else {
            Write-Warning "Could not locate legendary.exe asset automatically. You can install via 'pip install legendary-gl' or download from https://github.com/derrod/legendary/releases"
        }
    }
} else {
    Write-Host "[OK] Legendary detected" -ForegroundColor Green
}

# 6. Print ready-to-paste MCP client configuration
$distIndex = (Join-Path $RepoRoot "dist\index.js").Replace('\', '\\')

Write-Host "`n=== Next Steps ===" -ForegroundColor Cyan
Write-Host "1. Edit $envFile and fill in STEAM_USERNAME (plus optional STEAM_API_KEY and STEAM_ID)."
Write-Host "2. Run .\scripts\auth-steam.ps1 once to cache your SteamCMD login (Steam Guard)."
Write-Host "3. Run .\scripts\auth-epic.ps1 once to authenticate Legendary with Epic Games."
Write-Host "4. Paste this into your AI app's MCP config (Antigravity mcp_config.json / Claude Desktop / Cursor):"
Write-Host ""
Write-Host @"
{
  "mcpServers": {
    "game-library": {
      "command": "node",
      "args": ["$distIndex"]
    }
  }
}
"@ -ForegroundColor Yellow
