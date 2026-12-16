import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createGameLibraryServer } from "../server.js";
import type { AppConfig } from "../types.js";

function parseToolJson(result: { content: Array<{ type: string; text?: string }> }): Record<string, unknown> {
  const first = result.content[0];
  assert.ok(first && first.type === "text" && typeof first.text === "string");
  return JSON.parse(first.text) as Record<string, unknown>;
}

describe("MCP Server end-to-end", () => {
  it("lists all 11 tools and executes library, dry-run install, and uninstall confirmation guardrail", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mcp-e2e-"));
    try {
      const steamDir = path.join(tmp, "Steam");
      const epicDir = path.join(tmp, "EpicManifests");
      fs.mkdirSync(path.join(steamDir, "steamapps", "common", "Portal 2"), { recursive: true });
      fs.mkdirSync(epicDir, { recursive: true });

      fs.writeFileSync(
        path.join(steamDir, "steamapps", "appmanifest_620.acf"),
        `"AppState"
{
  "appid" "620"
  "name" "Portal 2"
  "StateFlags" "4"
  "installdir" "Portal 2"
  "SizeOnDisk" "12884901888"
}`
      );

      fs.writeFileSync(
        path.join(epicDir, "alanwake.item"),
        JSON.stringify({
          AppName: "AlanWake2",
          DisplayName: "Alan Wake 2",
          InstallLocation: "D:\\Games\\Epic\\AlanWake2",
          InstallSize: 85899345920,
          AppVersionString: "1.1.0",
        })
      );

      const config: AppConfig = {
        steamPath: steamDir,
        steamCmdPath: "C:\\steamcmd\\steamcmd.exe",
        steamUsername: "kaiplayer",
        steamApiKey: "",
        steamId: "",
        steamDefaultInstallDir: "D:\\Games\\SteamCMD",
        epicManifestsDir: epicDir,
        legendaryPath: "C:\\legendary\\legendary.exe",
        epicDefaultInstallDir: "D:\\Games\\Epic",
        allowUninstall: true,
        dryRun: true,
      };

      const bundle = createGameLibraryServer(config);
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      const client = new Client({ name: "test-client", version: "1.0.0" });

      await Promise.all([
        bundle.server.connect(serverTransport),
        client.connect(clientTransport),
      ]);

      try {
        // 1. Check all 11 tools registered
        const toolsList = await client.listTools();
        const names = toolsList.tools.map((t) => t.name).sort();
        assert.deepEqual(names, [
          "cancel_job",
          "check_storage",
          "get_game_details",
          "get_job_status",
          "get_system_status",
          "install_game",
          "launch_game",
          "list_installed_games",
          "list_owned_library",
          "uninstall_game",
          "update_game",
        ]);

        // 2. list_installed_games returns merged Steam + Epic sorted by size
        const installedRes = await client.callTool({
          name: "list_installed_games",
          arguments: { platform: "all", sortBy: "size" },
        });
        const installedJson = parseToolJson(installedRes as never);
        assert.equal(installedJson.count, 2);
        const games = installedJson.games as Array<{ name: string; platform: string }>;
        assert.equal(games[0].name, "Alan Wake 2");
        assert.equal(games[1].name, "Portal 2");

        // 3. install_game runs in dry-run and records job
        const installRes = await client.callTool({
          name: "install_game",
          arguments: { platform: "steam", gameId: "620", gameName: "Portal 2" },
        });
        const installJson = parseToolJson(installRes as never);
        const job = installJson.job as { id: string; status: string; args: string[] };
        assert.equal(job.status, "dry_run");
        assert.ok(job.args.includes("+app_update"));
        assert.ok(job.args.includes("620"));

        // 4. get_job_status retrieves the recorded job
        const jobRes = await client.callTool({
          name: "get_job_status",
          arguments: { jobId: job.id },
        });
        const jobJson = parseToolJson(jobRes as never);
        assert.equal((jobJson.job as { id: string }).id, job.id);

        // 5. uninstall_game without confirm=true blocks deletion and previews space freed
        const previewRes = await client.callTool({
          name: "uninstall_game",
          arguments: { platform: "epic", gameId: "AlanWake2" },
        });
        const previewJson = parseToolJson(previewRes as never);
        assert.equal(previewJson.confirmationRequired, true);
        assert.equal(previewJson.estimatedSpaceFreedGB, 80);

        // 6. uninstall_game with confirm=true executes (dry_run)
        const confirmRes = await client.callTool({
          name: "uninstall_game",
          arguments: { platform: "epic", gameId: "AlanWake2", confirm: true },
        });
        const confirmJson = parseToolJson(confirmRes as never);
        const uninstallJob = confirmJson.job as { status: string; action: string; args: string[] };
        assert.equal(uninstallJob.action, "uninstall");
        assert.equal(uninstallJob.status, "dry_run");
        assert.deepEqual(uninstallJob.args, ["uninstall", "AlanWake2", "--yes"]);
      } finally {
        await client.close();
        await bundle.server.close();
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
