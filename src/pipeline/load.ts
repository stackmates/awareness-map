import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { adapterFor, GENERIC } from "../sources/registry.js";
import { readAliases, aliasesDigestText } from "./aliases.js";
import { CANONICAL_TABLES, normaliseClientName, TABLES, type CanonicalTable } from "./canonical.js";
import { openCase } from "./case.js";
import type { Context } from "./context.js";
import { ident, openDuckDb } from "./duckdb.js";
import { Refusal } from "./errors.js";
import { readRawManifest } from "./extract.js";
import { listDirs, writeFolderAtomically } from "./fsx.js";
import { byString, preparedId, sha256 } from "./hash.js";
import { LineageRun } from "./lineage.js";
import { readPreparedBatch, type PreparedBatch, type PreparedRecord } from "./transform.js";

export type CanonicalRow = Record<string, string | number | null>;

export interface LoadResult {
  loadDigest: string;
  tables: Record<CanonicalTable, number>;
  unmatchedClients: string[];
  batches: { source: string; preparedId: string; inputDigest: string; counts: PreparedBatch["manifest"]["counts"] }[];
  superseded: { source: string; inputDigest: string }[];
}

const csvField = (v: string): string => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

/** The prepared batches load reads: for each non-superseded raw batch, its prepared batch at the current adapter version. */
function currentBatches(dir: string, supersededDigests: Set<string>): { batches: PreparedBatch[]; superseded: { source: string; inputDigest: string }[] } {
  const batches: PreparedBatch[] = [];
  const superseded: { source: string; inputDigest: string }[] = [];
  for (const source of listDirs(join(dir, "raw"))) {
    const adapter = adapterFor(source);
    if (!adapter || source === GENERIC) continue;
    for (const digest of listDirs(join(dir, "raw", source))) {
      if (supersededDigests.has(`${source}/${digest}`)) {
        superseded.push({ source, inputDigest: digest });
        continue;
      }
      readRawManifest(join(dir, "raw", source, digest));
      const pid = preparedId(digest, adapter.id, adapter.version);
      const pdir = join(dir, "prepared", source, pid);
      if (!existsSync(pdir)) throw new Refusal(`raw batch ${source}/${digest.slice(0, 12)} has no prepared batch at ${adapter.id}@${adapter.version}; run transform first`);
      batches.push(readPreparedBatch(pdir));
    }
  }
  return { batches, superseded };
}

