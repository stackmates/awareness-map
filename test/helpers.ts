import { mkdtempSync, readdirSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { main } from "../src/cli/main.js";
import { fixedClock } from "../src/pipeline/clock.js";
import type { Context } from "../src/pipeline/context.js";
import { sha256 } from "../src/pipeline/hash.js";

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const FIXTURE = join(ROOT, "fixtures", "synthetic-agency");
export const SOURCES_DIR = join(FIXTURE, "sources");
export const EXPECTED_DIR = join(FIXTURE, "expected");
export const SOURCE_IDS = ["meta-ads-csv", "google-ads-csv", "media-plan-xlsx", "ledger-csv", "activity-log-csv"] as const;
export const FIXED_TIME = "2026-11-29T00:00:00.000Z";

/** A temporary folder outside any git work tree (the OS temp dir). */
export function tempDir(prefix = "am-"): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

export function testContext(lines: string[] = []): Context {
  return { clock: fixedClock(FIXED_TIME), toolVersion: "0.1.0", gitRevision: "test", out: (l) => lines.push(l) };
}

export async function cli(args: string[], ctx: Context = testContext()): Promise<{ code: number; out: string[]; err: string[] }> {
  const out: string[] = [];
  const err: string[] = [];
  const c: Context = { ...ctx, out: (l) => out.push(l) };
  const code = await main(args, c, (l) => err.push(l));
  return { code, out, err };
}

/** init, extract the five synthetic sources, run (transform + load). Returns the case folder. */
export async function runFixturePipeline(caseDir?: string): Promise<string> {
  const dir = caseDir ?? join(tempDir(), "case");
  const steps: string[][] = [["init", "--case", dir], ...SOURCE_IDS.map((s) => ["extract", "--case", dir, s, join(SOURCES_DIR, s)]), ["run", "--case", dir]];
  for (const s of steps) {
    const r = await cli(s);
    if (r.code !== 0) throw new Error(`${s.join(" ")} exited ${r.code}: ${r.err.join("\n")}`);
  }
  return dir;
}

export function readJson<T = unknown>(path: string): T {
  return JSON.parse(readFileSync(path, "utf8")) as T;
}

export function expected<T = unknown>(...parts: string[]): T {
  return readJson<T>(join(EXPECTED_DIR, ...parts));
}

/** relative path -> sha256 of every file under `dir` (recursive). */
export function hashTree(dir: string, base = dir): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of readdirSync(dir).sort()) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) Object.assign(out, hashTree(p, base));
    else out[relative(base, p)] = sha256(readFileSync(p));
  }
  return out;
}

/** Minimal CSV reader for test assertions (the tool's own exports). */
export function readCsv(path: string): Record<string, string>[] {
  const text = readFileSync(path, "utf8");
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (q) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') q = false;
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += ch;
  }
  const [header, ...data] = rows;
  return data.map((r) => Object.fromEntries(header!.map((h, i) => [h, r[i] ?? ""])));
}
