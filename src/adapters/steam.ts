import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { bytesToGB } from "../config.js";
import { getVdfKey, isVdfObject, parseVdf } from "../parsers/vdf.js";
import type { AppConfig, InstalledGame, JobRecord, OwnedGame } from "../types.js";
import type { JobManager } from "../jobs.js";

/**
 * Decodes Steam appmanifest StateFlags bitmask into a human-readable summary.
 * Common flags: 4 = Fully Installed, 2 = Update Required, 1024 = Update Started,
 * 512 = Uninstalling, 1026 = Updating, 6 = Installed + Update Required.
 */
export function decodeSteamStateFlags(flags: number): {
  summary: string;
  updateRequired: boolean;
} {
  const labels: string[] = [];
  if (flags & 4) labels.push("Installed");
  if (flags & 2) labels.push("Update Required");
  if (flags & 1024) labels.push("Downloading/Updating");
  if (flags & 512) labels.push("Uninstalling");
  if (flags & 256) labels.push("Update Paused");
  if (flags & 16) labels.push("Encrypted");
  if (flags & 128) labels.push("Files Corrupt");

  return {
    summary: labels.length > 0 ? labels.join(", ") : `State ${flags}`,
    updateRequired: Boolean(flags & 2),
  };
}

function unixSecondsToIso(val: string | undefined): string | undefined {
  if (!val) return undefined;
  const num = Number.parseInt(val, 10);
  if (!Number.isFinite(num) || num <= 0) return undefined;
  return new Date(num * 1000).toISOString();
}

export class SteamAdapter {
  constructor(
    private readonly config: AppConfig,
    private readonly jobs: JobManager
  ) {}

  /**
   * Discovers all Steam library root directories from libraryfolders.vdf,
   * plus the primary Steam path and optional SteamCMD install roots.
   */
  getLibraryFolders(): string[] {
    const folders = new Set<string>();
    const addIfValid = (dir: string): void => {
      if (!dir) return;
      const normalized = path.normalize(dir);
      if (fs.existsSync(normalized)) {
        folders.add(normalized);
      }
    };

    if (this.config.steamPath) {
      addIfValid(this.config.steamPath);
      const vdfPath = path.join(this.config.steamPath, "steamapps", "libraryfolders.vdf");
      if (fs.existsSync(vdfPath)) {
        try {
          const parsed = parseVdf(fs.readFileSync(vdfPath, "utf8"));
          const root = getVdfKey(parsed, "libraryfolders");
          if (isVdfObject(root)) {
            for (const [key, entry] of Object.entries(root)) {
              if (!/^\d+$/.test(key)) continue;
              if (typeof entry === "string") {
                addIfValid(entry);
              } else if (isVdfObject(entry)) {
                const p = getVdfKey(entry, "path");
                if (typeof p === "string") {
                  addIfValid(p);
                }
              }
            }
          }
        } catch {
          // Ignore malformed VDF and keep default folder
        }
      }
    }

    // Include SteamCMD's own directory if it exists on disk
    if (this.config.steamCmdPath && path.isAbsolute(this.config.steamCmdPath)) {
      const steamCmdDir = path.dirname(this.config.steamCmdPath);
      if (fs.existsSync(path.join(steamCmdDir, "steamapps"))) {
        addIfValid(steamCmdDir);
      }
    }

    // Include custom default SteamCMD install root if configured
    if (this.config.steamDefaultInstallDir && fs.existsSync(this.config.steamDefaultInstallDir)) {
      addIfValid(this.config.steamDefaultInstallDir);
    }

    return Array.from(folders);
  }

