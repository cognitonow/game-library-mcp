import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { AppConfig } from "./types.js";

/**
 * Parses a minimal .env file without external dependencies.
 * Existing process.env values always take precedence.
 */
export function loadDotEnv(envPath: string): Record<string, string> {
  const parsed: Record<string, string> = {};
  if (!fs.existsSync(envPath)) {
    return parsed;
  }

  const content = fs.readFileSync(envPath, "utf8");
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;

    const eqIndex = line.indexOf("=");
    if (eqIndex <= 0) continue;

    const key = line.slice(0, eqIndex).trim();
    let value = line.slice(eqIndex + 1).trim();

    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }

    parsed[key] = value;
  }

  return parsed;
}

function firstExistingPath(candidates: string[], fallback: string): string {
  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return fallback;
}

function parseBoolean(value: string | undefined, defaultValue: boolean): boolean {
  if (value === undefined || value === "") return defaultValue;
  const normalized = value.trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(normalized)) return true;
  if (["0", "false", "no", "off"].includes(normalized)) return false;
  return defaultValue;
}

export function loadConfig(customEnvPath?: string): AppConfig {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const repoRoot = path.resolve(currentDir, "..");
  const dotEnv = loadDotEnv(customEnvPath ?? path.join(repoRoot, ".env"));

  const env = (key: string): string => {
    const fromProcess = process.env[key];
    if (fromProcess !== undefined && fromProcess !== "") return fromProcess;
    return dotEnv[key] ?? "";
  };

  const isWin = process.platform === "win32";
  const programFilesX86 = process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
  const programData = process.env["ProgramData"] || "C:\\ProgramData";
  const localAppData = process.env["LOCALAPPDATA"] || "";

  const defaultSteamPath = isWin
    ? firstExistingPath(
        [
          path.join(programFilesX86, "Steam"),
          "C:\\Steam",
          "D:\\Steam",
        ],
        path.join(programFilesX86, "Steam")
      )
    : path.join(process.env["HOME"] || "", ".local/share/Steam");

  const defaultSteamCmdPath = isWin
    ? firstExistingPath(
        [
          "C:\\steamcmd\\steamcmd.exe",
          "C:\\Tools\\steamcmd\\steamcmd.exe",
          path.join(localAppData, "steamcmd", "steamcmd.exe"),
        ],
        "steamcmd.exe"
      )
    : "steamcmd";

  const defaultEpicManifestsDir = isWin
    ? path.join(programData, "Epic", "EpicGamesLauncher", "Data", "Manifests")
    : "";

  const defaultLegendaryPath = isWin
    ? firstExistingPath(
        [
          "C:\\legendary\\legendary.exe",
          "C:\\Tools\\legendary\\legendary.exe",
          path.join(localAppData, "legendary", "legendary.exe"),
        ],
        "legendary"
      )
    : "legendary";

  return {
    steamPath: env("STEAM_PATH") || defaultSteamPath,
    steamCmdPath: env("STEAMCMD_PATH") || defaultSteamCmdPath,
    steamUsername: env("STEAM_USERNAME"),
    steamApiKey: env("STEAM_API_KEY"),
    steamId: env("STEAM_ID"),
    steamDefaultInstallDir: env("STEAM_DEFAULT_INSTALL_DIR"),
    epicManifestsDir: env("EPIC_MANIFESTS_DIR") || defaultEpicManifestsDir,
    legendaryPath: env("LEGENDARY_PATH") || defaultLegendaryPath,
    epicDefaultInstallDir: env("EPIC_DEFAULT_INSTALL_DIR"),
    allowUninstall: parseBoolean(env("ALLOW_UNINSTALL"), true),
    dryRun: parseBoolean(env("DRY_RUN"), false),
  };
}

export function bytesToGB(bytes: number): number {
  if (!Number.isFinite(bytes) || bytes <= 0) return 0;
  return Math.round((bytes / (1024 ** 3)) * 100) / 100;
}
