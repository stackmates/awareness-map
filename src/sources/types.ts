import type { ZodType } from "zod";
import type { CanonicalTable } from "../pipeline/canonical.js";

export type { CanonicalTable };

export interface SourceRecord {
  /** `<relative name>:<line>` for CSV, `<relative name>#<sheet>!<row>` for XLSX. */
  pointer: string;
  fields: Record<string, string>;
}

export type TransformResult<Row> =
  | { kind: "row"; table: CanonicalTable; row: Row }
  | { kind: "drop"; rule: string }
  | { kind: "quarantine"; rule: string; field: string; reason: string };

/**
 * A source adapter is pure: it never touches the file system, hashes, ids, the clock or the
 * network. The framework (src/pipeline/) owns all of those.
 *
 * Fields a table declares as local timestamps (workflow_event.at) are returned as local wall
 * time `YYYY-MM-DDTHH:mm:ss`; the framework converts them to UTC from the case's time zone
 * before the schema validates the row.
 */
export interface SourceAdapter<Row = Record<string, unknown>> {
  /** [a-z0-9-], e.g. "meta-ads-csv". */
  id: string;
  /** semver; one version for detect, parse and transform rules. */
  version: string;
  /** One line for people: what export this adapter reads. */
  describes: string;
  detect(files: { name: string; head: Uint8Array }[]): { ok: true } | { ok: false; reason: string };
  parse(file: { name: string; bytes: Uint8Array }): Iterable<SourceRecord>;
  transform(record: SourceRecord): TransformResult<Row>;
  /** Decides validity of each prepared row; contract.yaml is generated from it. Only the tables the adapter writes. */
  schema: Partial<Record<CanonicalTable, ZodType>>;
}

export const SOURCE_ID = /^[a-z0-9-]{1,40}$/;
