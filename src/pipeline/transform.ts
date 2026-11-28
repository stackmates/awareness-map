import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { z } from "zod";
import { adapterFor, GENERIC } from "../sources/registry.js";
import type { SourceAdapter } from "../sources/types.js";
import { TABLES, type CanonicalTable } from "./canonical.js";
import { openCase } from "./case.js";
import type { Context } from "./context.js";
import { Refusal } from "./errors.js";
import { readRawManifest, verifyRawBatch, type RawManifest } from "./extract.js";
import { listDirs, writeFolderAtomically, writeReadOnly } from "./fsx.js";
import { byString, preparedId, recordId, sha256 } from "./hash.js";
import { canonical, jsonl, stablePretty } from "./json.js";
import { LineageRun } from "./lineage.js";
import { localToUtc } from "./tz.js";

export interface PreparedRecord {
  recordId: string;
  pointer: string;
  preparedId: string;
  table: CanonicalTable;
  row: Record<string, unknown>;
}
export interface QuarantineRecord {
  recordId: string;
  rule: string;
  field: string;
  reason: string;
}

export const preparedManifestSchema = z.object({
  schema: z.literal("prepared-manifest@1"),
  preparedId: z.string(),
  source: z.string(),
  adapter: z.string(),
  inputDigest: z.string(),
  counts: z.object({ read: z.number(), prepared: z.number(), quarantined: z.number(), dropped: z.number(), duplicates: z.number() }),
  duplicates: z.array(z.string()),
  dropped: z.array(z.object({ recordId: z.string(), rule: z.string() })),
  recordsSha256: z.string(),
  quarantineSha256: z.string(),
});
export type PreparedManifest = z.infer<typeof preparedManifestSchema>;

