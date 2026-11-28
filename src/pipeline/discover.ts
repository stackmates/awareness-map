import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { adapterFor } from "../sources/registry.js";
import { decodeText, parseCsv } from "../sources/shared/csv.js";
import { readXlsx } from "../sources/shared/xlsx.js";
import { SOURCE_ID } from "../sources/types.js";
import { openCase } from "./case.js";
import { openDuckDb, sqlString } from "./duckdb.js";
import { Refusal } from "./errors.js";
import { readRawManifest } from "./extract.js";
import { listDirs } from "./fsx.js";

/** Column profile (Acceptance 3). */
export interface ColumnProfile {
  name: string;
  type: string;
  nullRate: number;
  distinct: number;
  min: string | null;
  max: string | null;
  candidateKey: boolean;
  date: boolean;
  amount: boolean;
}

export interface TableProfile {
  file: string;
  /** Sheet name for XLSX; null for CSV. */
  sheet: string | null;
  headerRow: number;
  rows: number;
  columns: ColumnProfile[];
}

export interface FileListing {
  file: string;
  bytes: number;
  type: string;
}

export interface BatchProfile {
  inputDigest: string;
  tables: TableProfile[];
  other: FileListing[];
}

// Adapter-independent role patterns.
const DATE_PATTERNS = [
  /^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/, // ISO
  /^\d{1,2}\/\d{1,2}\/\d{4}( \d{1,2}:\d{2}(:\d{2})?)?$/, // D/M/YYYY
  /^\d{1,2} (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]* \d{4}$/i, // D Mon YYYY
];
const CURRENCY = /^(?:[A-Z]{1,3}\$|\$|€|£|¥|[A-Z]{3}\s?)|(?:\s?[A-Z]{3}|\s?€)$/;

export function isDateValue(v: string): boolean {
  const t = v.trim();
  return DATE_PATTERNS.some((p) => p.test(t));
}

export function isAmountValue(v: string): boolean {
  let t = v.trim();
  const neg = /^-/.test(t);
  if (neg) t = t.slice(1);
  t = t.replace(CURRENCY, "").trim();
  if (/^-/.test(t)) t = t.slice(1);
  t = t.replace(/,(?=\d{3}(\D|$))/g, "");
  return /^\d+(\.\d+)?$/.test(t);
}

const isNull = (v: string | undefined): boolean => v === undefined || v.trim() === "";

/** The header is the first row at least three quarters as wide as the widest row (title rows above it are narrower). */
function headerIndex(rows: string[][]): number {
  const width = (r: string[]) => r.filter((c) => !isNull(c)).length;
  const max = Math.max(0, ...rows.slice(0, 50).map(width));
  return Math.max(0, rows.findIndex((r) => width(r) >= Math.ceil(max * 0.75)));
}

function sheetRows(sheet: ReturnType<typeof readXlsx>[number]): string[][] {
  const colIndex = (c: string) => [...c].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;
  const last = Math.max(0, ...sheet.rows.keys());
  const out: string[][] = [];
  for (let r = 1; r <= last; r++) {
    const cells = sheet.rows.get(r);
    const row: string[] = [];
    if (cells) for (const [c, v] of cells) row[colIndex(c)] = v;
    out.push(Array.from(row, (v) => v ?? ""));
  }
  return out;
}

/** Profiles one table of text rows: types, min and max from DuckDB SUMMARIZE; null rate, distinct and roles over every value. */
async function profileTable(rows: string[][], file: string, sheet: string | null, tmpDir: string, n: number): Promise<TableProfile> {
  const h = headerIndex(rows);
  const rawHeader = rows[h] ?? [];
  const width = Math.max(rawHeader.length, ...rows.slice(h + 1).map((r) => r.length));
  const names: string[] = [];
  for (let i = 0; i < width; i++) {
    let base = (rawHeader[i] ?? "").trim() || `column${i + 1}`;
    while (names.includes(base)) base = `${base}_${i + 1}`;
    names.push(base);
  }
  const data = rows.slice(h + 1).filter((r) => r.some((c) => !isNull(c)));
  const columns: ColumnProfile[] = [];
  const typeInfo = new Map<string, { type: string; min: string | null; max: string | null }>();
  if (data.length > 0) {
    // DuckDB reads a normalised copy (header row first) with its built-in CSV reader.
    mkdirSync(tmpDir, { recursive: true });
    const p = join(tmpDir, `t${n}.csv`);
    const q = (v: string) => `"${v.replace(/"/g, '""')}"`;
    writeFileSync(p, [names.map(q).join(","), ...data.map((r) => names.map((_, i) => q(r[i] ?? "")).join(","))].join("\n") + "\n");
    const db = await openDuckDb(":memory:");
    try {
      const reader = await db.conn.runAndReadAll(`SUMMARIZE SELECT * FROM read_csv(${sqlString(p)}, header = true, quote = '"', escape = '"', sample_size = -1)`);
      for (const r of reader.getRowObjectsJson()) {
        typeInfo.set(String(r.column_name), { type: String(r.column_type), min: r.min === null ? null : String(r.min), max: r.max === null ? null : String(r.max) });
      }
    } finally {
      db.close();
    }
  }
  names.forEach((name, i) => {
    const values = data.map((r) => r[i] ?? "");
    const present = values.filter((v) => !isNull(v));
    const distinct = new Set(present.map((v) => v.trim())).size;
    const share = (f: (v: string) => boolean) => (present.length === 0 ? 0 : present.filter(f).length / present.length);
    const t = typeInfo.get(name);
    columns.push({
      name,
      type: t?.type ?? "VARCHAR",
      nullRate: values.length === 0 ? 0 : (values.length - present.length) / values.length,
      distinct,
      min: t?.min ?? null,
      max: t?.max ?? null,
      candidateKey: values.length > 0 && present.length === values.length && distinct === values.length,
      date: present.length > 0 && share(isDateValue) >= 0.95,
      amount: present.length > 0 && share(isAmountValue) >= 0.95,
    });
  });
  return { file, sheet, headerRow: h + 1, rows: data.length, columns };
}

