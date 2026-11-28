import { copyFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CANONICAL_TABLES } from "../src/pipeline/canonical.js";
import { cli, expected, FIXTURE, readCsv, readJson, runFixturePipeline, SOURCES_DIR, tempDir } from "./helpers.js";

type Row = Record<string, unknown>;
/** CSV text values compared with the generator's typed rows. */
const asText = (rows: Row[]): Record<string, string>[] =>
  rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v === null ? "" : k === "conversions" ? Number(v).toFixed(1) : String(v)])));
const withoutPrepared = (rows: Record<string, string>[]) => rows.map(({ prepared_id: _p, ...rest }) => rest);

describe("load", () => {
  it("loads the six canonical tables the generator intends, keyed and sorted, from prepared batches only", async () => {
    const dir = await runFixturePipeline();
    for (const t of CANONICAL_TABLES) {
      const got = withoutPrepared(readCsv(join(dir, "out", "canonical", `${t}.csv`)));
      const want = asText(expected<Row[]>("canonical", `${t}.json`));
      expect(got.map((r) => Object.fromEntries(Object.entries(r).sort()))).toEqual(want.map((r) => Object.fromEntries(Object.entries(r).sort())));
    }
    const summary = readFileSync(join(dir, "out", "load-summary.md"), "utf8");
    expect(summary).toMatch(/\| google-ads-csv \| currency-nzd \| Cost \| 1 \|/);
    expect(summary).toMatch(/\| ledger-csv \| amount-format \| Amount \| 1 \|/);
    for (const c of expected<{ unmatchedClients: string[] }>("load.json").unmatchedClients) expect(summary).toContain(`- ${c}`);
    expect(readFileSync(join(dir, "out", "run-note.md"), "utf8")).toMatch(/^# Run note/);
  });

  it("aliases.yaml merges spellings the engineer names; nothing is merged by guess", async () => {
    const dir = await runFixturePipeline();
    copyFileSync(join(FIXTURE, "aliases.yaml"), join(dir, "aliases.yaml"));
    expect((await cli(["load", "--case", dir])).code).toBe(0);
    const client = withoutPrepared(readCsv(join(dir, "out", "canonical", "client.csv")));
    expect(client).toEqual(asText(expected<Row[]>("canonical-with-aliases", "client.json")).map((r) => ({ client_key: r.client_key!, name: r.name!, source_record_id: r.source_record_id! })));
    const plan = withoutPrepared(readCsv(join(dir, "out", "canonical", "plan_line.csv")));
    expect(plan.map((r) => r.client_key)).toEqual(expected<Row[]>("canonical-with-aliases", "plan_line.json").map((r) => r.client_key));
    expect(readFileSync(join(dir, "out", "load-summary.md"), "utf8")).toMatch(/Every client is named by more than one source/);
  });

  it("refuses when two current prepared batches of one source give the same key, and supersede resolves it", async () => {
    const dir = await runFixturePipeline();
    const original = join(SOURCES_DIR, "ledger-csv", "ledger.csv");
    const later = join(tempDir(), "ledger.csv");
    writeFileSync(later, readFileSync(original, "utf8") + "1/03/2026,Tuatara Tool Hire,Retainer,\"1,000.00\",\n");
    const ex = await cli(["extract", "--case", dir, "ledger-csv", later]);
    expect(ex.code).toBe(0);
    const newDigest = /raw\/ledger-csv\/([0-9a-f]{64})/.exec(ex.out.join())![1]!;
    const oldDigest = expected<{ inputDigest: string }>("ledger-csv", "input.json").inputDigest;

    const refused = await cli(["run", "--case", dir]);
    expect(refused.code).toBe(1);
    expect(refused.err.join()).toMatch(/prepared batches ledger-csv\/[0-9a-f]{16} and ledger-csv\/[0-9a-f]{16} both give invoice_line .*supersede/);

    expect((await cli(["supersede", "--case", dir, "ledger-csv", oldDigest, newDigest])).code).toBe(0);
    expect((await cli(["supersede", "--case", dir, "ledger-csv", oldDigest, newDigest])).out.join()).toMatch(/already recorded/);
    expect(readJson<{ supersedes: unknown[] }>(join(dir, "case.json")).supersedes).toEqual([{ source: "ledger-csv", old: oldDigest, new: newDigest }]);
    expect((await cli(["load", "--case", dir])).code).toBe(0);
    const lines = readCsv(join(dir, "out", "canonical", "invoice_line.csv"));
    expect(lines).toHaveLength(12);
    expect(new Set(lines.map((l) => l.source_record_id!.split(":")[1]))).toEqual(new Set([newDigest.slice(0, 12)]));
    expect(readFileSync(join(dir, "out", "load-summary.md"), "utf8")).toMatch(/Superseded exports/);

    expect((await cli(["supersede", "--case", dir, "ledger-csv", newDigest, newDigest])).code).toBe(1);
    expect((await cli(["supersede", "--case", dir, "ledger-csv", "0".repeat(64), newDigest])).code).toBe(1);
  });

  it("refuses to load a raw batch that has no prepared batch yet, and a prepared batch that changed", async () => {
    const dir = join(tempDir(), "case");
    await cli(["init", "--case", dir]);
    await cli(["extract", "--case", dir, "ledger-csv", join(SOURCES_DIR, "ledger-csv")]);
    const r = await cli(["load", "--case", dir]);
    expect(r.code).toBe(1);
    expect(r.err.join()).toMatch(/run transform first/);

    expect((await cli(["transform", "--case", dir])).code).toBe(0);
    const { chmodSync, readdirSync } = await import("node:fs");
    const pdir = join(dir, "prepared", "ledger-csv", readdirSync(join(dir, "prepared", "ledger-csv"))[0]!);
    chmodSync(join(pdir, "records.jsonl"), 0o644);
    writeFileSync(join(pdir, "records.jsonl"), "{}\n");
    const changed = await cli(["load", "--case", dir]);
    expect(changed.code).toBe(1);
    expect(changed.err.join()).toMatch(/prepared records changed/);
  });

  it("writes a load lineage pair", async () => {
    const dir = await runFixturePipeline();
    const { readdirSync } = await import("node:fs");
    const f = readdirSync(join(dir, "lineage")).find((n) => n.startsWith("load-"))!;
    const events = readJson<{ eventType: string; inputs: unknown[]; outputs: unknown[] }[]>(join(dir, "lineage", f));
    expect(events.map((e) => e.eventType)).toEqual(["START", "COMPLETE"]);
    expect(events[0]!.inputs).toHaveLength(5);
    expect(events[1]!.outputs).toHaveLength(6);
  });
});
