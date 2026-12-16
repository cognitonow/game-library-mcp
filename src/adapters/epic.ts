import fs from "node:fs";
import path from "node:path";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { bytesToGB } from "../config.js";
import type { AppConfig, InstalledGame, JobRecord, OwnedGame } from "../types.js";
import type { JobManager } from "../jobs.js";

const execFileAsync = promisify(execFile);

interface EpicLauncherManifest {
  AppName?: string;
  DisplayName?: string;
  InstallLocation?: string;
  InstallSize?: number;
  AppVersionString?: string;
  bIsIncompleteInstall?: boolean;
  MainGameAppName?: string;
}

interface LegendaryInstalledItem {
  app_name: string;
  title?: string;
  install_path: string;
  install_size?: number;
  version?: string;
  needs_verification?: boolean;
  is_dlc?: boolean;
}

interface LegendaryOwnedItem {
  app_name: string;
  app_title?: string;
  metadata?: {
    developer?: string;
    description?: string;
    mainGameItem?: unknown;
  };
  asset_infos?: {
    Windows?: {
      build_version?: string;
    };
  };
}

export class EpicAdapter {
  constructor(
    private readonly config: AppConfig,
    private readonly jobs: JobManager
  ) {}

  /**
   * Executes a quick read-only Legendary CLI command and parses its JSON output.
   */
  private async runLegendaryJson<T>(args: string[]): Promise<T> {
    const { stdout } = await execFileAsync(this.config.legendaryPath, args, {
      windowsHide: true,
      timeout: 30_000,
      maxBuffer: 25 * 1024 * 1024,
    });
    return JSON.parse(stdout) as T;
  }

  /**
   * Reads official Epic Games Launcher .item JSON manifests from ProgramData.
   */
  listLauncherManifestGames(): InstalledGame[] {
    const dir = this.config.epicManifestsDir;
    if (!dir || !fs.existsSync(dir)) return [];

    let files: string[];
    try {
      files = fs.readdirSync(dir);
    } catch {
      return [];
    }

    const games: InstalledGame[] = [];
    for (const file of files) {
      if (!file.toLowerCase().endsWith(".item")) continue;
      const fullPath = path.join(dir, file);
      try {
        const parsed = JSON.parse(fs.readFileSync(fullPath, "utf8")) as EpicLauncherManifest;
        if (!parsed.AppName) continue;
        // Skip DLC-only manifests when they reference a different main game
        if (parsed.MainGameAppName && parsed.MainGameAppName !== parsed.AppName) continue;

        const sizeBytes = Number(parsed.InstallSize ?? 0) || 0;
        games.push({
          platform: "epic",
          id: parsed.AppName,
          name: parsed.DisplayName || parsed.AppName,
          installPath: parsed.InstallLocation || "",
          sizeOnDiskBytes: sizeBytes,
          sizeOnDiskGB: bytesToGB(sizeBytes),
          version: parsed.AppVersionString,
          stateSummary: parsed.bIsIncompleteInstall ? "Incomplete Install" : "Installed",
          source: "epic_manifest",
        });
      } catch {
        // Ignore malformed .item file
      }
    }

    return games;
  }

  /**
   * Lists games installed via Epic Games Launcher and/or Legendary, merged by AppName.
   */
  async listInstalledGames(): Promise<InstalledGame[]> {
    const merged = new Map<string, InstalledGame>();

    for (const game of this.listLauncherManifestGames()) {
      merged.set(game.id, game);
    }

    try {
      const legendaryInstalled = await this.runLegendaryJson<LegendaryInstalledItem[]>([
        "list-installed",
        "--json",
      ]);

      for (const item of legendaryInstalled) {
        if (item.is_dlc) continue;
        const sizeBytes = Number(item.install_size ?? 0) || 0;
        merged.set(item.app_name, {
          platform: "epic",
          id: item.app_name,
          name: item.title || item.app_name,
          installPath: item.install_path,
          sizeOnDiskBytes: sizeBytes,
          sizeOnDiskGB: bytesToGB(sizeBytes),
          version: item.version,
          stateSummary: item.needs_verification ? "Needs Verification" : "Installed",
          source: "legendary",
        });
      }
    } catch {
      // Legendary might not be installed or authenticated yet; fallback to Epic manifests
    }

    return Array.from(merged.values());
  }

