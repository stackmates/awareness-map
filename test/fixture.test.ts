import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { makeFixture } from "../scripts/make-fixture.js";
import { FIXTURE, hashTree, ROOT, tempDir } from "./helpers.js";

/** Every relative module the file imports, followed transitively. */
function importGraph(entry: string, seen = new Set<string>()): Set<string> {
  if (seen.has(entry)) return seen;
  seen.add(entry);
  const text = readFileSync(entry, "utf8");
  for (const m of text.matchAll(/(?:import|export)\s[^"']*?from\s*["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)|import\s*["']([^"']+)["']/g)) {
    const spec = m[1] ?? m[2] ?? m[3]!;
    if (!spec.startsWith(".")) continue;
    const target = resolve(dirname(entry), spec).replace(/\.js$/, ".ts");
    importGraph(target, seen);
  }
  return seen;
}

describe("fixture generator", () => {
  it("does not import adapter or pipeline code, so adapters are graded against the generator's own truth", () => {
    const graph = [...importGraph(join(ROOT, "scripts", "make-fixture.ts"))];
    expect(graph.filter((p) => p.startsWith(join(ROOT, "src")))).toEqual([]);
    const text = readFileSync(join(ROOT, "scripts", "make-fixture.ts"), "utf8");
    expect(text).not.toMatch(/from\s+["'][^"']*src\//);
  });

  it("is reproducible: regenerating from the fixed seed gives the committed sources and answer key byte for byte", async () => {
    const out = join(tempDir(), "synthetic-agency");
    await makeFixture(out);
    expect(hashTree(out)).toEqual(hashTree(FIXTURE));
  });
});
