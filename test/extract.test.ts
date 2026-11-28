import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { inputDigest, sha256 } from "../src/pipeline/hash.js";
import { cli, expected, hashTree, readJson, SOURCE_IDS, SOURCES_DIR, tempDir } from "./helpers.js";

async function newCase(): Promise<string> {
  const dir = join(tempDir(), "case");
  expect((await cli(["init", "--case", dir])).code).toBe(0);
  return dir;
}

describe("extract (Acceptance 1)", () => {
  it("lands every synthetic source as-is in raw/<source>/<inputDigest>/ with a manifest", async () => {
    const dir = await newCase();
    for (const s of SOURCE_IDS) {
      const r = await cli(["extract", "--case", dir, s, join(SOURCES_DIR, s)]);
      expect(r.code, r.err.join("\n")).toBe(0);
      const input = expected<{ inputDigest: string; files: { name: string; sha256: string; bytes: number }[] }>(s, "input.json");
      const batch = join(dir, "raw", s, input.inputDigest);
      const manifest = readJson<Record<string, unknown>>(join(batch, "manifest.json"));
      expect(manifest).toEqual({ schema: "raw-manifest@1", source: s, inputDigest: input.inputDigest, files: input.files, acceptedBy: `${s}@1.0.0` });
      // No absolute path and no time in the manifest.
      expect(JSON.stringify(manifest)).not.toContain(SOURCES_DIR);
      expect(JSON.stringify(manifest)).not.toMatch(/\d{4}-\d{2}-\d{2}T/);
      for (const f of input.files) {
        const landed = join(batch, "files", f.name);
        expect(readFileSync(landed).equals(readFileSync(join(SOURCES_DIR, s, f.name)))).toBe(true);
        expect(statSync(landed).mode & 0o777).toBe(0o444);
      }
      expect(statSync(join(batch, "manifest.json")).mode & 0o777).toBe(0o444);
    }
    const log = readFileSync(join(dir, "log", "extract.jsonl"), "utf8").trim().split("\n");
    expect(log).toHaveLength(SOURCE_IDS.length);
    expect(JSON.parse(log[0]!).path).toContain(SOURCES_DIR); // absolute paths and times go to the log only
  });

  it("computes inputDigest as sha256 over sorted `<sha256> <name>` lines", async () => {
    const dir = await newCase();
    const src = join(tempDir(), "two");
    mkdirSync(join(src, "sub"), { recursive: true });
    writeFileSync(join(src, "b.txt"), "second\n");
    writeFileSync(join(src, "sub", "a.txt"), "first\n");
    const r = await cli(["extract", "--case", dir, "generic", src]);
    expect(r.code).toBe(0);
    const want = sha256(`${sha256("second\n")} b.txt\n${sha256("first\n")} sub/a.txt\n`);
    expect(want).toBe(inputDigest([{ name: "sub/a.txt", sha256: sha256("first\n") }, { name: "b.txt", sha256: sha256("second\n") }]));
    expect(existsSync(join(dir, "raw", "generic", want, "files", "sub", "a.txt"))).toBe(true);
  });

  it("re-extracting the same bytes is a no-op that exits 0 and says so; a changed export is a new batch", async () => {
    const dir = await newCase();
    const path = join(SOURCES_DIR, "ledger-csv", "ledger.csv");
    expect((await cli(["extract", "--case", dir, "ledger-csv", path])).code).toBe(0);
    const before = hashTree(join(dir, "raw"));
    const again = await cli(["extract", "--case", dir, "ledger-csv", path]);
    expect(again.code).toBe(0);
    expect(again.out.join("\n")).toMatch(/already landed/);
    expect(hashTree(join(dir, "raw"))).toEqual(before);

    const changed = join(tempDir(), "ledger.csv");
    writeFileSync(changed, readFileSync(path, "utf8") + "1/03/2026,Tuatara Tool Hire,Retainer,\"1,000.00\",\n");
    expect((await cli(["extract", "--case", dir, "ledger-csv", changed])).code).toBe(0);
    const batches = Object.keys(hashTree(join(dir, "raw", "ledger-csv"))).filter((p) => p.endsWith("manifest.json"));
    expect(batches).toHaveLength(2);
    // The first batch is untouched.
    for (const [p, h] of Object.entries(before)) expect(hashTree(join(dir, "raw"))[p]).toBe(h);
  });

  it("refuses (exit 1) when the named adapter does not accept the input, and prints its reason", async () => {
    const dir = await newCase();
    const r = await cli(["extract", "--case", dir, "ledger-csv", join(SOURCES_DIR, "meta-ads-csv")]);
    expect(r.code).toBe(1);
    expect(r.err.join("\n")).toMatch(/ledger-csv does not accept this input: .*ledger header/);
    expect(existsSync(join(dir, "raw", "ledger-csv"))).toBe(false);
  });

  it("refuses symlinks, oversize input, bad source ids and unknown adapters", async () => {
    const dir = await newCase();
    const src = join(tempDir(), "links");
    mkdirSync(src);
    writeFileSync(join(src, "real.csv"), "a,b\n1,2\n");
    symlinkSync(join(src, "real.csv"), join(src, "link.csv"));
    expect((await cli(["extract", "--case", dir, "generic", src])).code).toBe(1);
    expect((await cli(["extract", "--case", dir, "generic", join(src, "link.csv")])).code).toBe(1);

    const big = join(tempDir(), "big.bin");
    writeFileSync(big, Buffer.alloc(2 * 1024 * 1024));
    const over = await cli(["extract", "--case", dir, "generic", big, "--max-mb", "1"]);
    expect(over.code).toBe(1);
    expect(over.err.join()).toMatch(/over the 1 MB limit/);
    expect((await cli(["extract", "--case", dir, "generic", big, "--max-mb", "3"])).code).toBe(0);

    expect((await cli(["extract", "--case", dir, "Bad_Id", big])).code).toBe(1);
    expect((await cli(["extract", "--case", dir, "no-such-adapter", big])).code).toBe(1);
  });

  it("never changes raw afterwards: transform re-hashes raw and refuses (exit 1, naming the file) when it changed", async () => {
    const dir = await newCase();
    expect((await cli(["extract", "--case", dir, "ledger-csv", join(SOURCES_DIR, "ledger-csv")])).code).toBe(0);
    const before = hashTree(join(dir, "raw"));
    expect((await cli(["run", "--case", dir])).code).toBe(0);
    expect(hashTree(join(dir, "raw"))).toEqual(before); // transform and load leave raw as landed

    const digest = expected<{ inputDigest: string }>("ledger-csv", "input.json").inputDigest;
    const file = join(dir, "raw", "ledger-csv", digest, "files", "ledger.csv");
    chmodSync(file, 0o644);
    writeFileSync(file, "tampered\n");
    rmPrepared(dir);
    const r = await cli(["transform", "--case", dir]);
    expect(r.code).toBe(1);
    expect(r.err.join()).toMatch(/raw file changed since it was landed: ledger-csv\/[0-9a-f]{12}\/ledger\.csv/);
  });

  it("commands refuse a folder that is not a case", async () => {
    const r = await cli(["extract", "--case", tempDir(), "generic", join(SOURCES_DIR, "ledger-csv")]);
    expect(r.code).toBe(1);
    expect(r.err.join()).toMatch(/not a case folder/);
  });
});

function rmPrepared(dir: string): void {
  rmSync(join(dir, "prepared"), { recursive: true, force: true });
  mkdirSync(join(dir, "prepared"));
}
