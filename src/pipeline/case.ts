import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { z } from "zod";
import { TOOL_VERSION } from "../version.js";
import { Refusal } from "./errors.js";
import { writeFileAtomically } from "./fsx.js";
import { stablePretty } from "./json.js";
import { isValidTimeZone } from "./tz.js";

export const DEFAULT_TIME_ZONE = "Pacific/Auckland";

const caseSchema = z.object({
  schema: z.literal("case@1"),
  toolVersion: z.string(),
  timeZone: z.string(),
  supersedes: z.array(z.object({ source: z.string(), old: z.string(), new: z.string() })),
});
export type CaseConfig = z.infer<typeof caseSchema>;

export const CASE_FOLDERS = ["raw", "prepared", "lineage", "out", "log"] as const;

/** The nearest folder at or above `dir` that holds `.git` (a work tree root), or null. */
export function gitWorkTreeAbove(dir: string): string | null {
  let d = resolve(dir);
  for (;;) {
    if (existsSync(join(d, ".git"))) return d;
    const up = dirname(d);
    if (up === d) return null;
    d = up;
  }
}

export function initCase(dir: string, timeZone: string): CaseConfig {
  const abs = resolve(dir);
  if (!isValidTimeZone(timeZone)) throw new Refusal(`unknown time zone: ${timeZone}`);
  const git = gitWorkTreeAbove(abs);
  if (git) throw new Refusal(`case folder is inside a git work tree (${git}); client data must stay out of repositories`);
  if (existsSync(abs)) {
    if (!statSync(abs).isDirectory()) throw new Refusal(`case path exists and is not a folder: ${abs}`);
    if (readdirSync(abs).length > 0) throw new Refusal(`case folder exists and is not empty: ${abs}`);
  }
  mkdirSync(abs, { recursive: true });
  for (const f of CASE_FOLDERS) mkdirSync(join(abs, f));
  const cfg: CaseConfig = { schema: "case@1", toolVersion: TOOL_VERSION, timeZone, supersedes: [] };
  writeFileAtomically(join(abs, "case.json"), stablePretty(cfg));
  return cfg;
}

export function openCase(dir: string): CaseConfig {
  const p = join(resolve(dir), "case.json");
  if (!existsSync(p)) throw new Refusal(`not a case folder (no case.json): ${resolve(dir)}; run init first`);
  const parsed = caseSchema.safeParse(JSON.parse(readFileSync(p, "utf8")));
  if (!parsed.success) throw new Refusal(`case.json is not a valid case@1 file`);
  return parsed.data;
}

export function saveCase(dir: string, cfg: CaseConfig): void {
  writeFileAtomically(join(resolve(dir), "case.json"), stablePretty(cfg));
}
