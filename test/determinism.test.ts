import { readdirSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { blockNetwork, type NetworkBlock } from "./block-network.js";
import { cli, hashTree, runFixturePipeline, SOURCE_IDS, tempDir } from "./helpers.js";

/** The determinism set: raw/**, prepared/**, out/canonical/*.csv (and lineage/ in tests, where the clock is fixed). */
function determinismSet(dir: string): Record<string, string> {
  const set: Record<string, string> = {};
  for (const sub of ["raw", "prepared", "out/canonical", "lineage"]) {
    for (const [p, h] of Object.entries(hashTree(join(dir, sub)))) set[`${sub}/${p}`] = h;
  }
  return set;
}

describe("determinism and no network (Acceptance 2)", () => {
  let net: NetworkBlock;
  beforeAll(() => {
    net = blockNetwork();
  });
  afterAll(() => net.restore());

  it("the network block counts and refuses attempts", async () => {
    const before = net.attempts();
    expect(() => fetch("http://example.invalid")).toThrow(/network blocked/);
    expect(net.attempts()).toBe(before + 1);
  });

  it("two runs on fresh case folders with the same inputs give a byte-identical determinism set, with no network call", async () => {
    const start = net.attempts();
    const a = await runFixturePipeline(join(tempDir("am-det-a-"), "case"));
    const b = await runFixturePipeline(join(tempDir("am-det-b-"), "case"));
    for (const dir of [a, b]) for (const s of SOURCE_IDS) expect((await cli(["discover", "--case", dir, s])).code).toBe(0);
    expect(net.attempts() - start).toBe(0);

    const sa = determinismSet(a);
    const sb = determinismSet(b);
    expect(Object.keys(sa).length).toBeGreaterThan(30);
    expect(sa).toEqual(sb);
    expect(readdirSync(join(a, "out", "canonical")).sort()).toEqual(["campaign.csv", "client.csv", "invoice_line.csv", "plan_line.csv", "spend.csv", "workflow_event.csv"]);
  });
});