/** Builds the six canonical tables from prepared records (pure). */
export function buildTables(batches: PreparedBatch[], aliases: Map<string, string>): { tables: Record<CanonicalTable, CanonicalRow[]>; unmatchedClients: string[] } {
  const tables = Object.fromEntries(CANONICAL_TABLES.map((t) => [t, [] as CanonicalRow[]])) as Record<CanonicalTable, CanonicalRow[]>;
  const clientKey = (name: string): string => {
    const n = normaliseClientName(name);
    return aliases.get(n) ?? n;
  };
  const clients = new Map<string, { name: string; recordId: string; preparedId: string; sources: Set<string> }>();
  const campaigns = new Map<string, { rec: PreparedRecord }>();
  const owner = new Map<string, string>(); // collision key -> preparedId, per source

  const all = batches.flatMap((b) => b.records.map((r) => ({ r, source: b.manifest.source })));
  for (const { r, source } of all) {
    const def = TABLES[r.table];
    const ck = `${source}\u0001${r.table}\u0001${def.dedupe(r.row)}`;
    const prev = owner.get(ck);
    if (prev && prev !== r.preparedId) {
      throw new Refusal(`prepared batches ${source}/${prev} and ${source}/${r.preparedId} both give ${r.table} key ${def.key.join("+")} (${r.recordId}); record which export replaces the other with supersede`);
    }
    owner.set(ck, r.preparedId);
  }

  for (const { r, source } of all) {
    const row = r.row;
    const ids = { source_record_id: r.recordId, prepared_id: r.preparedId };
    if (typeof row.client_name === "string") {
      const key = clientKey(row.client_name);
      const c = clients.get(key);
      if (!c) clients.set(key, { name: row.client_name, recordId: r.recordId, preparedId: r.preparedId, sources: new Set([source]) });
      else {
        c.sources.add(source);
        if (r.recordId < c.recordId) Object.assign(c, { name: row.client_name, recordId: r.recordId, preparedId: r.preparedId });
      }
    }
    switch (r.table) {
      case "spend": {
        tables.spend.push({ campaign_key: row.campaign_key as string, day: row.day as string, amount_cents: row.amount_cents as number, impressions: row.impressions as number, clicks: row.clicks as number, conversions: row.conversions as number, ...ids });
        const prev = campaigns.get(row.campaign_key as string);
        if (!prev || r.recordId < prev.rec.recordId) campaigns.set(row.campaign_key as string, { rec: r });
        break;
      }
      case "plan_line":
        tables.plan_line.push({ plan_line_id: r.recordId, client_key: clientKey(row.client_name as string), channel: row.channel as string, flight_start: row.flight_start as string, flight_end: row.flight_end as string, budget_cents: row.budget_cents as number, ...ids });
        break;
      case "invoice_line":
        tables.invoice_line.push({ invoice_line_id: r.recordId, client_key: clientKey(row.client_name as string), kind: row.kind as string, issued_on: row.issued_on as string, paid_on: (row.paid_on as string | null) ?? null, amount_cents: row.amount_cents as number, ...ids });
        break;
      case "workflow_event":
        tables.workflow_event.push({ event_id: r.recordId, case_id: row.case_id as string, activity: row.activity as string, at: row.at as string, resource: row.resource as string, ...ids });
        break;
      default:
        break;
    }
  }
  for (const [key, { rec }] of campaigns) {
    tables.campaign.push({ campaign_key: key, client_key: clientKey(rec.row.client_name as string), platform: rec.row.platform as string, name: rec.row.campaign_name as string, source_record_id: rec.recordId, prepared_id: rec.preparedId });
  }
  for (const [key, c] of clients) tables.client.push({ client_key: key, name: c.name, source_record_id: c.recordId, prepared_id: c.preparedId });
  for (const t of CANONICAL_TABLES) {
    const key = TABLES[t].key;
    tables[t].sort((a, b) => {
      for (const k of key) {
        const d = byString(String(a[k]), String(b[k]));
        if (d) return d;
      }
      return 0;
    });
  }
  const unmatchedClients = [...clients.entries()].filter(([, c]) => c.sources.size === 1).map(([k]) => k).sort(byString);
  return { tables, unmatchedClients };
}

function columnsOf(t: CanonicalTable): { name: string; type: string; nullable?: boolean }[] {
  return [...TABLES[t].columns, { name: "source_record_id", type: "VARCHAR" }, { name: "prepared_id", type: "VARCHAR" }];
}