  /**
   * Scans steamapps/appmanifest_*.acf across all discovered library folders.
   */
  listInstalledGames(): InstalledGame[] {
    const gamesById = new Map<string, InstalledGame>();
    const libraryRoots = this.getLibraryFolders();

    // Also inspect immediate subdirectories of steamDefaultInstallDir in case
    // SteamCMD placed individual games with force_install_dir <root>/<game>/steamapps/
    const steamAppsDirs = new Set<string>();
    for (const root of libraryRoots) {
      const directSteamApps = path.join(root, "steamapps");
      if (fs.existsSync(directSteamApps)) {
        steamAppsDirs.add(directSteamApps);
      }
    }

    if (this.config.steamDefaultInstallDir && fs.existsSync(this.config.steamDefaultInstallDir)) {
      try {
        for (const entry of fs.readdirSync(this.config.steamDefaultInstallDir, {
          withFileTypes: true,
        })) {
          if (!entry.isDirectory()) continue;
          const nested = path.join(this.config.steamDefaultInstallDir, entry.name, "steamapps");
          if (fs.existsSync(nested)) {
            steamAppsDirs.add(nested);
          }
        }
      } catch {
        // Ignore unreadable dir
      }
    }

    const steamCmdDir = path.isAbsolute(this.config.steamCmdPath)
      ? path.dirname(this.config.steamCmdPath).toLowerCase()
      : "";

    for (const steamAppsDir of steamAppsDirs) {
      let entries: string[];
      try {
        entries = fs.readdirSync(steamAppsDir);
      } catch {
        continue;
      }

      for (const filename of entries) {
        if (!/^appmanifest_\d+\.acf$/i.test(filename)) continue;
        const manifestPath = path.join(steamAppsDir, filename);

        try {
          const parsed = parseVdf(fs.readFileSync(manifestPath, "utf8"));
          const appState = getVdfKey(parsed, "AppState");
          if (!isVdfObject(appState)) continue;

          const appId = String(getVdfKey(appState, "appid") ?? "");
          const name = String(getVdfKey(appState, "name") ?? `Steam App ${appId}`);
          const installDirName = String(getVdfKey(appState, "installdir") ?? "");
          const sizeBytes = Number.parseInt(String(getVdfKey(appState, "SizeOnDisk") ?? "0"), 10) || 0;
          const stateFlags = Number.parseInt(String(getVdfKey(appState, "StateFlags") ?? "0"), 10) || 0;
          const buildId = getVdfKey(appState, "buildid");
          const lastUpdated = unixSecondsToIso(String(getVdfKey(appState, "LastUpdated") ?? ""));
          const lastPlayed = unixSecondsToIso(String(getVdfKey(appState, "LastPlayed") ?? ""));

          if (!appId) continue;

          // Determine actual game directory:
          // Standard Steam installs live in <steamAppsDir>/common/<installdir>.
          // SteamCMD force_install_dir installs live in the parent of steamapps/.
          const commonPath = installDirName ? path.join(steamAppsDir, "common", installDirName) : "";
          const parentPath = path.dirname(steamAppsDir);
          const resolvedInstallPath =
            commonPath && fs.existsSync(commonPath) ? commonPath : commonPath || parentPath;

          const decoded = decodeSteamStateFlags(stateFlags);
          const isFromSteamCmd =
            (steamCmdDir !== "" && steamAppsDir.toLowerCase().startsWith(steamCmdDir)) ||
            (this.config.steamDefaultInstallDir !== "" &&
              steamAppsDir.toLowerCase().startsWith(this.config.steamDefaultInstallDir.toLowerCase()));

          gamesById.set(appId, {
            platform: "steam",
            id: appId,
            name,
            installPath: resolvedInstallPath,
            sizeOnDiskBytes: sizeBytes,
            sizeOnDiskGB: bytesToGB(sizeBytes),
            version: typeof buildId === "string" ? `build ${buildId}` : undefined,
            lastUpdated,
            lastPlayed,
            updateRequired: decoded.updateRequired,
            stateSummary: decoded.summary,
            source: isFromSteamCmd ? "steamcmd_manifest" : "steam_manifest",
          });
        } catch {
          // Skip unreadable or partially written manifest
        }
      }
    }

    return Array.from(gamesById.values());
  }

