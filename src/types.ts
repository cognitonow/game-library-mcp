export type Platform = "steam" | "epic";

export interface InstalledGame {
  platform: Platform;
  id: string; // Steam AppID (string) or Epic AppName
  name: string;
  installPath: string;
  sizeOnDiskBytes: number;
  sizeOnDiskGB: number;
  version?: string;
  lastUpdated?: string;
  lastPlayed?: string;
  updateRequired?: boolean;
  stateSummary?: string;
  source: "steam_manifest" | "steamcmd_manifest" | "epic_manifest" | "legendary";
}

export interface OwnedGame {
  platform: Platform;
  id: string;
  name: string;
  installed: boolean;
  installPath?: string;
  sizeOnDiskBytes?: number;
  sizeOnDiskGB?: number;
  playtimeMinutes?: number;
  playtimeHours?: number;
  lastPlayed?: string;
  developer?: string;
  version?: string;
  updateRequired?: boolean;
  isDlc?: boolean;
}

export interface StorageDrive {
  path: string;
  totalBytes: number;
  freeBytes: number;
  usedBytes: number;
  totalGB: number;
  freeGB: number;
  usedGB: number;
  percentUsed: number;
  gameLibraries: string[];
}

export type JobAction = "install" | "update" | "uninstall" | "verify";
export type JobStatus = "running" | "completed" | "failed" | "cancelled" | "needs_auth" | "dry_run";

export interface JobRecord {
  id: string;
  platform: Platform;
  action: JobAction;
  gameId: string;
  gameName?: string;
  command: string;
  args: string[];
  status: JobStatus;
  progressPercent: number | null;
  statusDetail: string;
  startedAt: string;
  finishedAt?: string;
  exitCode?: number | null;
  pid?: number;
  outputTail: string[];
}

export interface AppConfig {
  steamPath: string;
  steamCmdPath: string;
  steamUsername: string;
  steamApiKey: string;
  steamId: string;
  steamDefaultInstallDir: string;
  epicManifestsDir: string;
  legendaryPath: string;
  epicDefaultInstallDir: string;
  allowUninstall: boolean;
  dryRun: boolean;
}
