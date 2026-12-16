import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { decodeSteamStateFlags, SteamAdapter } from "../adapters/steam.js";
import { EpicAdapter } from "../adapters/epic.js";
import { detectAuthPrompt, JobManager, parseProgressPercent } from "../jobs.js";
import { checkStorage } from "../adapters/storage.js";
import type { AppConfig } from "../types.js";

function makeConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    steamPath: "",
    steamCmdPath: "steamcmd.exe",
    steamUsername: "testuser",
    steamApiKey: "",
    steamId: "",
    steamDefaultInstallDir: "",
    epicManifestsDir: "",
    legendaryPath: "legendary-nonexistent-binary",
    epicDefaultInstallDir: "",
    allowUninstall: true,
    dryRun: true,
    ...overrides,
  };
}

describe("SteamAdapter", () => {
  it("decodes Steam StateFlags bitmask accurately", () => {
    assert.deepEqual(decodeSteamStateFlags(4), {
      summary: "Installed",
      updateRequired: false,
    });
    assert.deepEqual(decodeSteamStateFlags(6), {
      summary: "Installed, Update Required",
      updateRequired: true,
    });
  });

  it("scans multi-folder Steam libraries from libraryfolders.vdf and appmanifest_*.acf", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "steam-test-"));
    try {
      const steamMain = path.join(tmp, "SteamMain");
      const steamExtra = path.join(tmp, "SteamExtra");
      fs.mkdirSync(path.join(steamMain, "steamapps", "common", "Hades"), { recursive: true });
      fs.mkdirSync(path.join(steamExtra, "steamapps", "common", "Cyberpunk 2077"), {
        recursive: true,
      });

      const escapedMain = steamMain.replace(/\\/g, "\\\\");
      const escapedExtra = steamExtra.replace(/\\/g, "\\\\");

      fs.writeFileSync(
        path.join(steamMain, "steamapps", "libraryfolders.vdf"),
        `"libraryfolders"
{
  "0" { "path" "${escapedMain}" }
  "1" { "path" "${escapedExtra}" }
}`
      );

      fs.writeFileSync(
        path.join(steamMain, "steamapps", "appmanifest_1145360.acf"),
        `"AppState"
{
  "appid" "1145360"
  "name" "Hades"
  "StateFlags" "4"
  "installdir" "Hades"
  "SizeOnDisk" "10737418240"
  "buildid" "999111"
}`
      );

      fs.writeFileSync(
        path.join(steamExtra, "steamapps", "appmanifest_1091500.acf"),
        `"AppState"
{
  "appid" "1091500"
  "name" "Cyberpunk 2077"
  "StateFlags" "6"
  "installdir" "Cyberpunk 2077"
  "SizeOnDisk" "75161927680"
}`
      );

      const adapter = new SteamAdapter(makeConfig({ steamPath: steamMain }), new JobManager());
      const installed = adapter.listInstalledGames();

      assert.equal(installed.length, 2);
      const hades = installed.find((g) => g.id === "1145360");
      assert.ok(hades);
      assert.equal(hades.name, "Hades");
      assert.equal(hades.sizeOnDiskGB, 10);
      assert.equal(hades.updateRequired, false);

      const cp = installed.find((g) => g.id === "1091500");
      assert.ok(cp);
      assert.equal(cp.name, "Cyberpunk 2077");
      assert.equal(cp.sizeOnDiskGB, 70);
      assert.equal(cp.updateRequired, true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("builds silent SteamCMD arguments and rejects invalid AppIDs", () => {
    const adapter = new SteamAdapter(
      makeConfig({ steamUsername: "kaiplayer", steamDefaultInstallDir: "D:\\Games\\SteamCMD" }),
      new JobManager()
    );

    assert.deepEqual(adapter.buildSteamCmdArgs({ action: "install", appId: "1145360" }), [
      "+force_install_dir",
      "D:\\Games\\SteamCMD",
      "+login",
      "kaiplayer",
      "+app_update",
      "1145360",
      "validate",
      "+quit",
    ]);

    assert.deepEqual(adapter.buildSteamCmdArgs({ action: "uninstall", appId: "1145360" }), [
      "+login",
      "kaiplayer",
      "+app_uninstall",
      "-complete",
      "1145360",
      "+quit",
    ]);

    assert.throws(() => adapter.buildSteamCmdArgs({ action: "install", appId: "not-a-number" }));
  });
});

describe("EpicAdapter", () => {
  it("parses Epic Launcher .item manifests and skips child DLC entries", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "epic-test-"));
    try {
      fs.writeFileSync(
        path.join(tmp, "game1.item"),
        JSON.stringify({
          AppName: "Sugar",
          DisplayName: "Rocket League",
          InstallLocation: "D:\\Games\\Epic\\RocketLeague",
          InstallSize: 21474836480,
          AppVersionString: "2.35",
          bIsIncompleteInstall: false,
          MainGameAppName: "Sugar",
        })
      );

      fs.writeFileSync(
        path.join(tmp, "dlc1.item"),
        JSON.stringify({
          AppName: "SugarDLC",
          DisplayName: "Rocket League Car Pack",
          InstallLocation: "D:\\Games\\Epic\\RocketLeague",
          InstallSize: 1000,
          MainGameAppName: "Sugar",
        })
      );

      const adapter = new EpicAdapter(makeConfig({ epicManifestsDir: tmp }), new JobManager());
      const installed = adapter.listLauncherManifestGames();

      assert.equal(installed.length, 1);
      assert.equal(installed[0].id, "Sugar");
      assert.equal(installed[0].name, "Rocket League");
      assert.equal(installed[0].sizeOnDiskGB, 20);
      assert.equal(installed[0].version, "2.35");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("builds silent Legendary CLI arguments", () => {
    const adapter = new EpicAdapter(
      makeConfig({ epicDefaultInstallDir: "D:\\Games\\Epic" }),
      new JobManager()
    );

    assert.deepEqual(adapter.buildLegendaryArgs({ action: "install", appName: "Sugar" }), [
      "install",
      "Sugar",
      "--yes",
      "--base-path",
      "D:\\Games\\Epic",
    ]);
    assert.deepEqual(adapter.buildLegendaryArgs({ action: "update", appName: "Sugar" }), [
      "update",
      "Sugar",
      "--yes",
    ]);
    assert.deepEqual(adapter.buildLegendaryArgs({ action: "uninstall", appName: "Sugar" }), [
      "uninstall",
      "Sugar",
      "--yes",
    ]);
  });
});

describe("JobManager and parsers", () => {
  it("parses download progress from SteamCMD and Legendary logs", () => {
    assert.equal(
      parseProgressPercent(
        "steam",
        "Update state (0x61) downloading, progress: 47.82 (1024000 / 2141363)"
      ),
      47.82
    );
    assert.equal(
      parseProgressPercent("epic", "[DLManager] INFO: = Progress: 63.40% (1234.5/1947.0 MiB)"),
      63.4
    );
  });

  it("detects interactive auth prompts cleanly", () => {
    assert.equal(detectAuthPrompt("steam", "Steam Guard code: "), true);
    assert.equal(detectAuthPrompt("steam", "Update state (0x61) downloading"), false);
    assert.equal(detectAuthPrompt("epic", "[cli] ERROR: No saved credentials found"), true);
  });

  it("runs and completes a real background child process and parses progress", async () => {
    const jm = new JobManager();
    const job = await jm.startJob({
      platform: "steam",
      action: "install",
      gameId: "1145360",
      gameName: "Hades",
      command: process.execPath,
      args: [
        "-e",
        'console.log("Update state (0x61) downloading, progress: 55.50 (555 / 1000)"); console.log("Success! App 1145360 fully installed.");',
      ],
      waitSeconds: 5,
    });

    assert.equal(job.status, "completed");
    assert.equal(job.progressPercent, 100);
    assert.equal(job.exitCode, 0);
    assert.ok(job.outputTail.some((l) => l.includes("55.50")));
  });

  it("checks storage space on current OS", () => {
    const drives = checkStorage({});
    assert.ok(drives.length >= 1);
    assert.ok(drives[0].totalGB > 0);
    assert.ok(drives[0].freeGB >= 0);
  });
});