  /**
   * Fetches full owned Steam library via Steam Web API (if configured),
   * merged with local installation manifests.
   */
  async listOwnedGames(): Promise<{ games: OwnedGame[]; apiConfigured: boolean; warning?: string }> {
    const installed = this.listInstalledGames();
    const installedById = new Map(installed.map((g) => [g.id, g]));

    if (!this.config.steamApiKey || !this.config.steamId) {
      return {
        apiConfigured: false,
        warning:
          "STEAM_API_KEY and STEAM_ID are not set, so only locally installed Steam games are listed. Configure both in .env to see uninstalled owned games and playtime.",
        games: installed.map((g) => ({
          platform: "steam",
          id: g.id,
          name: g.name,
          installed: true,
          installPath: g.installPath,
          sizeOnDiskBytes: g.sizeOnDiskBytes,
          sizeOnDiskGB: g.sizeOnDiskGB,
          lastPlayed: g.lastPlayed,
          version: g.version,
          updateRequired: g.updateRequired,
        })),
      };
    }

    const url = new URL("https://api.steampowered.com/IPlayerService/GetOwnedGames/v1/");
    url.searchParams.set("key", this.config.steamApiKey);
    url.searchParams.set("steamid", this.config.steamId);
    url.searchParams.set("include_appinfo", "1");
    url.searchParams.set("include_played_free_games", "1");
    url.searchParams.set("format", "json");

    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(`Steam Web API error (${response.status}): ${response.statusText}`);
    }

    const data = (await response.json()) as {
      response?: {
        games?: Array<{
          appid: number;
          name?: string;
          playtime_forever?: number;
          rtime_last_played?: number;
        }>;
      };
    };

    const apiGames = data.response?.games ?? [];
    const merged = new Map<string, OwnedGame>();

    for (const g of apiGames) {
      const id = String(g.appid);
      const local = installedById.get(id);
      const playtimeMinutes = g.playtime_forever ?? 0;
      const lastPlayed =
        g.rtime_last_played && g.rtime_last_played > 0
          ? new Date(g.rtime_last_played * 1000).toISOString()
          : local?.lastPlayed;

      merged.set(id, {
        platform: "steam",
        id,
        name: g.name || local?.name || `Steam App ${id}`,
        installed: Boolean(local),
        installPath: local?.installPath,
        sizeOnDiskBytes: local?.sizeOnDiskBytes,
        sizeOnDiskGB: local?.sizeOnDiskGB,
        playtimeMinutes,
        playtimeHours: Math.round((playtimeMinutes / 60) * 10) / 10,
        lastPlayed,
        version: local?.version,
        updateRequired: local?.updateRequired,
      });
    }

    // Ensure any locally installed games not returned by API (e.g., family shared or F2P) still appear
    for (const local of installed) {
      if (!merged.has(local.id)) {
        merged.set(local.id, {
          platform: "steam",
          id: local.id,
          name: local.name,
          installed: true,
          installPath: local.installPath,
          sizeOnDiskBytes: local.sizeOnDiskBytes,
          sizeOnDiskGB: local.sizeOnDiskGB,
          lastPlayed: local.lastPlayed,
          version: local.version,
          updateRequired: local.updateRequired,
        });
      }
    }

