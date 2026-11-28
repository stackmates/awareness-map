import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { CANONICAL_TABLES } from "../src/pipeline/canonical.js";
import { sha256 } from "../src/pipeline/hash.js";
import { decodeText, parseCsv } from "../src/sources/shared/csv.js";
import { readXlsx } from "../src/sources/shared/xlsx.js";
import { readCsv, readJson, runFixturePipeline } from "./helpers.js";

interface RawManifest {
  inputDigest: string;
  files: { name: string; sha256: string }[];
}

describe("trace (Acceptance 11, slice 1)", () => {
  let dir: string;
  beforeAll(async () => {
    dir = await runFixturePipeline();
  });

  it("every canonical row traces through its prepared record to a raw line or cell whose hash matches the raw manifest", () => {
    let traced = 0;
    for (const table of CANONICAL_TABLES) {
      const rows = readCsv(join(dir, "out", "canonical", `${table}.csv`));
      expect(rows.length, table).toBeGreaterThan(0);
      for (const row of rows) {
        const rid = row.source_record_id!;
        const pid = row.prepared_id!;
        const m = /^([a-z0-9-]+):([0-9a-f]{12}):(.+)$/.exec(rid);
        expect(m, rid).not.toBeNull();
        const [, source, digest12, pointer] = m!;
        // 1. resolves to a prepared record in the named prepared batch
        const pdir = join(dir, "prepared", source!, pid);
        const manifest = readJson<{ inputDigest: string }>(join(pdir, "manifest.json"));
        expect(manifest.inputDigest.slice(0, 12)).toBe(digest12);
        const records = readFileSync(join(pdir, "records.jsonl"), "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l) as { recordId: string; pointer: string });
        const rec = records.find((r) => r.recordId === rid);
        expect(rec, `${table}: ${rid} not in prepared ${pid}`).toBeDefined();
        expect(rec!.pointer).toBe(pointer);
        // 2. its pointer names a raw file whose hash matches the raw manifest
        const rawDir = join(dir, "raw", source!, manifest.inputDigest);
        const raw = readJson<RawManifest>(join(rawDir, "manifest.json"));
        const csv = /^(.+):(\d+)$/.exec(pointer!);
        const xlsx = /^(.+)#(.+)!(\d+)$/.exec(pointer!);
        const fileName = xlsx ? xlsx[1]! : csv![1]!;
        const entry = raw.files.find((f) => f.name === fileName);
        expect(entry, `${pointer} names no raw file`).toBeDefined();
        const bytes = readFileSync(join(rawDir, "files", fileName));
        expect(sha256(bytes)).toBe(entry!.sha256);
        // 3. and to a line (CSV: a record starts on that physical line) or a cell row (XLSX: the sheet has cells on that row)
        if (xlsx) {
          const sheet = readXlsx(new Uint8Array(bytes)).find((s) => s.name === xlsx[2]);
          expect(sheet, pointer).toBeDefined();
          expect(sheet!.rows.get(Number(xlsx[3]))?.size ?? 0, pointer).toBeGreaterThan(0);
        } else {
          const starts = new Set(parseCsv(decodeText(bytes)).map((r) => r.line));
          expect(starts.has(Number(csv![2])), pointer).toBe(true);
        }
        traced++;
      }
    }
    expect(traced).toBeGreaterThan(150);
  });
});
