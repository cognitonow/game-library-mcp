import { spawn, type ChildProcess } from "node:child_process";
import crypto from "node:crypto";
import type { JobAction, JobRecord, JobStatus, Platform } from "./types.js";

const MAX_OUTPUT_LINES = 80;

export interface StartJobOptions {
  platform: Platform;
  action: JobAction;
  gameId: string;
  gameName?: string;
  command: string;
  args: string[];
  cwd?: string;
  dryRun?: boolean;
  waitSeconds?: number;
}

/**
 * Extracts a download/verify percentage from SteamCMD or Legendary log lines.
 */
export function parseProgressPercent(platform: Platform, line: string): number | null {
  if (platform === "steam") {
    // Example: Update state (0x61) downloading, progress: 42.35 (123456 / 291500)
    // Example: Update state (0x81) verifying update, progress: 88.10 (100 / 113)
    const match = line.match(/progress:\s*(\d+(?:\.\d+)?)/i);
    if (match) {
      const val = Number.parseFloat(match[1]);
      if (Number.isFinite(val)) return Math.min(100, Math.max(0, Math.round(val * 100) / 100));
    }
    if (/Success!\s*App\s*['"]?\d+['"]?\s*fully installed/i.test(line)) {
      return 100;
    }
  } else {
    // Legendary example: [DLManager] INFO: = Progress: 42.35% (1234.5/2915.0 MiB)
    const match = line.match(/Progress:\s*(\d+(?:\.\d+)?)%/i);
    if (match) {
      const val = Number.parseFloat(match[1]);
      if (Number.isFinite(val)) return Math.min(100, Math.max(0, Math.round(val * 100) / 100));
    }
    if (/Finished installation process|Finished updating|Verification was successful/i.test(line)) {
      return 100;
    }
  }
  return null;
}

/**
 * Detects whether SteamCMD or Legendary paused waiting for interactive login/2FA.
 */
export function detectAuthPrompt(platform: Platform, line: string): boolean {
  if (platform === "steam") {
    return (
      /Steam Guard code:/i.test(line) ||
      /Two-factor code:/i.test(line) ||
      /password:/i.test(line) ||
      /FAILED\s*\(Invalid Password\)/i.test(line) ||
      /FAILED\s*\(Account Logon Denied\)/i.test(line) ||
      /Cached credentials not found/i.test(line) ||
      /Please confirm the login in the Steam Mobile App/i.test(line)
    );
  }
  return (
    /No saved credentials/i.test(line) ||
    /Not logged in/i.test(line) ||
    /Please log in/i.test(line) ||
    /invalid_grant/i.test(line)
  );
}

export class JobManager {
  private readonly jobs = new Map<string, JobRecord>();
  private readonly processes = new Map<string, ChildProcess>();

  async startJob(opts: StartJobOptions): Promise<JobRecord> {
    const id = `job_${crypto.randomBytes(4).toString("hex")}`;
    const startedAt = new Date().toISOString();

    const record: JobRecord = {
      id,
      platform: opts.platform,
      action: opts.action,
      gameId: opts.gameId,
      gameName: opts.gameName,
      command: opts.command,
      args: opts.args,
      status: opts.dryRun ? "dry_run" : "running",
      progressPercent: opts.dryRun ? 0 : null,
      statusDetail: opts.dryRun
        ? "Dry-run mode enabled; command was not executed."
        : `Started ${opts.action} for ${opts.gameName ?? opts.gameId}`,
      startedAt,
      outputTail: [],
    };

    if (opts.dryRun) {
      record.finishedAt = startedAt;
      record.exitCode = 0;
      this.jobs.set(id, record);
      return this.cloneRecord(record);
    }

    this.jobs.set(id, record);

    const child = spawn(opts.command, opts.args, {
      cwd: opts.cwd,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });

    record.pid = child.pid;
    this.processes.set(id, child);

    let lineBuffer = "";
    const handleChunk = (chunk: Buffer): void => {
      lineBuffer += chunk.toString("utf8");
      const lines = lineBuffer.split(/\r?\n|\r/);
      lineBuffer = lines.pop() ?? "";
      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line) continue;
        this.appendOutput(record, line);

        const pct = parseProgressPercent(opts.platform, line);
        if (pct !== null) {
          record.progressPercent = pct;
          record.statusDetail = line;
        }

        if (record.status === "running" && detectAuthPrompt(opts.platform, line)) {
          record.status = "needs_auth";
          record.statusDetail =
            opts.platform === "steam"
              ? "SteamCMD requires authentication or Steam Guard approval. Run scripts/auth-steam.ps1 once interactively on Windows to cache your session."
              : "Legendary is not authenticated with Epic Games. Run scripts/auth-epic.ps1 once interactively on Windows to sign in.";
          try {
            child.kill();
          } catch {
            // ignore kill errors
          }
        }
      }
    };

    child.stdout?.on("data", handleChunk);
    child.stderr?.on("data", handleChunk);

    const donePromise = new Promise<void>((resolve) => {
      child.on("error", (err) => {
        if (record.status === "running") {
          record.status = "failed";
          record.statusDetail = `Failed to spawn ${opts.command}: ${err.message}`;
        }
        record.finishedAt = new Date().toISOString();
        this.processes.delete(id);
        resolve();
      });

      child.on("close", (code) => {
        if (lineBuffer.trim()) {
          this.appendOutput(record, lineBuffer.trim());
        }
        record.exitCode = code;
        record.finishedAt = new Date().toISOString();
        this.processes.delete(id);

        if (record.status === "running") {
          if (code === 0) {
            record.status = "completed";
            record.progressPercent = 100;
            record.statusDetail = `Completed ${opts.action} successfully.`;
          } else {
            record.status = "failed";
            record.statusDetail = `Process exited with code ${code ?? "unknown"}. Check outputTail for details.`;
          }
        }
        resolve();
      });
    });

    const waitMs = Math.max(0, Math.min(opts.waitSeconds ?? 4, 30)) * 1000;
    if (waitMs > 0) {
      await Promise.race([
        donePromise,
        new Promise<void>((resolve) => setTimeout(resolve, waitMs)),
      ]);
    }

    return this.cloneRecord(record);
  }

  getJob(jobId: string): JobRecord | undefined {
    const rec = this.jobs.get(jobId);
    return rec ? this.cloneRecord(rec) : undefined;
  }

  listJobs(): JobRecord[] {
    return Array.from(this.jobs.values())
      .map((r) => this.cloneRecord(r))
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  }

  cancelJob(jobId: string): { cancelled: boolean; job?: JobRecord; message: string } {
    const rec = this.jobs.get(jobId);
    if (!rec) {
      return { cancelled: false, message: `Job '${jobId}' not found.` };
    }
    const child = this.processes.get(jobId);
    if (!child || rec.status !== "running") {
      return {
        cancelled: false,
        job: this.cloneRecord(rec),
        message: `Job '${jobId}' is not currently running (status: ${rec.status}).`,
      };
    }

    rec.status = "cancelled";
    rec.statusDetail = "Cancelled by user/AI request.";
    rec.finishedAt = new Date().toISOString();
    try {
      child.kill();
    } catch {
      // ignore
    }
    this.processes.delete(jobId);
    return {
      cancelled: true,
      job: this.cloneRecord(rec),
      message: `Cancelled job '${jobId}'.`,
    };
  }

  shutdownAll(): void {
    for (const [id, child] of this.processes.entries()) {
      try {
        child.kill();
      } catch {
        // ignore
      }
      const rec = this.jobs.get(id);
      if (rec && rec.status === "running") {
        rec.status = "cancelled";
        rec.statusDetail = "Server shut down.";
        rec.finishedAt = new Date().toISOString();
      }
    }
    this.processes.clear();
  }

  private appendOutput(record: JobRecord, line: string): void {
    record.outputTail.push(line);
    if (record.outputTail.length > MAX_OUTPUT_LINES) {
      record.outputTail.splice(0, record.outputTail.length - MAX_OUTPUT_LINES);
    }
  }

  private cloneRecord(record: JobRecord): JobRecord {
    return {
      ...record,
      args: [...record.args],
      outputTail: [...record.outputTail],
    };
  }
}