    return {
      apiConfigured: true,
      games: Array.from(merged.values()),
    };
  }

  /**
   * Fetches public store metadata (genres, description, release date, PC requirements)
   * without requiring a Steam Web API key.
   */
  async getStoreDetails(appId: string): Promise<Record<string, unknown> | null> {
    if (!/^\d+$/.test(appId)) {
      throw new Error(`Invalid Steam AppID '${appId}'. Expected a numeric ID.`);
    }

    const url = `https://store.steampowered.com/api/appdetails?appids=${encodeURIComponent(appId)}`;
    const response = await fetch(url);
    if (!response.ok) return null;

    const payload = (await response.json()) as Record<
      string,
      { success?: boolean; data?: Record<string, unknown> }
    >;
    const entry = payload[appId];
    if (!entry?.success || !entry.data) return null;

    const d = entry.data;
    const genres = Array.isArray(d.genres)
      ? d.genres
          .map((item) => (typeof item === "object" && item && "description" in item ? String(item.description) : ""))
          .filter(Boolean)
      : [];

    return {
      name: d.name,
      type: d.type,
      shortDescription: d.short_description,
      developers: d.developers,
      publishers: d.publishers,
      genres,
      releaseDate: d.release_date,
      metacritic: d.metacritic,
      platforms: d.platforms,
      pcRequirements: d.pc_requirements,
    };
  }

  /**
   * Builds SteamCMD args for silent install/update.
   */
  buildSteamCmdArgs(options: {
    action: "install" | "update" | "uninstall" | "verify";
    appId: string;
    installDir?: string;
    validate?: boolean;
  }): string[] {
    if (!/^\d+$/.test(options.appId)) {
      throw new Error(`Invalid Steam AppID '${options.appId}'. Expected a numeric ID.`);
    }

    const username = this.config.steamUsername || "anonymous";
    const args: string[] = [];

    const targetDir = options.installDir || this.config.steamDefaultInstallDir;
    if (targetDir && options.action !== "uninstall") {
      args.push("+force_install_dir", targetDir);
    }

    args.push("+login", username);

    if (options.action === "uninstall") {
      args.push("+app_uninstall", "-complete", options.appId);
    } else if (options.action === "verify") {
      args.push("+app_update", options.appId, "validate");
    } else {
      args.push("+app_update", options.appId);
      if (options.validate !== false) {
        args.push("validate");
      }
    }

    args.push("+quit");
    return args;
  }

  async installOrUpdate(options: {
    action: "install" | "update" | "verify";
    appId: string;
    gameName?: string;
    installDir?: string;
    validate?: boolean;
    waitSeconds?: number;
  }): Promise<JobRecord> {
    if (!this.config.steamUsername && !this.config.dryRun) {
      throw new Error(
        "STEAM_USERNAME is not configured. Set STEAM_USERNAME in .env and run scripts/auth-steam.ps1 once to cache your SteamCMD login for silent installs."
      );
    }

    const args = this.buildSteamCmdArgs({
      action: options.action,
      appId: options.appId,
      installDir: options.installDir,
      validate: options.validate,
    });

    return this.jobs.startJob({
      platform: "steam",
      action: options.action,
      gameId: options.appId,
      gameName: options.gameName,
      command: this.config.steamCmdPath,
      args,
      dryRun: this.config.dryRun,
      waitSeconds: options.waitSeconds,
    });
  }

  async uninstall(options: {
    appId: string;
    gameName?: string;
    waitSeconds?: number;
  }): Promise<JobRecord> {
    const args = this.buildSteamCmdArgs({
      action: "uninstall",
      appId: options.appId,
    });

    return this.jobs.startJob({
      platform: "steam",
      action: "uninstall",
      gameId: options.appId,
      gameName: options.gameName,
      command: this.config.steamCmdPath,
      args,
      dryRun: this.config.dryRun,
      waitSeconds: options.waitSeconds,
    });
  }

  launchGame(appId: string): { launched: boolean; command: string; dryRun: boolean } {
    if (!/^\d+$/.test(appId)) {
      throw new Error(`Invalid Steam AppID '${appId}'. Expected a numeric ID.`);
    }

    const uri = `steam://rungameid/${appId}`;
    if (this.config.dryRun) {
      return { launched: false, command: uri, dryRun: true };
    }

    if (process.platform === "win32") {
      const child = spawn("cmd.exe", ["/c", "start", "", uri], {
        detached: true,
        stdio: "ignore",
        windowsHide: true,
      });
      child.unref();
    } else {
      const opener = process.platform === "darwin" ? "open" : "xdg-open";
      const child = spawn(opener, [uri], { detached: true, stdio: "ignore" });
      child.unref();
    }

    return { launched: true, command: uri, dryRun: false };
  }

  getStatus(): Record<string, unknown> {
    const steamExists = Boolean(this.config.steamPath && fs.existsSync(this.config.steamPath));
    const steamCmdExists = Boolean(
      this.config.steamCmdPath &&
        (path.isAbsolute(this.config.steamCmdPath) ? fs.existsSync(this.config.steamCmdPath) : true)
    );
    return {
      steamPath: this.config.steamPath,
      steamClientDetected: steamExists,
      steamCmdPath: this.config.steamCmdPath,
      steamCmdDetected: steamCmdExists,
      steamUsernameConfigured: Boolean(this.config.steamUsername),
      steamWebApiConfigured: Boolean(this.config.steamApiKey && this.config.steamId),
      libraryFolders: this.getLibraryFolders(),
      installedCount: this.listInstalledGames().length,
    };
  }
}
