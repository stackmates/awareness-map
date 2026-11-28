import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "vitest";
import { DEFAULT_TIME_ZONE } from "../src/pipeline/case.js";
import { HEAD_BYTES, type RawManifest } from "../src/pipeline/extract.js";
import { prepareBatch } from "../src/pipeline/transform.js";
import type { SourceAdapter } from "../src/sources/types.js";
import { expected, SOURCE_IDS, SOURCES_DIR } from "./helpers.js";

/** Grades an adapter against the generator's answer key in fixtures/synthetic-agency/expected/<source>/. */
export function gradeAgainstExpected(adapter: SourceAdapter<any>): void {
  const id = adapter.id;
  const input = expected<{ inputDigest: string; files: { name: string; sha256: string; bytes: number }[] }>(id, "input.json");
  const raw: RawManifest = { schema: "raw-manifest@1", source: id, inputDigest: input.inputDigest, files: input.files, acceptedBy: `${id}@${adapter.version}` };
  const batch = prepareBatch(adapter, raw, (name) => new Uint8Array(readFileSync(join(SOURCES_DIR, id, name))), DEFAULT_TIME_ZONE);

  expect(batch.records.map((r) => ({ recordId: r.recordId, pointer: r.pointer, table: r.table, row: r.row }))).toEqual(expected(id, "rows.json"));
  expect(batch.quarantine.map((q) => ({ recordId: q.recordId, rule: q.rule, field: q.field }))).toEqual(expected(id, "quarantine.json"));
  expect(batch.manifest.dropped).toEqual(expected(id, "drops.json"));
  expect(batch.manifest.duplicates).toEqual(expected(id, "duplicates.json"));
  expect(batch.manifest.counts).toEqual(expected(id, "counts.json"));
  // Reasons name the rule and field, never the raw value.
  for (const q of batch.quarantine) expect(q.reason).not.toMatch(/TBC|US\$/);
}

/** detect accepts this source's fixture and refuses every other source's fixture. */
export function checkDetect(adapter: SourceAdapter<any>): void {
  const head = (s: string) => {
    const input = expected<{ files: { name: string }[] }>(s, "input.json");
    return input.files.map((f) => ({ name: f.name, head: new Uint8Array(readFileSync(join(SOURCES_DIR, s, f.name)).subarray(0, HEAD_BYTES)) }));
  };
  expect(adapter.detect(head(adapter.id))).toEqual({ ok: true });
  for (const other of SOURCE_IDS.filter((s) => s !== adapter.id)) {
    const r = adapter.detect(head(other));
    expect(r.ok, `${adapter.id} should refuse ${other}`).toBe(false);
  }
}