/** Profiles every raw batch of a source into out/discover-<source-id>.md. A helper on raw, not an analysis module. */
export async function discover(caseDir: string, sourceId: string): Promise<BatchProfile[]> {
  const dir = resolve(caseDir);
  openCase(dir);
  if (!SOURCE_ID.test(sourceId) || !adapterFor(sourceId)) throw new Refusal(`no adapter for source id ${sourceId}`);
  const digests = listDirs(join(dir, "raw", sourceId));
  if (digests.length === 0) throw new Refusal(`no raw batches for ${sourceId}; extract first`);
  const tmpDir = join(dir, "out", `.tmp-discover-${sourceId}`);
  rmSync(tmpDir, { recursive: true, force: true });
  const profiles: BatchProfile[] = [];
  let n = 0;
  try {
    for (const digest of digests) {
      const batchDir = join(dir, "raw", sourceId, digest);
      const m = readRawManifest(batchDir);
      const bp: BatchProfile = { inputDigest: digest, tables: [], other: [] };
      for (const f of m.files) {
        const bytes = new Uint8Array(readFileSync(join(batchDir, "files", f.name)));
        const ext = extname(f.name).toLowerCase();
        if (ext === ".csv" || ext === ".tsv" || ext === ".txt") {
          let rows: string[][] | null = null;
          try {
            rows = parseCsv(decodeText(bytes)).map((r) => r.cells);
          } catch {
            rows = null;
          }
          if (rows && ext !== ".txt") {
            bp.tables.push(await profileTable(rows, f.name, null, tmpDir, n++));
            continue;
          }
        } else if (ext === ".xlsx") {
          try {
            for (const sheet of readXlsx(bytes)) bp.tables.push(await profileTable(sheetRows(sheet), f.name, sheet.name, tmpDir, n++));
            continue;
          } catch {
            // not readable as a workbook: listed below
          }
        }
        bp.other.push({ file: f.name, bytes: f.bytes, type: ext ? ext.slice(1) : "unknown" });
      }
      profiles.push(bp);
    }
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
  writeFileSync(join(dir, "out", `discover-${sourceId}.md`), discoverMarkdown(sourceId, profiles));
  return profiles;
}

const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
const cellText = (s: string | null) => (s === null ? "" : s.replace(/\|/g, "\\|").replace(/\r?\n/g, " "));

function discoverMarkdown(sourceId: string, profiles: BatchProfile[]): string {
  const out = [`# Discovery profile: ${sourceId}`, "", "Profiled from raw, to help write or check the adapter. Not an analysis: values here are as exported.", ""];
  out.push("Roles: key = no nulls and every value distinct; date = 95% or more parse as ISO, D/M/YYYY or D Mon YYYY; amount = 95% or more parse as numbers after removing one currency symbol and thousands separators.", "");
  for (const p of profiles) {
    out.push(`## Batch ${p.inputDigest.slice(0, 12)}`, "");
    for (const t of p.tables) {
      out.push(`### ${t.file}${t.sheet === null ? "" : ` / ${t.sheet}`}`, "", `Header on row ${t.headerRow}; ${t.rows} data rows.`, "");
      out.push("| Column | Type | Null rate | Distinct | Min | Max | Roles |", "|---|---|---:|---:|---|---|---|");
      for (const c of t.columns) {
        const roles = [c.candidateKey ? "key" : "", c.date ? "date" : "", c.amount ? "amount" : ""].filter(Boolean).join(", ");
        out.push(`| ${cellText(c.name)} | ${c.type} | ${pct(c.nullRate)} | ${c.distinct} | ${cellText(c.min)} | ${cellText(c.max)} | ${roles} |`);
      }
      out.push("");
    }
    if (p.other.length > 0) {
      out.push("### Other files", "", "| File | Bytes | Type |", "|---|---:|---|");
      for (const o of p.other) out.push(`| ${cellText(o.file)} | ${o.bytes} | ${o.type} |`);
      out.push("");
    }
  }
  return out.join("\n");
}
