# game-library-mcp

A local **Windows MCP (Model Context Protocol) server** that lets your AI assistant inspect your **Steam** and **Epic Games Store** libraries, check Windows drive space, and run **silent (unattended) installs, updates, verifications, uninstalls, and game launches** via **SteamCMD** and **Legendary**.

## Features

- **Unified Installed Games Scanner**
  - Reads Steam's `libraryfolders.vdf` and every `appmanifest_*.acf` across all Steam drives (plus SteamCMD install directories).
  - Reads official Epic Games Launcher `.item` manifests **and** Legendary's installed database.
  - Reports disk usage (GB), install paths, versions, and update-required flags.
- **Full Owned Library & Metadata**
  - **Steam**: Fetches all owned games (installed + uninstalled), total playtime, and last played via the official Steam Web API (`GetOwnedGames`), plus public Steam Store metadata (`appdetails`).
  - **Epic Games**: Fetches your complete Epic library, developer info, and build versions via **Legendary** (`legendary list --json`).
- **Silent Background Installs & Updates (No Timeouts)**
  - Runs `SteamCMD` (Steam) and `Legendary` (Epic) silently in the background and tracks live download percentages, output logs, and auth prompts via `get_job_status` and `cancel_job`.
- **Windows Storage Awareness**
  - Checks free/used/total space on every Windows drive (`C:\`, `D:\`, etc.) and maps which game libraries live on each drive before installing.
- **Built-in Safety Guardrails**
  - Passwords are **never** stored in `.env` — both SteamCMD and Legendary use their own one-time cached login tokens.
  - `uninstall_game` requires explicit `confirm: true` (otherwise it returns a preview of the game and disk space to be freed without deleting anything), and can be globally disabled via `ALLOW_UNINSTALL=false`.
  - Supports `DRY_RUN=true` to test commands safely without modifying files.

---

## Available MCP Tools

| Tool | Description |
|---|---|
| `get_system_status` | Verifies Steam, SteamCMD, Epic Launcher, Legendary, Steam Web API, drive space, and running jobs |
| `check_storage` | Lists free/used/total space on Windows drives (or a specific folder) and linked game libraries |
| `list_installed_games` | Lists locally installed Steam & Epic games sorted by name, size, or last played |
| `list_owned_library` | Searches all owned games (installed and/or uninstalled) with playtime and filter options |
| `get_game_details` | Gets local status + Steam Store details or Legendary download info for a game |
| `install_game` | Starts a silent background install via SteamCMD or Legendary |
| `update_game` | Silently updates or verifies/repairs an installed game in the background |
| `uninstall_game` | Silently uninstalls a game (requires `confirm: true` guardrail) |
| `launch_game` | Launches an installed Steam or Epic game |
| `get_job_status` | Polls live download/verify percentage, status, and log tail for background jobs |
| `cancel_job` | Cancels a running background download/install job |

---

## Quick Start on Windows

### 1. Clone and run the setup script

Open **PowerShell** on your Windows PC:

```powershell
git clone https://github.com/cognitonow/game-library-mcp.git
cd game-library-mcp
powershell -ExecutionPolicy Bypass -File .\scripts\setup.ps1
```

The setup script (compatible with Windows PowerShell 5.1 and PowerShell 7+) will:
1. Verify Node.js 20+ (offering `winget install OpenJS.NodeJS.LTS` if missing), run `npm install`, `npm run build`, and `npm test`.
2. Optionally download **SteamCMD** to `C:\steamcmd\steamcmd.exe` and **Legendary** to `C:\legendary\legendary.exe` if missing.
3. Auto-detect your Windows drives (free/used/total space), Steam installation & library folders, and Epic Launcher manifests.
4. Create `.env` from `.env.example` (preserving existing non-empty values) and prompt for `STEAM_USERNAME`, default install directories, and optional `STEAM_API_KEY` / `STEAM_ID` (never asking for or storing your password).
5. Safely merge the `game-library` entry into `%USERPROFILE%\.gemini\antigravity\mcp_config.json` without overwriting existing servers, and print the JSON block for other MCP clients.

*(Optional flags: `-SkipDownloads`, `-SkipTests`, `-SkipEnvPrompts`, `-SkipMcpConfig`, `-AntigravityConfigPath <path>`.)*

### 2. Configure `.env`

Edit `.env` in the repo root:

- `STEAM_USERNAME` — Your Steam login name (required for silent SteamCMD installs).
- `STEAM_API_KEY` & `STEAM_ID` *(optional, recommended)* — Lets the AI see **uninstalled** Steam games and playtime.
  - Get a free API key at [steamcommunity.com/dev/apikey](https://steamcommunity.com/dev/apikey).
  - Find your 64-bit SteamID at [steamid.io](https://steamid.io/) (make sure your Steam profile's *Game details* privacy is set to Public for the API to read it).
- `STEAM_DEFAULT_INSTALL_DIR` / `EPIC_DEFAULT_INSTALL_DIR` *(optional)* — Default target folders for new installs (for example, `D:\Games\SteamCMD` and `D:\Games\Epic`).

### 3. One-time Authentication (for silent installs)

Run these once interactively in PowerShell so SteamCMD and Legendary cache your login tokens:

```powershell
# Cache SteamCMD + Steam Guard session (no password stored in .env)
powershell -ExecutionPolicy Bypass -File .\scripts\auth-steam.ps1

# Authenticate Legendary with your Epic Games account
powershell -ExecutionPolicy Bypass -File .\scripts\auth-epic.ps1
```

> **Tip for Steam desktop integration:** If you set `STEAM_DEFAULT_INSTALL_DIR` to a folder like `D:\Games\SteamCMD` (or leave it at `C:\steamcmd`), you can add that folder inside the Steam desktop app under **Steam -> Settings -> Storage -> Add Drive** so Steam automatically sees games installed silently by SteamCMD.
>
> **Tip for existing Epic Launcher games:** To let Legendary update games you previously installed through the official Epic Games Launcher, run `C:\legendary\legendary.exe import <AppName> "<InstallPath>"` once per game.

### 4. Connect to Your AI Client

Add this entry to your MCP client config (e.g., Antigravity `mcp_config.json`, Claude Desktop `%APPDATA%\Claude\claude_desktop_config.json`, or Cursor `~/.cursor/mcp.json`):

```json
{
  "mcpServers": {
    "game-library": {
      "command": "node",
      "args": ["C:\\path\\to\\game-library-mcp\\dist\\index.js"]
    }
  }
}
```

Restart your AI client, and you're ready to go!

---

## Example Prompts to Ask Your AI

- *"Check my system status and tell me how much free space is on each drive."*
- *"What are the 10 largest games installed across Steam and Epic right now?"*
- *"Search my owned Steam and Epic libraries for games I own that aren't installed yet."*
- *"Install Hades on my D: drive silently and let me know how the download is going."*
- *"Check the progress of my current game install."*
- *"Which installed games need an update? Go ahead and update them."*
- *"Uninstall <game> to free up disk space."* *(The AI will preview the size freed and ask you to confirm first.)*

---

## Development & Testing

```bash
npm run build
npm test
```

You can also run in dry-run mode to test every tool safely without executing installs/uninstalls:

```powershell
$env:DRY_RUN="true"
node dist/index.js
```

## License

MIT
