import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { getVdfKey, isVdfObject, parseVdf } from "../parsers/vdf.js";

describe("parseVdf", () => {
  it("parses modern Steam libraryfolders.vdf with escaped Windows paths", () => {
    const sample = `
// Steam library folders
"libraryfolders"
{
  "0"
  {
    "path"    "C:\\\\Program Files (x86)\\\\Steam"
    "label"   ""
    "apps"
    {
      "1145360"   "12345678900"
    }
  }
  "1"
  {
    "path"    "D:\\\\SteamLibrary"
    "apps"
    {
      "1091500"   "75000000000"
    }
  }
}
`;
    const parsed = parseVdf(sample);
    const root = getVdfKey(parsed, "libraryfolders");
    assert.ok(isVdfObject(root));

    const lib0 = getVdfKey(root, "0");
    assert.ok(isVdfObject(lib0));
    assert.equal(getVdfKey(lib0, "path"), "C:\\Program Files (x86)\\Steam");

    const lib1 = getVdfKey(root, "1");
    assert.ok(isVdfObject(lib1));
    assert.equal(getVdfKey(lib1, "path"), "D:\\SteamLibrary");
  });

  it("parses Steam appmanifest ACF files", () => {
    const manifest = `
"AppState"
{
  "appid"         "1145360"
  "name"          "Hades"
  "StateFlags"    "6"
  "installdir"    "Hades"
  "SizeOnDisk"    "11811160064"
  "LastUpdated"   "1700000000"
  "LastPlayed"    "1700100000"
  "buildid"       "12345678"
}
`;
    const parsed = parseVdf(manifest);
    const state = getVdfKey(parsed, "AppState");
    assert.ok(isVdfObject(state));
    assert.equal(getVdfKey(state, "appid"), "1145360");
    assert.equal(getVdfKey(state, "name"), "Hades");
    assert.equal(getVdfKey(state, "SizeOnDisk"), "11811160064");
    assert.equal(getVdfKey(state, "buildid"), "12345678");
  });
});
