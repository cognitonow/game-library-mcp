<#
.SYNOPSIS
    One-step Windows setup script for game-library-mcp (PowerShell 5.1 & 7+ compatible).
    Verifies/installs Node.js 20+, builds and tests the project, optionally downloads
    SteamCMD and Legendary, auto-detects Windows drives and Steam/Epic paths,
    configures .env without overwriting existing values, and safely merges the
    MCP server entry into Antigravity's mcp_config.json.
#>
[CmdletBinding()]
param(
    [switch]$SkipDownloads,
    [switch]$SkipTests,
    [switch]$SkipEnvPrompts,
    [switch]$SkipMcpConfig,
    [string]$AntigravityConfigPath = (Join-Path $env:USERPROFILE ".gemini\antigravity\mcp_config.json")
)

$ErrorActionPreference = "Stop"
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
Set-Location $RepoRoot

# Ensure TLS 1.2 is enabled on Windows PowerShell 5.1 for downloads
try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor 3072
} catch {
    # Ignore on platforms where SecurityProtocol is managed automatically
}

function Refresh-ProcessPath {
    $machinePath = [Environment]::GetEnvironmentVariable("Path", "Machine")
    $userPath = [Environment]::GetEnvironmentVariable("Path", "User")
    $parts = @()
    if ($machinePath) { $parts += $machinePath }
    if ($userPath) { $parts += $userPath }
    if ($parts.Count -gt 0) {
        $env:Path = ($parts -join ";")
    }
}

function Read-DotEnvMap {
    param([string]$Path)
    $map = @{}
    if (-not (Test-Path $Path)) { return $map }
    foreach ($rawLine in [System.IO.File]::ReadAllLines($Path)) {
        $line = $rawLine.Trim()
        if (-not $line -or $line.StartsWith("#")) { continue }
        $eq = $line.IndexOf("=")
        if ($eq -le 0) { continue }
        $key = $line.Substring(0, $eq).Trim()
        $val = $line.Substring($eq + 1).Trim()
        if (($val.StartsWith('"') -and $val.EndsWith('"')) -or ($val.StartsWith("'") -and $val.EndsWith("'"))) {
            if ($val.Length -ge 2) {
                $val = $val.Substring(1, $val.Length - 2)
            }
        }
        $map[$key] = $val
    }
    return $map
}

function Set-DotEnvValue {
    param(
        [string]$Path,
        [string]$Key,
        [string]$Value
    )
    $lines = [System.Collections.Generic.List[string]]::new()
    if (Test-Path $Path) {
        foreach ($l in [System.IO.File]::ReadAllLines($Path)) {
            $lines.Add($l)
        }
    }

    $pattern = "^\s*$([Regex]::Escape($Key))\s*="
    $updated = $false
    for ($i = 0; $i -lt $lines.Count; $i++) {
        if ($lines[$i] -match $pattern) {
            $lines[$i] = "$Key=$Value"
            $updated = $true
            break
        }
    }
    if (-not $updated) {
        $lines.Add("$Key=$Value")
    }

    $utf8NoBom = New-Object System.Text.UTF8Encoding($false)
    $content = ($lines -join [Environment]::NewLine) + [Environment]::NewLine
    [System.IO.File]::WriteAllText($Path, $content, $utf8NoBom)
}

function Read-TrimmedInput {
    param([string]$Prompt)
    $val = Read-Host $Prompt
    if ($null -eq $val) { return "" }
    return $val.Trim()
}

