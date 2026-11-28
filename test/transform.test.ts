import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { preparedId, sha256 } from "../src/pipeline/hash.js";
import { prepareBatch, transform } from "../src/pipeline/transform.js";
import { localToUtc } from "../src/pipeline/tz.js";
import { writeFolderAtomically } from "../src/pipeline/fsx.js";
import { adapter as ledger } from "../src/sources/ledger-csv/adapter.js";
import { adapter as activity } from "../src/sources/activity-log-csv/adapter.js";
import { adapterFor } from "../src/sources/registry.js";
import { cli, expected, FIXED_TIME, readJson, SOURCE_IDS, SOURCES_DIR, tempDir, testContext } from "./helpers.js";

async function caseWith(sources: readonly string[]): Promise<string> {
  const dir = join(tempDir(), "case");
  expect((await cli(["init", "--case", dir])).code).toBe(0);
  for (const s of sources) expect((await cli(["extract", "--case", dir, s, join(SOURCES_DIR, s)])).code).toBe(0);
  return dir;
}

describe("transform (Acceptance 1a)", () => {
  it("writes a prepared batch per source with records, quarantine and manifest as the contract states", async () => {
    const dir = await caseWith(SOURCE_IDS);
    const r = await cli(["transform", "--case", dir]);
    expect(r.code, r.err.join()).toBe(0);
    for (const s of SOURCE_IDS) {
      const digest = expected<{ inputDigest: string }>(s, "input.json").inputDigest;
      const pid = preparedId(digest, s, "1.0.0");
      expect(pid).toBe(sha256(`${digest}\n${s}@1.0.0`).slice(0, 16));
      const pdir = join(dir, "prepared", s, pid);
      expect(readdirSync(pdir).sort()).toEqual(["manifest.json", "quarantine.jsonl", "records.jsonl"]);
      const m = readJson<Record<string, unknown>>(join(pdir, "manifest.json"));
      expect(Object.keys(m).sort()).toEqual(["adapter", "counts", "dropped", "duplicates", "inputDigest", "preparedId", "quarantineSha256", "recordsSha256", "schema", "source"]);
      expect(m).toMatchObject({ schema: "prepared-manifest@1", preparedId: pid, source: s, adapter: `${s}@1.0.0`, inputDigest: digest, counts: expected(s, "counts.json") });
      const recordsText = readFileSync(join(pdir, "records.jsonl"), "utf8");
      const quarantineText = readFileSync(join(pdir, "quarantine.jsonl"), "utf8");
      expect(m.recordsSha256).toBe(sha256(recordsText));
      expect(m.quarantineSha256).toBe(sha256(quarantineText));
      const lines = recordsText.split("\n").filter(Boolean);
      const recs = lines.map((l) => JSON.parse(l) as { recordId: string; row: Record<string, unknown> });
      // sorted by recordId; keys in sorted order; strings NFC; money as integers; timestamps UTC with Z
      expect(recs.map((x) => x.recordId)).toEqual([...recs.map((x) => x.recordId)].sort());
      for (const l of lines) {
        const keyOrder = (o: Record<string, unknown>): boolean => {
          const ks = Object.keys(o);
          return ks.join() === [...ks].sort().join() && ks.every((k) => !o[k] || typeof o[k] !== "object" || keyOrder(o[k] as Record<string, unknown>));
        };
        expect(keyOrder(JSON.parse(l))).toBe(true);
        expect(l).toBe(l.normalize("NFC"));
      }
      for (const x of recs) {
        for (const [k, v] of Object.entries(x.row)) {
          if (k.endsWith("_cents")) expect(Number.isInteger(v)).toBe(true);
          if (k === "at") expect(v).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
        }
      }
      const q = quarantineText.split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, string>);
      expect(q.map((x) => ({ recordId: x.recordId, rule: x.rule, field: x.field }))).toEqual(expected(s, "quarantine.json"));
      for (const x of q) expect(Object.keys(x).sort()).toEqual(["field", "reason", "recordId", "rule"]);
      // Prepared files are immutable once written.
      expect(statSync(join(pdir, "records.jsonl")).mode & 0o777).toBe(0o444);
    }
  });

  it("writes an OpenLineage-shaped START and COMPLETE pair with a deterministic runId and the clock port's time", async () => {
    const dir = await caseWith(["ledger-csv"]);
    expect((await cli(["transform", "--case", dir])).code).toBe(0);
    const digest = expected<{ inputDigest: string }>("ledger-csv", "input.json").inputDigest;
    const pid = preparedId(digest, "ledger-csv", "1.0.0");
    const events = readJson<Record<string, any>[]>(join(dir, "lineage", `transform-${pid}.json`));
    expect(events.map((e) => e.eventType)).toEqual(["START", "COMPLETE"]);
    for (const e of events) {
      expect(e.eventTime).toBe(FIXED_TIME);
      expect(e.job).toEqual({ namespace: "awareness-map", name: "transform.ledger-csv" });
      expect(e.run.runId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
      expect(e.run.facets.tool).toEqual({ name: "awareness-map", version: "0.1.0", gitRevision: "test" });
      expect(e.inputs).toEqual([{ namespace: "awareness-map-case", name: `raw/ledger-csv/${digest}`, facets: { digest: { sha256: digest } } }]);
    }
    expect(events[0]!.run.runId).toBe(events[1]!.run.runId);
    expect(events[1]!.outputs[0].name).toBe(`prepared/ledger-csv/${pid}`);
  });

  it("is a no-op when the prepared batch exists; a new adapter version makes a new batch from the same raw", async () => {
    const dir = await caseWith(["ledger-csv"]);
    expect((await cli(["transform", "--case", dir])).code).toBe(0);
    const again = await cli(["transform", "--case", dir, "ledger-csv"]);
    expect(again.code).toBe(0);
    expect(again.out.join()).toMatch(/up to date/);

    const bumped = { ...ledger, version: "1.0.1" };
    const outcomes = transform(testContext(), dir, "ledger-csv", (id) => (id === "ledger-csv" ? bumped : adapterFor(id)));
    expect(outcomes[0]!.status).toBe("prepared");
    expect(readdirSync(join(dir, "prepared", "ledger-csv"))).toHaveLength(2);
    expect(readdirSync(join(dir, "raw", "ledger-csv"))).toHaveLength(1); // raw is not re-landed
  });

  it("quarantines both records of a conflicting duplicate and keeps an exact duplicate once", () => {
    const csv = "Date,Client,Type,Amount,Paid\n1/02/2026,A,Retainer,10.00,\n1/02/2026,A,Retainer,10.00,\n";
    const raw = { schema: "raw-manifest@1" as const, source: "ledger-csv", inputDigest: "a".repeat(64), files: [{ name: "l.csv", sha256: "x", bytes: 0 }], acceptedBy: "ledger-csv@1.0.0" };
    const b = prepareBatch(ledger, raw, () => new TextEncoder().encode(csv), "Pacific/Auckland");
    expect(b.manifest.counts).toEqual({ read: 2, prepared: 1, quarantined: 0, dropped: 0, duplicates: 1 });
    expect(b.manifest.duplicates).toEqual([`ledger-csv:aaaaaaaaaaaa:l.csv:3`]);

    // Two spend rows with the same campaign and day but different amounts.
    const meta = adapterFor("meta-ads-csv")!;
    const mcsv = "Campaign name,Campaign ID,Day,Amount spent (NZD),Impressions,Link clicks,Results\nA | x,1,2026-02-01,1.00,1,1,0\nA | x,1,2026-02-01,2.00,1,1,0\n";
    const mb = prepareBatch(meta, { ...raw, source: "meta-ads-csv", files: [{ name: "m.csv", sha256: "x", bytes: 0 }] }, () => new TextEncoder().encode(mcsv), "Pacific/Auckland");
    expect(mb.records).toHaveLength(0);
    expect(mb.quarantine.map((q) => q.rule)).toEqual(["conflicting-duplicate", "conflicting-duplicate"]);
  });

  it("quarantines a local time skipped or repeated by a clock change instead of guessing", () => {
    expect(localToUtc("2026-02-03T09:05:00", "Pacific/Auckland")).toEqual({ ok: true, utc: "2026-02-02T20:05:00Z" });
    expect(localToUtc("2026-09-27T02:30:00", "Pacific/Auckland")).toEqual({ ok: false, reason: "nonexistent-local-time" });
    expect(localToUtc("2026-04-05T02:30:00", "Pacific/Auckland")).toEqual({ ok: false, reason: "ambiguous-local-time" });
    const csv = "Task,Campaign,Status,Changed at,Changed by\nBrief,C,Done,27/09/2026 02:30,Ana W.\n";
    const raw = { schema: "raw-manifest@1" as const, source: "activity-log-csv", inputDigest: "b".repeat(64), files: [{ name: "a.csv", sha256: "x", bytes: 0 }], acceptedBy: "" };
    const b = prepareBatch(activity, raw, () => new TextEncoder().encode(csv), "Pacific/Auckland");
    expect(b.quarantine).toMatchObject([{ rule: "nonexistent-local-time", field: "at" }]);
  });

  it("a failure leaves nothing half-written and writes a lineage FAIL event", async () => {
    const dir = await caseWith(["ledger-csv"]);
    const broken = { ...ledger, transform: () => { throw new Error("boom"); } };
    expect(() => transform(testContext(), dir, "ledger-csv", (id) => (id === "ledger-csv" ? broken : adapterFor(id)))).toThrow("boom");
    expect(readdirSync(join(dir, "prepared"))).toEqual([]);
    const pid = preparedId(expected<{ inputDigest: string }>("ledger-csv", "input.json").inputDigest, "ledger-csv", "1.0.0");
    const events = readJson<{ eventType: string }[]>(join(dir, "lineage", `transform-${pid}.json`));
    expect(events.map((e) => e.eventType)).toEqual(["START", "FAIL"]);

    const target = join(tempDir(), "t");
    expect(() => writeFolderAtomically(target, "x", (tmp) => writeFileSync(join(tmp, "f"), "1"), () => { throw new Error("verify failed"); })).toThrow();
    expect(existsSync(target)).toBe(false);
    expect(existsSync(`${target}.tmp-x`)).toBe(false);
    mkdirSync(target);
  });

  it("an unexpected internal fault exits 2", async () => {
    const dir = await caseWith(["ledger-csv"]);
    const digest = expected<{ inputDigest: string }>("ledger-csv", "input.json").inputDigest;
    const manifest = join(dir, "raw", "ledger-csv", digest, "manifest.json");
    const { chmodSync } = await import("node:fs");
    chmodSync(manifest, 0o644);
    writeFileSync(manifest, "{not json");
    expect((await cli(["transform", "--case", dir])).code).toBe(2);
  });
});