/** Rebuilds case.duckdb from the current prepared batches, then writes out/canonical/<table>.csv and out/load-summary.md. */
export async function load(ctx: Context, caseDir: string): Promise<LoadResult> {
  const dir = resolve(caseDir);
  const cfg = openCase(dir);
  const aliases = readAliases(dir);
  const supersededDigests = new Set(cfg.supersedes.map((s) => `${s.source}/${s.old}`));
  const { batches, superseded } = currentBatches(dir, supersededDigests);
  const ids = batches.map((b) => `${b.manifest.source}/${b.manifest.preparedId}`).sort(byString);
  const loadDigest = sha256(`${ids.join("\n")}\n--aliases\n${aliasesDigestText(aliases)}--supersedes\n${superseded.map((s) => `${s.source}/${s.inputDigest}`).sort(byString).join("\n")}`).slice(0, 16);
  const run = new LineageRun(
    ctx,
    dir,
    `load-${loadDigest}.json`,
    "load",
    batches.map((b) => ({ name: `prepared/${b.manifest.source}/${b.manifest.preparedId}`, sha256: b.manifest.recordsSha256 })).sort((a, b) => byString(a.name, b.name)),
  );
  run.start();
  try {
    const { tables, unmatchedClients } = buildTables(batches, aliases);

    // 1. case.duckdb, written to a temporary file then renamed.
    const dbPath = join(dir, "case.duckdb");
    const tmpDb = `${dbPath}.tmp-${loadDigest}`;
    rmSync(tmpDb, { force: true });
    rmSync(`${tmpDb}.wal`, { force: true });
    const csv: Record<string, string> = {};
    const db = await openDuckDb(tmpDb);
    try {
      await db.conn.run("BEGIN TRANSACTION");
      for (const t of CANONICAL_TABLES) {
        const cols = columnsOf(t);
        await db.conn.run(`CREATE TABLE ${ident(t)} (${cols.map((c) => `${ident(c.name)} ${c.type}${c.nullable ? "" : " NOT NULL"}`).join(", ")})`);
        const cast = (c: { name: string; type: string }, i: number): string => {
          const p = `$${i + 1}`;
          if (c.type === "TIMESTAMP") return `CAST(replace(CAST(${p} AS VARCHAR), 'Z', '') AS TIMESTAMP)`;
          return `CAST(${p} AS ${c.type})`;
        };
        const stmt = await db.conn.prepare(`INSERT INTO ${ident(t)} VALUES (${cols.map(cast).join(", ")})`);
        for (const row of tables[t]) {
          stmt.bind(cols.map((c) => {
            const v = row[c.name];
            return v === null || v === undefined ? null : typeof v === "number" && c.type !== "DOUBLE" ? String(v) : v;
          }) as never);
          await stmt.run();
        }
      }
      await db.conn.run("COMMIT");
      // 2. Exports read back from the store.
      for (const t of CANONICAL_TABLES) {
        const cols = columnsOf(t);
        const select = cols
          .map((c) => {
            const q = ident(c.name);
            if (c.type === "TIMESTAMP") return `strftime(${q}, '%Y-%m-%dT%H:%M:%SZ') AS ${q}`;
            return `CAST(${q} AS VARCHAR) AS ${q}`;
          })
          .join(", ");
        const reader = await db.conn.runAndReadAll(`SELECT ${select} FROM ${ident(t)} ORDER BY ${TABLES[t].key.map(ident).join(", ")}`);
        const rows = reader.getRows();
        const lines = [cols.map((c) => csvField(c.name)).join(",")];
        for (const r of rows) lines.push(r.map((v) => (v === null ? "" : csvField(String(v)))).join(","));
        csv[t] = lines.join("\n") + "\n";
      }
      await db.conn.run("CHECKPOINT");
    } finally {
      db.close();
    }
    rmSync(dbPath, { force: true });
    rmSync(`${dbPath}.wal`, { force: true });
    renameSync(tmpDb, dbPath);

    // 3. out/canonical/<table>.csv, all or nothing.
    const canonicalDir = join(dir, "out", "canonical");
    writeFolderAtomically(
      canonicalDir,
      loadDigest,
      (tmp) => {
        for (const t of CANONICAL_TABLES) writeFileSync(join(tmp, `${t}.csv`), csv[t]!);
      },
      (tmp) => {
        for (const t of CANONICAL_TABLES) if (readFileSync(join(tmp, `${t}.csv`), "utf8") !== csv[t]) throw new Error(`export ${t}.csv does not match`);
      },
    );

    const result: LoadResult = {
      loadDigest,
      tables: Object.fromEntries(CANONICAL_TABLES.map((t) => [t, tables[t].length])) as Record<CanonicalTable, number>,
      unmatchedClients,
      batches: batches
        .map((b) => ({ source: b.manifest.source, preparedId: b.manifest.preparedId, inputDigest: b.manifest.inputDigest, counts: b.manifest.counts }))
        .sort((a, b) => byString(`${a.source}/${a.preparedId}`, `${b.source}/${b.preparedId}`)),
      superseded: superseded.sort((a, b) => byString(`${a.source}/${a.inputDigest}`, `${b.source}/${b.inputDigest}`)),
    };
    writeFileSync(join(dir, "out", "load-summary.md"), loadSummary(result, batches, aliases.size));
    run.complete(CANONICAL_TABLES.map((t) => ({ name: `out/canonical/${t}.csv`, sha256: sha256(csv[t]!) })));
    return result;
  } catch (e) {
    run.fail(e instanceof Error ? e.message : String(e));
    throw e;
  }
}

