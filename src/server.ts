import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { bytesToGB, loadConfig } from "./config.js";
import { JobManager } from "./jobs.js";
import { SteamAdapter } from "./adapters/steam.js";
import { EpicAdapter } from "./adapters/epic.js";
import { checkStorage } from "./adapters/storage.js";
import type { AppConfig, InstalledGame, OwnedGame, Platform } from "./types.js";

function jsonResult(data: unknown, isError = false) {
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(data, null, 2),
      },
    ],
    ...(isError ? { isError: true } : {}),
  };
}

export interface ServerBundle {
  server: McpServer;
  config: AppConfig;
  jobs: JobManager;
  steam: SteamAdapter;
  epic: EpicAdapter;
}

export function createGameLibraryServer(customConfig?: AppConfig): ServerBundle {
  const config = customConfig ?? loadConfig();
  const jobs = new JobManager();
  const steam = new SteamAdapter(config, jobs);
  const epic = new EpicAdapter(config, jobs);

  const server = new McpServer({
    name: "game-library-mcp",
    version: "1.0.0",
  });

  const getAllLibraryPaths = async (): Promise<string[]> => {
    const libs = new Set<string>(steam.getLibraryFolders());
    if (config.epicDefaultInstallDir) libs.add(config.epicDefaultInstallDir);
    try {
      const epicInstalled = await epic.listInstalledGames();
      for (const g of epicInstalled) {
        if (g.installPath) libs.add(g.installPath);
      }
    } catch {
      // ignore
    }
    return Array.from(libs);
  };

  // 1. get_system_status
  server.registerTool(
    "get_system_status",
    {
      title: "Get System & Store Status",
      description:
        "Checks Steam, SteamCMD, Epic Games Launcher, Legendary CLI, Steam Web API configuration, drive storage summary, and active background jobs.",
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => {
      const [epicStatus, libraryPaths] = await Promise.all([
        epic.getStatus(),
        getAllLibraryPaths(),
      ]);
      const storage = checkStorage({ libraryPaths });
      const activeJobs = jobs.listJobs().filter((j) => j.status === "running");

      return jsonResult({
        os: process.platform,
        dryRun: config.dryRun,
        allowUninstall: config.allowUninstall,
        steam: steam.getStatus(),
        epic: epicStatus,
        storage,
        activeJobCount: activeJobs.length,
        activeJobs: activeJobs.map((j) => ({
          id: j.id,
          platform: j.platform,
          action: j.action,
          gameId: j.gameId,
          gameName: j.gameName,
          progressPercent: j.progressPercent,
        })),
      });
    }
  );

  // 2. check_storage
  server.registerTool(
    "check_storage",
    {
      title: "Check Drive Storage",
      description:
        "Checks free, used, and total disk space across Windows drives (or a specific directory path) and shows which game libraries live on each drive.",
      inputSchema: {
        path: z
          .string()
          .optional()
          .describe("Optional specific directory or drive path (e.g., 'D:\\Games') to inspect."),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ path: targetPath }) => {
      const libraryPaths = await getAllLibraryPaths();
      const drives = checkStorage({ targetPath, libraryPaths });
      return jsonResult({ drives });
    }
  );

  // 3. list_installed_games
  server.registerTool(
    "list_installed_games",
    {
      title: "List Installed Games",
      description:
        "Lists all games currently installed on this PC across Steam (including SteamCMD installs) and/or Epic Games (Epic Launcher + Legendary), with disk size, path, and update status.",
      inputSchema: {
        platform: z
          .enum(["all", "steam", "epic"])
          .default("all")
          .describe("Filter by platform: 'all', 'steam', or 'epic'."),
        sortBy: z
          .enum(["name", "size", "last_played"])
          .default("name")
          .describe("Sort order: 'name', 'size' (largest first), or 'last_played' (most recent first)."),
        query: z
          .string()
          .optional()
          .describe("Optional case-insensitive substring filter on game name or ID."),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ platform, sortBy, query }) => {
      const results: InstalledGame[] = [];
      if (platform === "all" || platform === "steam") {
        results.push(...steam.listInstalledGames());
      }
      if (platform === "all" || platform === "epic") {
        results.push(...(await epic.listInstalledGames()));
      }

      const q = query?.trim().toLowerCase();
      const filtered = q
        ? results.filter(
            (g) => g.name.toLowerCase().includes(q) || g.id.toLowerCase().includes(q)
          )
        : results;

      if (sortBy === "size") {
        filtered.sort((a, b) => b.sizeOnDiskBytes - a.sizeOnDiskBytes);
      } else if (sortBy === "last_played") {
        filtered.sort((a, b) => (b.lastPlayed ?? "").localeCompare(a.lastPlayed ?? ""));
      } else {
        filtered.sort((a, b) => a.name.localeCompare(b.name));
      }

      const totalBytes = filtered.reduce((acc, g) => acc + g.sizeOnDiskBytes, 0);
      return jsonResult({
        count: filtered.length,
        totalSizeGB: bytesToGB(totalBytes),
        games: filtered,
      });
    }
  );

  // 4. list_owned_library
  server.registerTool(
    "list_owned_library",
    {
      title: "List Owned Game Library",
      description:
        "Searches and lists owned games (both installed and uninstalled) across Steam (via Steam Web API + local manifests) and Epic Games (via Legendary CLI).",
      inputSchema: {
        platform: z
          .enum(["all", "steam", "epic"])
          .default("all")
          .describe("Filter by platform: 'all', 'steam', or 'epic'."),
        query: z
          .string()
          .optional()
          .describe("Case-insensitive search query on game title or ID."),
        installedOnly: z
          .boolean()
          .default(false)
          .describe("If true, only return installed games."),
        uninstalledOnly: z
          .boolean()
          .default(false)
          .describe("If true, only return games you own that are NOT currently installed."),
        includeDlc: z
          .boolean()
          .default(false)
          .describe("Whether to include Epic DLC entries."),
        sortBy: z
          .enum(["name", "playtime", "size"])
          .default("name")
          .describe("Sort order: 'name', 'playtime' (most played first), or 'size'."),
        limit: z
          .number()
          .int()
          .min(1)
          .max(500)
          .default(100)
          .describe("Maximum number of games to return (default 100, max 500)."),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ platform, query, installedOnly, uninstalledOnly, includeDlc, sortBy, limit }) => {
      const warnings: string[] = [];
      let games: OwnedGame[] = [];

      if (platform === "all" || platform === "steam") {
        try {
          const steamRes = await steam.listOwnedGames();
          if (steamRes.warning) warnings.push(steamRes.warning);
          games.push(...steamRes.games);
        } catch (err) {
          warnings.push(`Steam owned library error: ${err instanceof Error ? err.message : String(err)}`);
        }
      }

      if (platform === "all" || platform === "epic") {
        const epicRes = await epic.listOwnedGames();
        if (epicRes.warning) warnings.push(epicRes.warning);
        games.push(...epicRes.games);
      }

      if (!includeDlc) {
        games = games.filter((g) => !g.isDlc);
      }
      if (installedOnly) {
        games = games.filter((g) => g.installed);
      } else if (uninstalledOnly) {
        games = games.filter((g) => !g.installed);
      }

      const q = query?.trim().toLowerCase();
      if (q) {
        games = games.filter(
          (g) =>
            g.name.toLowerCase().includes(q) ||
            g.id.toLowerCase().includes(q) ||
            (g.developer?.toLowerCase().includes(q) ?? false)
        );
      }

      if (sortBy === "playtime") {
        games.sort((a, b) => (b.playtimeMinutes ?? 0) - (a.playtimeMinutes ?? 0));
      } else if (sortBy === "size") {
        games.sort((a, b) => (b.sizeOnDiskBytes ?? 0) - (a.sizeOnDiskBytes ?? 0));
      } else {
        games.sort((a, b) => a.name.localeCompare(b.name));
      }

      const totalMatched = games.length;
      const sliced = games.slice(0, limit);

      return jsonResult({
        totalMatched,
        returned: sliced.length,
        truncated: totalMatched > sliced.length,
        warnings,
        games: sliced,
      });
    }
  );

  // 5. get_game_details
  server.registerTool(
    "get_game_details",
    {
      title: "Get Detailed Game Info",
      description:
        "Gets detailed local and store/metadata info for a specific Steam AppID or Epic AppName (install status, disk usage, version, genres, description, requirements/download size).",
      inputSchema: {
        platform: z.enum(["steam", "epic"]).describe("Platform: 'steam' or 'epic'."),
        gameId: z
          .string()
          .min(1)
          .describe("Steam numeric AppID (e.g., '1145360') or Epic AppName (e.g., 'Sugar')."),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ platform, gameId }) => {
      if (platform === "steam") {
        const installed = steam.listInstalledGames().find((g) => g.id === gameId) ?? null;
        let storeDetails: Record<string, unknown> | null = null;
        try {
          storeDetails = await steam.getStoreDetails(gameId);
        } catch (err) {
          return jsonResult(
            { error: err instanceof Error ? err.message : String(err) },
            true
          );
        }
        return jsonResult({
          platform: "steam",
          gameId,
          installed: Boolean(installed),
          localInfo: installed,
          storeInfo: storeDetails,
        });
      }

      const installed = (await epic.listInstalledGames()).find((g) => g.id === gameId) ?? null;
      const legendaryInfo = await epic.getGameInfo(gameId);
      return jsonResult({
        platform: "epic",
        gameId,
        installed: Boolean(installed),
        localInfo: installed,
        legendaryInfo,
      });
    }
  );

  // 6. install_game
  server.registerTool(
    "install_game",
    {
      title: "Silently Install Game",
      description:
        "Silently installs a Steam game (via SteamCMD) or Epic game (via Legendary) as a background job so large downloads never time out. Use get_job_status to monitor progress.",
      inputSchema: {
        platform: z.enum(["steam", "epic"]).describe("Platform: 'steam' or 'epic'."),
        gameId: z
          .string()
          .min(1)
          .describe("Steam numeric AppID or Epic AppName (find via list_owned_library)."),
        gameName: z
          .string()
          .optional()
          .describe("Optional human-readable game title for job tracking."),
        installDir: z
          .string()
          .optional()
          .describe(
            "Optional target install directory (e.g. 'D:\\Games\\Hades' for SteamCMD or base folder 'D:\\Games\\Epic' for Legendary)."
          ),
        validate: z
          .boolean()
          .default(true)
          .describe("Steam only: verify downloaded files after installing (default true)."),
        waitSeconds: z
          .number()
          .int()
          .min(0)
          .max(20)
          .default(4)
          .describe("Seconds to wait initially to catch immediate errors or auth prompts before returning the job handle."),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    },
    async ({ platform, gameId, gameName, installDir, validate, waitSeconds }) => {
      try {
        const job =
          platform === "steam"
            ? await steam.installOrUpdate({
                action: "install",
                appId: gameId,
                gameName,
                installDir,
                validate,
                waitSeconds,
              })
            : await epic.installOrUpdate({
                action: "install",
                appName: gameId,
                gameName,
                installDir,
                waitSeconds,
              });

        return jsonResult({
          message:
            job.status === "running"
              ? `Silent install started in background (${job.id}). Call get_job_status with jobId '${job.id}' to track download progress.`
              : job.statusDetail,
          job,
        });
      } catch (err) {
        return jsonResult(
          { error: err instanceof Error ? err.message : String(err) },
          true
        );
      }
    }
  );

  // 7. update_game
  server.registerTool(
    "update_game",
    {
      title: "Silently Update or Verify Game",
      description:
        "Silently updates or verifies/repairs an installed Steam game (via SteamCMD) or Epic game (via Legendary) in the background.",
      inputSchema: {
        platform: z.enum(["steam", "epic"]).describe("Platform: 'steam' or 'epic'."),
        gameId: z.string().min(1).describe("Steam AppID or Epic AppName."),
        gameName: z.string().optional().describe("Optional human-readable game name."),
        verifyOnly: z
          .boolean()
          .default(false)
          .describe("If true, runs file verification/repair instead of a regular update."),
        installDir: z
          .string()
          .optional()
          .describe("Steam only: optional install directory if game was installed to a custom SteamCMD path."),
        waitSeconds: z.number().int().min(0).max(20).default(4),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    },
    async ({ platform, gameId, gameName, verifyOnly, installDir, waitSeconds }) => {
      const action = verifyOnly ? "verify" : "update";
      try {
        const job =
          platform === "steam"
            ? await steam.installOrUpdate({
                action,
                appId: gameId,
                gameName,
                installDir,
                validate: true,
                waitSeconds,
              })
            : await epic.installOrUpdate({
                action,
                appName: gameId,
                gameName,
                waitSeconds,
              });

        return jsonResult({
          message:
            job.status === "running"
              ? `Silent ${action} started in background (${job.id}). Call get_job_status to monitor progress.`
              : job.statusDetail,
          job,
        });
      } catch (err) {
        return jsonResult(
          { error: err instanceof Error ? err.message : String(err) },
          true
        );
      }
    }
  );

  // 8. uninstall_game
  server.registerTool(
    "uninstall_game",
    {
      title: "Silently Uninstall Game",
      description:
        "Silently uninstalls a Steam or Epic game. SAFETY GUARDRAIL: Requires confirm=true. If confirm is false or omitted, returns the game details and space to be freed without deleting anything.",
      inputSchema: {
        platform: z.enum(["steam", "epic"]).describe("Platform: 'steam' or 'epic'."),
        gameId: z.string().min(1).describe("Steam AppID or Epic AppName."),
        confirm: z
          .boolean()
          .default(false)
          .describe("Must be set to true only after confirming with the user that they want to delete this game."),
        waitSeconds: z.number().int().min(0).max(20).default(4),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    },
    async ({ platform, gameId, confirm, waitSeconds }) => {
      if (!config.allowUninstall) {
        return jsonResult(
          {
            error:
              "Uninstalls are disabled by configuration (ALLOW_UNINSTALL=false). Enable it in .env if you want the AI to uninstall games.",
          },
          true
        );
      }

      const installedList =
        platform === "steam" ? steam.listInstalledGames() : await epic.listInstalledGames();
      const target = installedList.find((g) => g.id === gameId);

      if (!confirm) {
        return jsonResult({
          confirmationRequired: true,
          message:
            "Uninstall was NOT executed because confirm=true was not passed. Ask the user to confirm deleting this game, then call uninstall_game again with confirm=true.",
          platform,
          gameId,
          installedGame: target ?? null,
          estimatedSpaceFreedGB: target?.sizeOnDiskGB ?? null,
        });
      }

      try {
        const job =
          platform === "steam"
            ? await steam.uninstall({
                appId: gameId,
                gameName: target?.name,
                waitSeconds,
              })
            : await epic.uninstall({
                appName: gameId,
                gameName: target?.name,
                waitSeconds,
              });

        return jsonResult({
          message: `Uninstall job ${job.id} (${job.status}) for ${target?.name ?? gameId}.`,
          job,
        });
      } catch (err) {
        return jsonResult(
          { error: err instanceof Error ? err.message : String(err) },
          true
        );
      }
    }
  );

  // 9. launch_game
  server.registerTool(
    "launch_game",
    {
      title: "Launch Game",
      description:
        "Launches an installed Steam game (via steam://rungameid/<AppID>) or Epic game (via legendary launch <AppName>).",
      inputSchema: {
        platform: z.enum(["steam", "epic"]).describe("Platform: 'steam' or 'epic'."),
        gameId: z.string().min(1).describe("Steam AppID or Epic AppName."),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async ({ platform, gameId }) => {
      try {
        const result =
          platform === "steam" ? steam.launchGame(gameId) : epic.launchGame(gameId);
        return jsonResult({
          platform: platform as Platform,
          gameId,
          ...result,
        });
      } catch (err) {
        return jsonResult(
          { error: err instanceof Error ? err.message : String(err) },
          true
        );
      }
    }
  );

  // 10. get_job_status
  server.registerTool(
    "get_job_status",
    {
      title: "Get Background Job Status",
      description:
        "Returns status, live download/verify percentage, and recent output logs for a specific install/update/uninstall job, or lists all recent jobs if jobId is omitted.",
      inputSchema: {
        jobId: z
          .string()
          .optional()
          .describe("Optional specific job ID (e.g., 'job_a1b2c3d4'). Omit to list all jobs."),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ jobId }) => {
      if (jobId) {
        const job = jobs.getJob(jobId);
        if (!job) {
          return jsonResult({ error: `Job '${jobId}' not found.` }, true);
        }
        return jsonResult({ job });
      }
      const all = jobs.listJobs();
      return jsonResult({ count: all.length, jobs: all });
    }
  );

  // 11. cancel_job
  server.registerTool(
    "cancel_job",
    {
      title: "Cancel Background Job",
      description: "Cancels a currently running install, update, or verify background job.",
      inputSchema: {
        jobId: z.string().min(1).describe("The running job ID to cancel."),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async ({ jobId }) => {
      const result = jobs.cancelJob(jobId);
      return jsonResult(result, !result.cancelled && !result.job);
    }
  );

  return { server, config, jobs, steam, epic };
}