function Detect-SteamPath {
    $candidates = [System.Collections.Generic.List[string]]::new()

    foreach ($regInfo in @(
        @{ Path = "HKCU:\Software\Valve\Steam"; Name = "SteamPath" },
        @{ Path = "HKLM:\SOFTWARE\WOW6432Node\Valve\Steam"; Name = "InstallPath" },
        @{ Path = "HKLM:\SOFTWARE\Valve\Steam"; Name = "InstallPath" }
    )) {
        try {
            $item = Get-ItemProperty -Path $regInfo.Path -Name $regInfo.Name -ErrorAction Stop
            $raw = $item.($regInfo.Name)
            if ($raw) {
                $normalized = ($raw.ToString() -replace "/", "\").TrimEnd("\")
                if ($normalized -and -not $candidates.Contains($normalized)) {
                    $candidates.Add($normalized)
                }
            }
        } catch {
            # Registry key not present
        }
    }

    $fallbacks = @()
    if (${env:ProgramFiles(x86)}) {
        $fallbacks += (Join-Path ${env:ProgramFiles(x86)} "Steam")
    }
    $fallbacks += @("C:\Steam", "D:\Steam", "E:\Steam")

    foreach ($fallback in $fallbacks) {
        if ($fallback -and -not $candidates.Contains($fallback)) {
            $candidates.Add($fallback)
        }
    }

    foreach ($candidate in $candidates) {
        if (Test-Path $candidate) {
            return $candidate
        }
    }
    return $null
}

function Get-SteamLibraryFolders {
    param([string]$SteamPath)
    $folders = [System.Collections.Generic.List[string]]::new()
    if (-not $SteamPath) { return $folders }

    $vdfPath = Join-Path $SteamPath "steamapps\libraryfolders.vdf"
    if (Test-Path $vdfPath) {
        $text = [System.IO.File]::ReadAllText($vdfPath)
        $regexMatches = [Regex]::Matches($text, '"path"\s+"([^"]+)"')
        foreach ($m in $regexMatches) {
            $p = ($m.Groups[1].Value -replace "\\\\", "\").TrimEnd("\")
            if ($p -and -not $folders.Contains($p)) {
                $folders.Add($p)
            }
        }
    } elseif (Test-Path (Join-Path $SteamPath "steamapps")) {
        $folders.Add($SteamPath)
    }
    return $folders
}

function Get-FixedDrivesInfo {
    $result = @()
    try {
        $drives = [System.IO.DriveInfo]::GetDrives() | Where-Object { $_.IsReady -and $_.DriveType -eq "Fixed" -and $_.TotalSize -gt 0 }
        foreach ($d in $drives) {
            $totalGB = [Math]::Round($d.TotalSize / 1GB, 1)
            $freeGB = [Math]::Round($d.AvailableFreeSpace / 1GB, 1)
            $usedGB = [Math]::Round(($d.TotalSize - $d.AvailableFreeSpace) / 1GB, 1)
            $result += [PSCustomObject]@{
                Drive   = $d.Name.TrimEnd("\")
                Label   = $d.VolumeLabel
                FreeGB  = $freeGB
                UsedGB  = $usedGB
                TotalGB = $totalGB
            }
        }
    } catch {
        # Fallback if DriveInfo is unavailable
    }
    return $result
}

Write-Host "=== game-library-mcp Windows Setup ===" -ForegroundColor Cyan
Write-Host "Repo path: $RepoRoot"

# 1. Verify Node.js 20+ (offer winget install if missing)
$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) {
    $wingetCmd = Get-Command winget -ErrorAction SilentlyContinue
    if ($wingetCmd) {
        $ans = Read-TrimmedInput "Node.js 20+ not found. Install OpenJS.NodeJS.LTS via winget now? (Y/n)"
        if ($ans -eq "" -or $ans -match "^[Yy]") {
            Write-Host "Installing Node.js LTS via winget..." -ForegroundColor Cyan
            & winget install --id OpenJS.NodeJS.LTS -e --accept-source-agreements --accept-package-agreements
            if ($LASTEXITCODE -ne 0) {
                throw "winget failed to install Node.js LTS (exit code $LASTEXITCODE)."
            }
            Refresh-ProcessPath
            $nodeCmd = Get-Command node -ErrorAction SilentlyContinue
        }
    }
    if (-not $nodeCmd) {
        throw "Node.js 20+ is required. Install it from https://nodejs.org/ or run: winget install OpenJS.NodeJS.LTS, then re-open PowerShell and re-run this script."
    }
}

$nodeVersion = (node -v).Trim()
$nodeMajor = 0
if ($nodeVersion -match "^v(\d+)") {
    $nodeMajor = [int]$Matches[1]
}
if ($nodeMajor -lt 20) {
    throw "Node.js 20+ is required (found $nodeVersion). Upgrade via 'winget install OpenJS.NodeJS.LTS' or https://nodejs.org/."
}
Write-Host "[OK] Found Node.js $nodeVersion" -ForegroundColor Green

# 2. Install dependencies, build, and run tests
Write-Host "`nInstalling npm dependencies..." -ForegroundColor Cyan
& npm install
if ($LASTEXITCODE -ne 0) { throw "npm install failed with exit code $LASTEXITCODE." }

Write-Host "Building TypeScript..." -ForegroundColor Cyan
& npm run build
if ($LASTEXITCODE -ne 0) { throw "npm run build failed with exit code $LASTEXITCODE." }

if (-not $SkipTests) {
    Write-Host "Running test suite (npm test)..." -ForegroundColor Cyan
    & npm test
    if ($LASTEXITCODE -ne 0) { throw "npm test failed with exit code $LASTEXITCODE." }
    Write-Host "[OK] Build and tests passed" -ForegroundColor Green
} else {
    Write-Host "[OK] Build succeeded (tests skipped)" -ForegroundColor Yellow
}

# 3. Install SteamCMD & Legendary (if missing)
$steamCmdExe = "C:\steamcmd\steamcmd.exe"
$steamCmdCandidates = @($steamCmdExe, "C:\Tools\steamcmd\steamcmd.exe")
if ($env:LOCALAPPDATA) {
    $steamCmdCandidates += (Join-Path $env:LOCALAPPDATA "steamcmd\steamcmd.exe")
}
$existingSteamCmd = $null
foreach ($candidate in $steamCmdCandidates) {
    if ($candidate -and (Test-Path $candidate)) {
        $existingSteamCmd = $candidate
        break
    }
}
if (-not $existingSteamCmd) {
    $steamCmdOnPath = Get-Command steamcmd -ErrorAction SilentlyContinue
    if ($steamCmdOnPath) { $existingSteamCmd = $steamCmdOnPath.Source }
}

if ($existingSteamCmd) {
    Write-Host "[OK] SteamCMD found at $existingSteamCmd" -ForegroundColor Green
} elseif (-not $SkipDownloads) {
    $ans = Read-TrimmedInput "`nSteamCMD not found at $steamCmdExe. Download Valve's official SteamCMD now? (Y/n)"
    if ($ans -eq "" -or $ans -match "^[Yy]") {
        New-Item -ItemType Directory -Force -Path "C:\steamcmd" | Out-Null
        $zipPath = Join-Path $env:TEMP "steamcmd.zip"
        Write-Host "Downloading SteamCMD..." -ForegroundColor Cyan
        $prevProgress = $ProgressPreference
        try {
            $ProgressPreference = "SilentlyContinue"
            Invoke-WebRequest -Uri "https://steamcdn-a.akamaihd.net/client/installer/steamcmd.zip" -OutFile $zipPath -UseBasicParsing
        } finally {
            $ProgressPreference = $prevProgress
        }
        Expand-Archive -Path $zipPath -DestinationPath "C:\steamcmd" -Force
        Remove-Item $zipPath -Force
        $existingSteamCmd = $steamCmdExe
        Write-Host "[OK] SteamCMD extracted to $steamCmdExe" -ForegroundColor Green
    }
}

$legendaryExe = "C:\legendary\legendary.exe"
$legendaryCandidates = @($legendaryExe, "C:\Tools\legendary\legendary.exe")
if ($env:LOCALAPPDATA) {
    $legendaryCandidates += (Join-Path $env:LOCALAPPDATA "legendary\legendary.exe")
}
$existingLegendary = $null
foreach ($candidate in $legendaryCandidates) {
    if ($candidate -and (Test-Path $candidate)) {
        $existingLegendary = $candidate
        break
    }
}
if (-not $existingLegendary) {
    $legendaryOnPath = Get-Command legendary -ErrorAction SilentlyContinue
    if ($legendaryOnPath) { $existingLegendary = $legendaryOnPath.Source }
}

if ($existingLegendary) {
    Write-Host "[OK] Legendary found at $existingLegendary" -ForegroundColor Green
} elseif (-not $SkipDownloads) {
    $ans = Read-TrimmedInput "`nLegendary (Epic Games CLI) not found. Download latest legendary.exe to C:\legendary\ now? (Y/n)"
    if ($ans -eq "" -or $ans -match "^[Yy]") {
        New-Item -ItemType Directory -Force -Path "C:\legendary" | Out-Null
        Write-Host "Fetching latest Legendary release from GitHub..." -ForegroundColor Cyan
        $release = Invoke-RestMethod -Uri "https://api.github.com/repos/derrod/legendary/releases/latest" -Headers @{ "User-Agent" = "game-library-mcp-setup" }
        $asset = $release.assets | Where-Object { $_.name -eq "legendary.exe" } | Select-Object -First 1
        if ($asset) {
            $prevProgress = $ProgressPreference
            try {
                $ProgressPreference = "SilentlyContinue"
                Invoke-WebRequest -Uri $asset.browser_download_url -OutFile $legendaryExe -UseBasicParsing
            } finally {
                $ProgressPreference = $prevProgress
            }
            $existingLegendary = $legendaryExe
            Write-Host "[OK] Downloaded $legendaryExe ($($release.tag_name))" -ForegroundColor Green
        } else {
            Write-Warning "Could not locate legendary.exe asset automatically. Install via 'pip install legendary-gl' or download from https://github.com/derrod/legendary/releases"
        }
    }
}

# 4. Auto-detect Windows drives, Steam, and Epic paths
Write-Host "`n=== Auto-Detected Local Environment ===" -ForegroundColor Cyan

$drives = @(Get-FixedDrivesInfo)
if ($drives.Count -gt 0) {
    Write-Host "Windows Drives:" -ForegroundColor White
    $drives | Format-Table Drive, Label, FreeGB, UsedGB, TotalGB -AutoSize | Out-String | ForEach-Object { Write-Host $_.TrimEnd() }
} else {
    Write-Host "Windows Drives: (unable to enumerate fixed drives)" -ForegroundColor Yellow
}

$detectedSteamPath = Detect-SteamPath
if ($detectedSteamPath) {
    Write-Host "[OK] Steam installation: $detectedSteamPath" -ForegroundColor Green
    $steamLibs = @(Get-SteamLibraryFolders -SteamPath $detectedSteamPath)
    if ($steamLibs.Count -gt 0) {
        Write-Host "     Steam library folders:" -ForegroundColor Gray
        foreach ($lib in $steamLibs) {
            Write-Host "       - $lib" -ForegroundColor Gray
        }
    }
} else {
    Write-Host "[WARN] Steam installation not detected automatically" -ForegroundColor Yellow
}

$programDataDir = if ($env:ProgramData) { $env:ProgramData } else { "C:\ProgramData" }
$detectedEpicManifests = Join-Path $programDataDir "Epic\EpicGamesLauncher\Data\Manifests"
if (Test-Path $detectedEpicManifests) {
    $epicCount = @(Get-ChildItem -Path $detectedEpicManifests -Filter "*.item" -ErrorAction SilentlyContinue).Count
    Write-Host "[OK] Epic Launcher manifests: $detectedEpicManifests ($epicCount manifest(s))" -ForegroundColor Green
} else {
    Write-Host "[INFO] Epic Launcher manifests folder not found at $detectedEpicManifests" -ForegroundColor Yellow
}

# 5. Create and configure .env (preserving existing values)
$envFile = Join-Path $RepoRoot ".env"
$envCreated = $false
if (-not (Test-Path $envFile)) {
    Copy-Item (Join-Path $RepoRoot ".env.example") $envFile
    $envCreated = $true
    Write-Host "`n[OK] Created .env from .env.example" -ForegroundColor Green
} else {
    Write-Host "`n[OK] .env already exists (preserving existing non-empty values)" -ForegroundColor Yellow
}

$envMap = Read-DotEnvMap -Path $envFile

# Fill detected paths only when unset or pointing to a non-existent default
if ($detectedSteamPath -and (-not $envMap["STEAM_PATH"] -or -not (Test-Path $envMap["STEAM_PATH"]))) {
    Set-DotEnvValue -Path $envFile -Key "STEAM_PATH" -Value $detectedSteamPath
    $envMap["STEAM_PATH"] = $detectedSteamPath
}
if ($existingSteamCmd -and (-not $envMap["STEAMCMD_PATH"] -or -not (Test-Path $envMap["STEAMCMD_PATH"]))) {
    Set-DotEnvValue -Path $envFile -Key "STEAMCMD_PATH" -Value $existingSteamCmd
    $envMap["STEAMCMD_PATH"] = $existingSteamCmd
}
if ((Test-Path $detectedEpicManifests) -and (-not $envMap["EPIC_MANIFESTS_DIR"] -or -not (Test-Path $envMap["EPIC_MANIFESTS_DIR"]))) {
    Set-DotEnvValue -Path $envFile -Key "EPIC_MANIFESTS_DIR" -Value $detectedEpicManifests
    $envMap["EPIC_MANIFESTS_DIR"] = $detectedEpicManifests
}
if ($existingLegendary -and (-not $envMap["LEGENDARY_PATH"] -or (-not (Test-Path $envMap["LEGENDARY_PATH"]) -and -not (Get-Command $envMap["LEGENDARY_PATH"] -ErrorAction SilentlyContinue)))) {
    Set-DotEnvValue -Path $envFile -Key "LEGENDARY_PATH" -Value $existingLegendary
    $envMap["LEGENDARY_PATH"] = $existingLegendary
}

if (-not $SkipEnvPrompts) {
    Write-Host "`n=== Configure .env ===" -ForegroundColor Cyan
    Write-Host "Press Enter to keep the shown value or leave optional fields blank." -ForegroundColor Gray
    Write-Host "Note: Your Steam password is NEVER asked for or stored in .env." -ForegroundColor Gray

    # Pick a helpful default drive suggestion (largest free non-C drive if present, else largest free drive)
    $preferredDrive = $null
    if ($drives.Count -gt 0) {
        $nonC = @($drives | Where-Object { $_.Drive -ne "C:" } | Sort-Object -Property FreeGB -Descending)
        if ($nonC.Count -gt 0) {
            $preferredDrive = $nonC[0].Drive
        } else {
            $preferredDrive = ($drives | Sort-Object -Property FreeGB -Descending | Select-Object -First 1).Drive
        }
    }

    # STEAM_USERNAME
    $curSteamUser = $envMap["STEAM_USERNAME"]
    $promptUser = if ($curSteamUser) { "STEAM_USERNAME (current: $curSteamUser)" } else { "STEAM_USERNAME (Steam login name only, no password)" }
    $inputSteamUser = Read-TrimmedInput $promptUser
    if ($inputSteamUser) {
        Set-DotEnvValue -Path $envFile -Key "STEAM_USERNAME" -Value $inputSteamUser
    }

    # STEAM_DEFAULT_INSTALL_DIR
    $curSteamDir = $envMap["STEAM_DEFAULT_INSTALL_DIR"]
    $suggestedSteamDir = if ($curSteamDir) { $curSteamDir } elseif ($preferredDrive) { "$preferredDrive\Games\SteamCMD" } else { "" }
    $promptSteamDir = if ($curSteamDir) {
        "STEAM_DEFAULT_INSTALL_DIR (current: $curSteamDir)"
    } elseif ($suggestedSteamDir) {
        "STEAM_DEFAULT_INSTALL_DIR (e.g. $suggestedSteamDir; Enter to leave blank)"
    } else {
        "STEAM_DEFAULT_INSTALL_DIR (optional; Enter to leave blank)"
    }
    $inputSteamDir = Read-TrimmedInput $promptSteamDir
    if ($inputSteamDir) {
        Set-DotEnvValue -Path $envFile -Key "STEAM_DEFAULT_INSTALL_DIR" -Value $inputSteamDir
    }

    # EPIC_DEFAULT_INSTALL_DIR
    $curEpicDir = $envMap["EPIC_DEFAULT_INSTALL_DIR"]
    $suggestedEpicDir = if ($envCreated -and $preferredDrive -and $preferredDrive -ne "C:") { "$preferredDrive\Games\Epic" } else { $curEpicDir }
    $promptEpicDir = if ($suggestedEpicDir -and $suggestedEpicDir -ne $curEpicDir) {
        "EPIC_DEFAULT_INSTALL_DIR (current: $curEpicDir; suggested: $suggestedEpicDir)"
    } elseif ($curEpicDir) {
        "EPIC_DEFAULT_INSTALL_DIR (current: $curEpicDir)"
    } else {
        "EPIC_DEFAULT_INSTALL_DIR (e.g. D:\Games\Epic)"
    }
    $inputEpicDir = Read-TrimmedInput $promptEpicDir
    if ($inputEpicDir) {
        Set-DotEnvValue -Path $envFile -Key "EPIC_DEFAULT_INSTALL_DIR" -Value $inputEpicDir
    }

    # Optional STEAM_API_KEY (do not echo existing key in full)
    $curApiKey = $envMap["STEAM_API_KEY"]
    $promptApiKey = if ($curApiKey) {
        "STEAM_API_KEY (already set; Enter to keep)"
    } else {
        "STEAM_API_KEY (optional - https://steamcommunity.com/dev/apikey; Enter to skip)"
    }
    $inputApiKey = Read-TrimmedInput $promptApiKey
    if ($inputApiKey) {
        Set-DotEnvValue -Path $envFile -Key "STEAM_API_KEY" -Value $inputApiKey
    }

    # Optional STEAM_ID
    $curSteamId = $envMap["STEAM_ID"]
    $promptSteamId = if ($curSteamId) {
        "STEAM_ID (current: $curSteamId; Enter to keep)"
    } else {
        "STEAM_ID (optional 64-bit SteamID - https://steamid.io/; Enter to skip)"
    }
    $inputSteamId = Read-TrimmedInput $promptSteamId
    if ($inputSteamId) {
        Set-DotEnvValue -Path $envFile -Key "STEAM_ID" -Value $inputSteamId
    }

    Write-Host "[OK] Updated $envFile" -ForegroundColor Green
}

# 6. Safely merge MCP server entry into Antigravity's mcp_config.json
$distIndexRaw = Join-Path $RepoRoot "dist\index.js"
$distIndexJson = $distIndexRaw.Replace('\', '\\')
$mergeHelper = Join-Path $PSScriptRoot "merge-mcp-config.mjs"

if (-not $SkipMcpConfig) {
    Write-Host "`n=== Register MCP Server in Antigravity ===" -ForegroundColor Cyan
    $ans = Read-TrimmedInput "Add/update 'game-library' in $AntigravityConfigPath without overwriting other servers? (Y/n)"
    if ($ans -eq "" -or $ans -match "^[Yy]") {
        & node $mergeHelper $AntigravityConfigPath $distIndexRaw
        if ($LASTEXITCODE -ne 0) {
            throw "Failed to update $AntigravityConfigPath (exit code $LASTEXITCODE). Check that the existing file contains valid JSON."
        }
        Write-Host "[OK] Merged 'game-library' into $AntigravityConfigPath" -ForegroundColor Green
    }
}

# 7. Print summary and one-time auth commands
Write-Host "`n=== Next Steps: One-Time Auth & Verification ===" -ForegroundColor Cyan
Write-Host "1. Cache your SteamCMD + Steam Guard session (no password stored in .env):"
Write-Host "   powershell -ExecutionPolicy Bypass -File .\scripts\auth-steam.ps1" -ForegroundColor Yellow
Write-Host "2. Authenticate Legendary with your Epic Games account:"
Write-Host "   powershell -ExecutionPolicy Bypass -File .\scripts\auth-epic.ps1" -ForegroundColor Yellow
Write-Host "3. Reload/restart MCP servers in Antigravity, then ask your AI to run"
Write-Host "   'get_system_status' and 'list_installed_games' to verify your drives and libraries."
Write-Host "`nMCP config entry (for Antigravity / Claude Desktop / Cursor):" -ForegroundColor Cyan
Write-Host @"
{
  "mcpServers": {
    "game-library": {
      "command": "node",
      "args": ["$distIndexJson"]
    }
  }
}
"@ -ForegroundColor Gray
