import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { adapterFor } from "../sources/registry.js";
import { openCase, saveCase } from "./case.js";
import { Refusal } from "./errors.js";
import { listDirs } from "./fsx.js";

/** Resolves a full digest or a unique prefix (at least 12 hex) among a source's raw batches. */
function resolveDigest(dir: string, source: string, d: string): string {
  if (!/^[0-9a-f]{12,64}$/.test(d)) throw new Refusal(`not an input digest: ${d}`);
  const matches = listDirs(join(dir, "raw", source)).filter((x) => x.startsWith(d));
  if (matches.length === 0) throw new Refusal(`no raw batch ${source}/${d}`);
  if (matches.length > 1) throw new Refusal(`digest prefix ${d} matches more than one raw batch of ${source}`);
  return matches[0]!;
}

/** Records in case.json that a later export replaces an earlier one, so load reads only the newer. */
export function supersede(caseDir: string, source: string, oldDigest: string, newDigest: string): { recorded: boolean } {
  const dir = resolve(caseDir);
  const cfg = openCase(dir);
  if (!adapterFor(source) || !existsSync(join(dir, "raw", source))) throw new Refusal(`no raw batches for source ${source}`);
  const oldD = resolveDigest(dir, source, oldDigest);
  const newD = resolveDigest(dir, source, newDigest);
  if (oldD === newD) throw new Refusal("an export cannot supersede itself");
  if (cfg.supersedes.some((s) => s.source === source && s.old === oldD && s.new === newD)) return { recorded: false };
  if (cfg.supersedes.some((s) => s.source === source && s.old === newD)) throw new Refusal(`${source}/${newD.slice(0, 12)} is itself superseded`);
  cfg.supersedes.push({ source, old: oldD, new: newD });
  cfg.supersedes.sort((a, b) => (`${a.source}/${a.old}` < `${b.source}/${b.old}` ? -1 : 1));
  saveCase(dir, cfg);
  return { recorded: true };
}
