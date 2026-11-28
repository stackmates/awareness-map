import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { normaliseClientName } from "./canonical.js";
import { Refusal } from "./errors.js";

/**
 * The case's `aliases.yaml`: a list the engineer writes, one entry per spelling to map.
 *
 *   - from: Kauri Ridge Bakery Ltd.
 *     to: Kauri Ridge Bakery
 *
 * Only this subset of YAML is read (a list of from/to pairs, `#` comments, optional quotes).
 * Both sides are normalised; the result maps a normalised name to a client_key.
 */
export function readAliases(caseDir: string): Map<string, string> {
  const p = join(caseDir, "aliases.yaml");
  const map = new Map<string, string>();
  if (!existsSync(p)) return map;
  const lines = readFileSync(p, "utf8").split(/\r?\n/);
  let from: string | null = null;
  const unquote = (s: string): string => {
    const t = s.trim();
    if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) return t.slice(1, -1);
    return t;
  };
  lines.forEach((raw, i) => {
    const line = raw.replace(/\s+#.*$/, "").replace(/^#.*$/, "");
    if (line.trim() === "") return;
    const f = /^-\s+from:\s*(.+)$/.exec(line.trim());
    const t = /^to:\s*(.+)$/.exec(line.trim());
    if (f) {
      if (from !== null) throw new Refusal(`aliases.yaml line ${i + 1}: entry without "to"`);
      from = unquote(f[1]!);
    } else if (t) {
      if (from === null) throw new Refusal(`aliases.yaml line ${i + 1}: "to" without "from"`);
      map.set(normaliseClientName(from), normaliseClientName(unquote(t[1]!)));
      from = null;
    } else throw new Refusal(`aliases.yaml line ${i + 1}: expected "- from: <name>" or "to: <name>"`);
  });
  if (from !== null) throw new Refusal(`aliases.yaml: last entry has no "to"`);
  return map;
}

export function aliasesDigestText(map: Map<string, string>): string {
  return [...map.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([a, b]) => `${a}\t${b}\n`).join("");
}
