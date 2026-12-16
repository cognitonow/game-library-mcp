#!/usr/bin/env node
/**
 * Safely merges the "game-library" MCP server entry into an existing MCP client
 * config file (such as Antigravity's mcp_config.json) without overwriting other
 * mcpServers entries or top-level keys. Writes UTF-8 without BOM.
 *
 * Usage:
 *   node scripts/merge-mcp-config.mjs <config-path> <dist-index-path> [server-name]
 */
import fs from "node:fs";
import path from "node:path";

const [, , cfgPath, distIndex, serverName = "game-library"] = process.argv;

if (!cfgPath || !distIndex) {
  console.error(
    "Usage: node scripts/merge-mcp-config.mjs <config-path> <dist-index-path> [server-name]"
  );
  process.exit(1);
}

let cfg = {};
if (fs.existsSync(cfgPath)) {
  const raw = fs.readFileSync(cfgPath, "utf8").replace(/^\uFEFF/, "").trim();
  if (raw.length > 0) {
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`Existing config at '${cfgPath}' is not valid JSON: ${msg}`);
      process.exit(1);
    }
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      console.error(`Existing config at '${cfgPath}' must be a JSON object.`);
      process.exit(1);
    }
    cfg = parsed;
  }
}

if (
  cfg.mcpServers === undefined ||
  cfg.mcpServers === null ||
  typeof cfg.mcpServers !== "object" ||
  Array.isArray(cfg.mcpServers)
) {
  if (cfg.mcpServers !== undefined) {
    console.error(`Existing 'mcpServers' field in '${cfgPath}' is not a JSON object.`);
    process.exit(1);
  }
  cfg.mcpServers = {};
}

cfg.mcpServers[serverName] = {
  command: "node",
  args: [distIndex],
};

fs.mkdirSync(path.dirname(cfgPath), { recursive: true });
fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + "\n", "utf8");
