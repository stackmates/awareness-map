/**
 * Canonical tables, fixed in the tool for v1 (Slice 1 build contract, "Canonical tables").
 *
 * Adapters emit one prepared row per source record into one of these tables. A prepared row
 * may carry naming fields that load needs to derive `client` and `campaign` (client_name,
 * campaign_name, platform); load projects each table to its canonical columns.
 */
export const CANONICAL_TABLES = ["client", "campaign", "spend", "plan_line", "invoice_line", "workflow_event"] as const;
export type CanonicalTable = (typeof CANONICAL_TABLES)[number];

export type ColumnType = "VARCHAR" | "BIGINT" | "DOUBLE" | "DATE" | "TIMESTAMP";

export interface TableDef {
  name: CanonicalTable;
  /** Canonical columns in export order, before source_record_id and prepared_id. */
  columns: { name: string; type: ColumnType; nullable?: boolean }[];
  /** Columns that make the table's key, in sort order. */
  key: string[];
  /**
   * Fields of a prepared row that decide "the same canonical key" for de-duplication within a
   * batch and for collisions across batches. Tables keyed by recordId use every field, so only
   * exact copies are duplicates (the ledger's duplicated line).
   */
  dedupe: (row: Record<string, unknown>) => string;
  /** Prepared-row fields an adapter writes as local wall time (YYYY-MM-DDTHH:mm:ss); the framework converts them to UTC from the case time zone. */
  localTimestamps: string[];
}

const all = (row: Record<string, unknown>): string =>
  Object.keys(row)
    .sort()
    .map((k) => `${k}=${JSON.stringify(row[k])}`)
    .join("\u0000");

export const TABLES: Record<CanonicalTable, TableDef> = {
  client: {
    name: "client",
    columns: [
      { name: "client_key", type: "VARCHAR" },
      { name: "name", type: "VARCHAR" },
    ],
    key: ["client_key"],
    dedupe: (r) => String(r.client_key),
    localTimestamps: [],
  },
  campaign: {
    name: "campaign",
    columns: [
      { name: "campaign_key", type: "VARCHAR" },
      { name: "client_key", type: "VARCHAR" },
      { name: "platform", type: "VARCHAR" },
      { name: "name", type: "VARCHAR" },
    ],
    key: ["campaign_key"],
    dedupe: (r) => String(r.campaign_key),
    localTimestamps: [],
  },
  spend: {
    name: "spend",
    columns: [
      { name: "campaign_key", type: "VARCHAR" },
      { name: "day", type: "DATE" },
      { name: "amount_cents", type: "BIGINT" },
      { name: "impressions", type: "BIGINT" },
      { name: "clicks", type: "BIGINT" },
      { name: "conversions", type: "DOUBLE" },
    ],
    key: ["campaign_key", "day"],
    dedupe: (r) => `${String(r.campaign_key)}\u0000${String(r.day)}`,
    localTimestamps: [],
  },
  plan_line: {
    name: "plan_line",
    columns: [
      { name: "plan_line_id", type: "VARCHAR" },
      { name: "client_key", type: "VARCHAR" },
      { name: "channel", type: "VARCHAR" },
      { name: "flight_start", type: "DATE" },
      { name: "flight_end", type: "DATE" },
      { name: "budget_cents", type: "BIGINT" },
    ],
    key: ["plan_line_id"],
    dedupe: all,
    localTimestamps: [],
  },
  invoice_line: {
    name: "invoice_line",
    columns: [
      { name: "invoice_line_id", type: "VARCHAR" },
      { name: "client_key", type: "VARCHAR" },
      { name: "kind", type: "VARCHAR" },
      { name: "issued_on", type: "DATE" },
      { name: "paid_on", type: "DATE", nullable: true },
      { name: "amount_cents", type: "BIGINT" },
    ],
    key: ["invoice_line_id"],
    dedupe: all,
    localTimestamps: [],
  },
  workflow_event: {
    name: "workflow_event",
    columns: [
      { name: "event_id", type: "VARCHAR" },
      { name: "case_id", type: "VARCHAR" },
      { name: "activity", type: "VARCHAR" },
      { name: "at", type: "TIMESTAMP" },
      { name: "resource", type: "VARCHAR" },
    ],
    key: ["event_id"],
    dedupe: all,
    localTimestamps: ["at"],
  },
};

/** Client name normalised: NFC, lower case, punctuation and symbols removed, spaces collapsed, trimmed. */
export function normaliseClientName(name: string): string {
  return name
    .normalize("NFC")
    .toLowerCase()
    .replace(/[\p{P}\p{S}]/gu, "")
    .replace(/\s+/g, " ")
    .trim();
}