  /**
   * Lists full owned Epic library via Legendary, merged with installed info.
   */
  async listOwnedGames(): Promise<{ games: OwnedGame[]; legendaryReady: boolean; warning?: string }> {
    const installed = await this.listInstalledGames();
    const installedById = new Map(installed.map((g) => [g.id, g]));

    try {
      const owned = await this.runLegendaryJson<LegendaryOwnedItem[]>(["list", "--json"]);
      const merged = new Map<string, OwnedGame>();

      for (const item of owned) {
        const local = installedById.get(item.app_name);
        const remoteVersion = item.asset_infos?.Windows?.build_version;
        const updateRequired =
          Boolean(local?.version && remoteVersion && local.version !== remoteVersion);

        merged.set(item.app_name, {
          platform: "epic",
          id: item.app_name,
          name: item.app_title || local?.name || item.app_name,
          installed: Boolean(local),
          installPath: local?.installPath,
          sizeOnDiskBytes: local?.sizeOnDiskBytes,
          sizeOnDiskGB: local?.sizeOnDiskGB,
          developer: item.metadata?.developer,
          version: local?.version ?? remoteVersion,
          updateRequired,
          isDlc: Boolean(item.metadata?.mainGameItem),
        });
      }

      for (const local of installed) {
        if (!merged.has(local.id)) {
          merged.set(local.id, {
            platform: "epic",
            id: local.id,
            name: local.name,
            installed: true,
            installPath: local.installPath,
            sizeOnDiskBytes: local.sizeOnDiskBytes,
            sizeOnDiskGB: local.sizeOnDiskGB,
            version: local.version,
          });
        }
      }

      return {
        legendaryReady: true,
        games: Array.from(merged.values()),
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        legendaryReady: false,
        warning: `Could not query full Epic library via Legendary (${msg}). Run scripts/auth-epic.ps1 once on Windows to authenticate Legendary. Showing locally installed Epic manifests only.`,
        games: installed.map((g) => ({
          platform: "epic",
          id: g.id,
          name: g.name,
          installed: true,
          installPath: g.installPath,
          sizeOnDiskBytes: g.sizeOnDiskBytes,
          sizeOnDiskGB: g.sizeOnDiskGB,
          version: g.version,
        })),
      };
    }
  }

  async getGameInfo(appName: string): Promise<Record<string, unknown> | null> {
    try {
      return await this.runLegendaryJson<Record<string, unknown>>(["info", appName, "--json"]);
    } catch {
      return null;
    }
  }

  buildLegendaryArgs(options: {
    action: "install" | "update" | "uninstall" | "verify";
    appName: string;
    installDir?: string;
  }): string[] {
    const cleanId = options.appName.trim();
    if (!cleanId || /\s/.test(cleanId)) {
      throw new Error(`Invalid Epic AppName '${options.appName}'.`);
    }

    if (options.action === "install") {
      const args = ["install", cleanId, "--yes"];
      const baseDir = options.installDir || this.config.epicDefaultInstallDir;
      if (baseDir) {
        args.push("--base-path", baseDir);
      }
      return args;
    }

    if (options.action === "update") {
      return ["update", cleanId, "--yes"];
    }

    if (options.action === "verify") {
      return ["verify", cleanId];
    }

    return ["uninstall", cleanId, "--yes"];
  }

  async installOrUpdate(options: {
    action: "install" | "update" | "verify";
    appName: string;
    gameName?: string;
    installDir?: string;
    waitSeconds?: number;
  }): Promise<JobRecord> {
    const args = this.buildLegendaryArgs({
      action: options.action,
      appName: options.appName,
      installDir: options.installDir,
    });

    return this.jobs.startJob({
      platform: "epic",
      action: options.action,
      gameId: options.appName,
      gameName: options.gameName,
      command: this.config.legendaryPath,
      args,
      dryRun: this.config.dryRun,
      waitSeconds: options.waitSeconds,
    });
  }

  async uninstall(options: {
    appName: string;
    gameName?: string;
    waitSeconds?: number;
  }): Promise<JobRecord> {
    const args = this.buildLegendaryArgs({
      action: "uninstall",
      appName: options.appName,
    });

    return this.jobs.startJob({
      platform: "epic",
      action: "uninstall",
      gameId: options.appName,
      gameName: options.gameName,
      command: this.config.legendaryPath,
      args,
      dryRun: this.config.dryRun,
      waitSeconds: options.waitSeconds,
    });
  }

  launchGame(appName: string): { launched: boolean; command: string; dryRun: boolean } {
    const cleanId = appName.trim();
    if (!cleanId || /\s/.test(cleanId)) {
      throw new Error(`Invalid Epic AppName '${appName}'.`);
    }

    if (this.config.dryRun) {
      return {
        launched: false,
        command: `${this.config.legendaryPath} launch ${cleanId}`,
        dryRun: true,
      };
    }

    const child = spawn(this.config.legendaryPath, ["launch", cleanId], {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    });
    child.unref();

    return {
      launched: true,
      command: `${this.config.legendaryPath} launch ${cleanId}`,
      dryRun: false,
    };
  }

  async getStatus(): Promise<Record<string, unknown>> {
    const manifestsExist = Boolean(
      this.config.epicManifestsDir && fs.existsSync(this.config.epicManifestsDir)
    );
    let legendaryStatus: Record<string, unknown> | null = null;
    let legendaryAvailable = false;

    try {
      legendaryStatus = await this.runLegendaryJson<Record<string, unknown>>(["status", "--json"]);
      legendaryAvailable = true;
    } catch {
      legendaryAvailable = false;
    }

    const installed = await this.listInstalledGames();

    return {
      epicManifestsDir: this.config.epicManifestsDir,
      epicLauncherManifestsDetected: manifestsExist,
      legendaryPath: this.config.legendaryPath,
      legendaryAvailable,
      legendaryAccount:
        legendaryStatus && typeof legendaryStatus.account === "string"
          ? legendaryStatus.account
          : null,
      legendaryGamesAvailable:
        legendaryStatus && typeof legendaryStatus.games_available === "number"
          ? legendaryStatus.games_available
          : null,
      installedCount: installed.length,
    };
  }
}
