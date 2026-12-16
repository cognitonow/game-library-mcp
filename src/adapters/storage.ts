import fs from "node:fs";
import path from "node:path";
import { bytesToGB } from "../config.js";
import type { StorageDrive } from "../types.js";

function statPath(targetPath: string, libraryPaths: string[]): StorageDrive | null {
  try {
    const stat = fs.statfsSync(targetPath);
    const blockSize = Number(stat.bsize);
    const totalBytes = Number(stat.blocks) * blockSize;
    const freeBytes = Number(stat.bavail) * blockSize;
    const usedBytes = Math.max(0, totalBytes - freeBytes);
    const percentUsed = totalBytes > 0 ? Math.round((usedBytes / totalBytes) * 1000) / 10 : 0;

    const normalizedPrefix = targetPath.toLowerCase();
    const matchingLibraries = libraryPaths.filter((lib) =>
      lib.toLowerCase().startsWith(normalizedPrefix)
    );

    return {
      path: targetPath,
      totalBytes,
      freeBytes,
      usedBytes,
      totalGB: bytesToGB(totalBytes),
      freeGB: bytesToGB(freeBytes),
      usedGB: bytesToGB(usedBytes),
      percentUsed,
      gameLibraries: matchingLibraries,
    };
  } catch {
    return null;
  }
}

/**
 * Inspects storage space across Windows drive letters (or a specific path / root on POSIX).
 */
export function checkStorage(options: {
  targetPath?: string;
  libraryPaths?: string[];
}): StorageDrive[] {
  const libs = options.libraryPaths ?? [];

  if (options.targetPath) {
    const resolved = path.resolve(options.targetPath);
    const info = statPath(resolved, libs);
    return info ? [info] : [];
  }

  const drives: StorageDrive[] = [];

  if (process.platform === "win32") {
    for (let code = 65; code <= 90; code++) {
      const letter = String.fromCharCode(code);
      const root = `${letter}:\\`;
      if (fs.existsSync(root)) {
        const info = statPath(root, libs);
        if (info && info.totalBytes > 0) {
          drives.push(info);
        }
      }
    }
    return drives;
  }

  const rootInfo = statPath("/", libs);
  if (rootInfo) drives.push(rootInfo);
  return drives;
}
