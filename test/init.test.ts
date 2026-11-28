import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { TOOL_VERSION } from "../src/version.js";
import { cli, ROOT, tempDir } from "./helpers.js";

describe("init and the guards", () => {
  it("creates the case folder with case.json, raw/, prepared/, lineage/, out/ and log/", async () => {
    const dir = join(tempDir(), "case");
    const r = await cli(["init", "--case", dir, "--tz", "Pacific/Auckland"]);
    expect(r.code).toBe(0);
    expect(readdirSync(dir).sort()).toEqual(["case.json", "lineage", "log", "out", "prepared", "raw"]);
    expect(JSON.parse(readFileSync(join(dir, "case.json"), "utf8"))).toEqual({ schema: "case@1", toolVersion: TOOL_VERSION, timeZone: "Pacific/Auckland", supersedes: [] });
  });

  it("refuses inside a git work tree", async () => {
    const repo = tempDir();
    mkdirSync(join(repo, ".git"));
    const r = await cli(["init", "--case", join(repo, "clients", "case")]);
    expect(r.code).toBe(1);
    expect(r.err.join()).toMatch(/inside a git work tree/);
    expect(existsSync(join(repo, "clients"))).toBe(false);
    // also when the case path is inside this repository
    expect((await cli(["init", "--case", join(ROOT, "cases", "x")])).code).toBe(1);
    // a .git file (worktrees, submodules) counts too
    const wt = tempDir();
    writeFileSync(join(wt, ".git"), "gitdir: elsewhere\n");
    expect((await cli(["init", "--case", join(wt, "case")])).code).toBe(1);
  });

  it("refuses a non-empty folder, and accepts an existing empty one", async () => {
    const dir = tempDir();
    writeFileSync(join(dir, "something.txt"), "x");
    const r = await cli(["init", "--case", dir]);
    expect(r.code).toBe(1);
    expect(r.err.join()).toMatch(/not empty/);
    expect((await cli(["init", "--case", tempDir()])).code).toBe(0);
  });

  it("refuses an unknown time zone", async () => {
    expect((await cli(["init", "--case", join(tempDir(), "c"), "--tz", "Mars/Olympus"])).code).toBe(1);
  });

  it("every command needs --case; bad usage exits 1; help exits 0", async () => {
    for (const cmd of ["init", "extract", "discover", "transform", "load", "supersede", "run"]) {
      const r = await cli([cmd]);
      expect(r.code, cmd).toBe(1);
      expect(r.err.join(), cmd).toMatch(/needs --case|wrong number/);
    }
    expect((await cli(["frobnicate", "--case", "x"])).code).toBe(1);
    expect((await cli(["load", "--case", tempDir(), "--allow-model"])).code).toBe(1);
    expect((await cli(["--help"])).code).toBe(0);
  });

  it("the tool version matches package.json", () => {
    expect(TOOL_VERSION).toBe(JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")).version);
  });
});