function loadSummary(r: LoadResult, batches: PreparedBatch[], aliasCount: number): string {
  const out: string[] = [];
  out.push("# Load summary", "");
  out.push(`Load ${r.loadDigest}: ${r.batches.length} prepared batches, ${aliasCount} client aliases.`, "");
  out.push("## Canonical tables", "", "| Table | Rows |", "|---|---:|");
  for (const t of CANONICAL_TABLES) out.push(`| ${t} | ${r.tables[t]} |`);
  out.push("", "## Sources", "", "| Source | Prepared batch | Input digest | Read | Prepared | Quarantined | Dropped | Duplicates |", "|---|---|---|---:|---:|---:|---:|---:|");
  for (const b of r.batches) {
    const c = b.counts;
    out.push(`| ${b.source} | ${b.preparedId} | ${b.inputDigest.slice(0, 12)} | ${c.read} | ${c.prepared} | ${c.quarantined} | ${c.dropped} | ${c.duplicates} |`);
  }
  out.push("", "## Quarantine by source and rule", "");
  const q = new Map<string, number>();
  for (const b of batches) for (const x of b.quarantine) q.set(`${b.manifest.source}\u0000${x.rule}\u0000${x.field}`, (q.get(`${b.manifest.source}\u0000${x.rule}\u0000${x.field}`) ?? 0) + 1);
  if (q.size === 0) out.push("No records quarantined.");
  else {
    out.push("| Source | Rule | Field | Records |", "|---|---|---|---:|");
    for (const [k, n] of [...q.entries()].sort(([a], [b]) => byString(a, b))) {
      const [s, rule, field] = k.split("\u0000");
      out.push(`| ${s} | ${rule} | ${field} | ${n} |`);
    }
    out.push("", "Each quarantined record, with its pointer, is in `prepared/<source>/<prepared batch>/quarantine.jsonl`.");
  }
  out.push("", "## Unmatched clients", "");
  if (r.unmatchedClients.length === 0) out.push("Every client is named by more than one source.");
  else {
    out.push("Named by one source only. Nothing is merged by guess: if two are the same client, add them to `aliases.yaml` and load again.", "");
    for (const c of r.unmatchedClients) out.push(`- ${c}`);
  }
  if (r.superseded.length > 0) {
    out.push("", "## Superseded exports (not loaded)", "");
    for (const s of r.superseded) out.push(`- ${s.source} ${s.inputDigest.slice(0, 12)}`);
  }
  return out.join("\n") + "\n";
}

const RUN_NOTE = `# Run note

Written by the engineer. The tool writes this starter once and never overwrites it.

## Case

- Owner and business:
- Sources received (what, from whom, when):

## What the load shows

- See out/load-summary.md for counts, quarantine and unmatched clients.

## Quarantine decisions

- 

## Questions for the owner

- 

## Next
`;

/** Writes out/run-note.md once; it is the engineer's file after that. */
export function writeRunNoteStarter(caseDir: string): boolean {
  const p = join(resolve(caseDir), "out", "run-note.md");
  if (existsSync(p)) return false;
  writeFileSync(p, RUN_NOTE);
  return true;
}
