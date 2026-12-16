import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(currentDir, "..", "..");
const mergeScript = path.join(repoRoot, "scripts", "merge-mcp-config.mjs");

function runMerge(args: string[]) {
  return spawnSync(process.execPath, [mergeScript, ...args], {
    encoding: "utf8",
  });
}

describe("scripts/merge-mcp-config.mjs", () => {
  it("creates parent directories and writes UTF-8 without BOM when config does not exist", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "glm-mcp-merge-"));
    try {
      const cfgPath = path.join(tmpDir, "nested", ".gemini", "mcp_config.json");
      const distPath = "C:\\Users\\Kai\\game-library-mcp\\dist\\index.js";

      const res = runMerge([cfgPath, distPath]);
      assert.equal(res.status, 0, res.stderr);

      const rawBytes = fs.readFileSync(cfgPath);
      assert.notEqual(rawBytes[0], 0xef, "should not write UTF-8 BOM");

      const parsed = JSON.parse(rawBytes.toString("utf8"));
      assert.deepEqual(parsed, {
        mcpServers: {
          "game-library": {
            command: "node",
            args: [distPath],
          },
        },
      });
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("preserves existing mcpServers entries, top-level keys, and handles UTF-8 BOM input", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "glm-mcp-merge-"));
    try {
      const cfgPath = path.join(tmpDir, "mcp_config.json");
      const existing = {
        customSetting: true,
        mcpServers: {
          "other-server": {
            command: "npx",
            args: ["-y", "some-mcp"],
          },
          "game-library": {
            command: "node",
            args: ["C:\\old\\path\\dist\\index.js"],
          },
        },
      };
      fs.writeFileSync(cfgPath, "\uFEFF" + JSON.stringify(existing, null, 2), "utf8");

      const distPath = "D:\\Code\\game-library-mcp\\dist\\index.js";
      const res = runMerge([cfgPath, distPath]);
      assert.equal(res.status, 0, res.stderr);

      const parsed = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
      assert.equal(parsed.customSetting, true);
      assert.deepEqual(parsed.mcpServers["other-server"], existing.mcpServers["other-server"]);
      assert.deepEqual(parsed.mcpServers["game-library"], {
        command: "node",
        args: [distPath],
      });
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("fails without overwriting when existing config contains invalid JSON", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "glm-mcp-merge-"));
    try {
      const cfgPath = path.join(tmpDir, "mcp_config.json");
      const broken = "{ invalid json";
      fs.writeFileSync(cfgPath, broken, "utf8");

      const res = runMerge([cfgPath, "C:\\repo\\dist\\index.js"]);
      assert.notEqual(res.status, 0);
      assert.equal(fs.readFileSync(cfgPath, "utf8"), broken);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