export function readPreparedManifest(dir: string): PreparedManifest {
  const parsed = preparedManifestSchema.safeParse(JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")));
  if (!parsed.success) throw new Refusal(`prepared manifest is not valid: ${dir}`);
  return parsed.data;
}

export interface PreparedBatch {
  manifest: PreparedManifest;
  records: PreparedRecord[];
  quarantine: QuarantineRecord[];
}

/**
 * Applies one adapter version to one raw batch. Pure apart from reading raw bytes: no clock, no
 * randomness. Records keep the adapter's order for de-duplication (first seen is kept); outputs are
 * sorted by recordId.
 */
export function prepareBatch(adapter: SourceAdapter<any>, raw: RawManifest, readFile: (name: string) => Uint8Array, timeZone: string): PreparedBatch {
  const pid = preparedId(raw.inputDigest, adapter.id, adapter.version);
  const records: PreparedRecord[] = [];
  const quarantine: QuarantineRecord[] = [];
  const dropped: { recordId: string; rule: string }[] = [];
  const duplicates: string[] = [];
  let read = 0;
  const seen = new Map<string, { index: number; row: string }>();
  const conflicted = new Set<number>();

  for (const f of raw.files) {
    for (const rec of adapter.parse({ name: f.name, bytes: readFile(f.name) })) {
      read++;
      const rid = recordId(raw.source, raw.inputDigest, rec.pointer);
      const res = adapter.transform(rec);
      if (res.kind === "drop") {
        dropped.push({ recordId: rid, rule: res.rule });
        continue;
      }
      if (res.kind === "quarantine") {
        quarantine.push({ recordId: rid, rule: res.rule, field: res.field, reason: res.reason });
        continue;
      }
      const def = TABLES[res.table];
      const schema = adapter.schema[res.table];
      if (!def || !schema) {
        quarantine.push({ recordId: rid, rule: "schema", field: "table", reason: `adapter has no schema for table ${String(res.table)}` });
        continue;
      }
      const row = canonical(res.row) as Record<string, unknown>;
      let tzFail: QuarantineRecord | null = null;
      for (const col of def.localTimestamps) {
        const v = row[col];
        if (typeof v !== "string") continue;
        const conv = localToUtc(v, timeZone);
        if (!conv.ok) {
          tzFail = { recordId: rid, rule: conv.reason, field: col, reason: `local time cannot be converted to UTC in ${timeZone} without guessing` };
          break;
        }
        row[col] = conv.utc;
      }
      if (tzFail) {
        quarantine.push(tzFail);
        continue;
      }
      const parsed = schema.safeParse(row);
      if (!parsed.success) {
        const issue = parsed.error.issues[0]!;
        quarantine.push({ recordId: rid, rule: "schema", field: String(issue.path[0] ?? "row"), reason: `schema rejected the row (${issue.code})` });
        continue;
      }
      const clean = canonical(parsed.data) as Record<string, unknown>;
      const key = `${res.table}\u0001${def.dedupe(clean)}`;
      const body = JSON.stringify(clean);
      const prev = seen.get(key);
      if (prev) {
        if (prev.row === body) {
          duplicates.push(rid);
        } else {
          conflicted.add(prev.index);
          quarantine.push({ recordId: rid, rule: "conflicting-duplicate", field: def.key.join("+"), reason: "same canonical key as another record with different fields" });
        }
        continue;
      }
      seen.set(key, { index: records.length, row: body });
      records.push({ recordId: rid, pointer: rec.pointer, preparedId: pid, table: res.table, row: clean });
    }
  }
  const kept: PreparedRecord[] = [];
  records.forEach((r, i) => {
    if (conflicted.has(i)) quarantine.push({ recordId: r.recordId, rule: "conflicting-duplicate", field: TABLES[r.table].key.join("+"), reason: "same canonical key as another record with different fields" });
    else kept.push(r);
  });
  kept.sort((a, b) => byString(a.recordId, b.recordId));
  quarantine.sort((a, b) => byString(a.recordId, b.recordId) || byString(a.rule, b.rule));
  dropped.sort((a, b) => byString(a.recordId, b.recordId));
  duplicates.sort(byString);
  const recordsText = jsonl(kept);
  const quarantineText = jsonl(quarantine);
  const manifest: PreparedManifest = {
    schema: "prepared-manifest@1",
    preparedId: pid,
    source: raw.source,
    adapter: `${adapter.id}@${adapter.version}`,
    inputDigest: raw.inputDigest,
    counts: { read, prepared: kept.length, quarantined: quarantine.length, dropped: dropped.length, duplicates: duplicates.length },
    duplicates,
    dropped,
    recordsSha256: sha256(recordsText),
    quarantineSha256: sha256(quarantineText),
  };
  return { manifest, records: kept, quarantine };
}

export interface TransformOutcome {
  source: string;
  inputDigest: string;
  preparedId: string;
  status: "prepared" | "up-to-date" | "not-transformed";
  counts?: PreparedManifest["counts"];
}

/** Raw to prepared for every raw batch of the source (or all sources) with no prepared batch at the current adapter version. */
export function transform(ctx: Context, caseDir: string, only?: string, lookup: (id: string) => SourceAdapter<any> | undefined = adapterFor): TransformOutcome[] {
  const dir = resolve(caseDir);
  const cfg = openCase(dir);
  if (only !== undefined && !lookup(only)) throw new Refusal(`no adapter for source id ${only}`);
  const outcomes: TransformOutcome[] = [];
  const sources = listDirs(join(dir, "raw")).filter((s) => only === undefined || s === only);
  for (const source of sources) {
    for (const digest of listDirs(join(dir, "raw", source))) {
      const batchDir = join(dir, "raw", source, digest);
      const raw = readRawManifest(batchDir);
      if (raw.source !== source || raw.inputDigest !== digest) throw new Refusal(`raw batch folder does not match its manifest: ${source}/${digest.slice(0, 12)}`);
      verifyRawBatch(batchDir, raw);
      const adapter = lookup(source);
      if (!adapter || source === GENERIC) {
        outcomes.push({ source, inputDigest: digest, preparedId: "", status: "not-transformed" });
        continue;
      }
      const pid = preparedId(digest, adapter.id, adapter.version);
      const target = join(dir, "prepared", source, pid);
      if (existsSync(target)) {
        outcomes.push({ source, inputDigest: digest, preparedId: pid, status: "up-to-date" });
        continue;
      }
      const run = new LineageRun(ctx, dir, `transform-${pid}.json`, `transform.${source}`, [{ name: `raw/${source}/${digest}`, sha256: digest }]);
      run.start();
      try {
        const batch = prepareBatch(adapter, raw, (name) => new Uint8Array(readFileSync(join(batchDir, "files", name))), cfg.timeZone);
        const recordsText = jsonl(batch.records);
        const quarantineText = jsonl(batch.quarantine);
        writeFolderAtomically(
          target,
          pid,
          (tmp) => {
            writeReadOnly(join(tmp, "records.jsonl"), recordsText);
            writeReadOnly(join(tmp, "quarantine.jsonl"), quarantineText);
            writeReadOnly(join(tmp, "manifest.json"), stablePretty(batch.manifest));
          },
          (tmp) => {
            if (sha256(readFileSync(join(tmp, "records.jsonl"))) !== batch.manifest.recordsSha256) throw new Error("records.jsonl does not match its hash");
            if (sha256(readFileSync(join(tmp, "quarantine.jsonl"))) !== batch.manifest.quarantineSha256) throw new Error("quarantine.jsonl does not match its hash");
          },
        );
        run.complete([{ name: `prepared/${source}/${pid}`, sha256: batch.manifest.recordsSha256 }]);
        outcomes.push({ source, inputDigest: digest, preparedId: pid, status: "prepared", counts: batch.manifest.counts });
      } catch (e) {
        run.fail(e instanceof Error ? e.message : String(e));
        throw e;
      }
    }
  }
  return outcomes;
}

export function readPreparedBatch(dir: string): PreparedBatch {
  const manifest = readPreparedManifest(dir);
  const recordsText = readFileSync(join(dir, "records.jsonl"), "utf8");
  const quarantineText = readFileSync(join(dir, "quarantine.jsonl"), "utf8");
  if (sha256(recordsText) !== manifest.recordsSha256) throw new Refusal(`prepared records changed since they were written: ${manifest.source}/${manifest.preparedId}`);
  if (sha256(quarantineText) !== manifest.quarantineSha256) throw new Refusal(`prepared quarantine changed since it was written: ${manifest.source}/${manifest.preparedId}`);
  const parse = <T>(t: string): T[] => t.split("\n").filter(Boolean).map((l) => JSON.parse(l) as T);
  return { manifest, records: parse<PreparedRecord>(recordsText), quarantine: parse<QuarantineRecord>(quarantineText) };
}
