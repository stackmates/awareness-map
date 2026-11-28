import { z } from "zod";
import { csvRecords, firstLines, sameCells } from "../shared/csv.js";
import { decimalToMinor, integer, isoDate, missing } from "../shared/formats.js";
import { spendRow } from "../shared/schemas.js";
import type { SourceAdapter } from "../types.js";

export const HEADER = ["Campaign name", "Campaign ID", "Day", "Amount spent (NZD)", "Impressions", "Link clicks", "Results"] as const;
const schema = spendRow("meta");
type Row = z.infer<typeof schema>;

/**
 * Meta Ads Manager daily export (CSV, one row per campaign per day).
 * Declared rules (v1.0.0):
 * - Header is exactly HEADER; amounts are NZD (the column says so), plain decimals with up to two places.
 * - Day is ISO `YYYY-MM-DD`; Impressions, Link clicks and Results are plain integers.
 * - The client is the part of the campaign name before ` | ` (the agency's naming convention).
 * - A row equal to the header is a repeated header: dropped (rule repeated-header).
 */
export const adapter: SourceAdapter<Row> = {
  id: "meta-ads-csv",
  version: "1.0.0",
  describes: "Meta Ads Manager daily campaign export (CSV)",
  detect(files) {
    for (const f of files) {
      if (!/\.csv$/i.test(f.name)) return { ok: false, reason: `${f.name}: not a .csv file` };
      const [first] = firstLines(f.head, 1);
      if (!first || !sameCells(first, HEADER)) return { ok: false, reason: `${f.name}: first line is not the Meta Ads daily export header` };
    }
    return { ok: true };
  },
  parse(file) {
    return csvRecords(file, HEADER);
  },
  transform({ fields }) {
    if (fields["Campaign name"] === HEADER[0] && fields["Campaign ID"] === HEADER[1]) return { kind: "drop", rule: "repeated-header" };
    const extra = Object.keys(fields).find((k) => k.startsWith("__extra_"));
    if (extra) return { kind: "quarantine", rule: "row-shape", field: extra, reason: "more cells than the header" };
    const m = missing(fields, HEADER);
    if (m) return { kind: "quarantine", rule: "required", field: m, reason: "required field is empty" };
    const name = fields["Campaign name"]!.trim();
    const id = fields["Campaign ID"]!.trim();
    if (!/^\d+$/.test(id)) return { kind: "quarantine", rule: "id-format", field: "Campaign ID", reason: "campaign id is not digits" };
    const sep = name.indexOf(" | ");
    if (sep <= 0) return { kind: "quarantine", rule: "campaign-name-client", field: "Campaign name", reason: "campaign name has no `<client> | ` prefix" };
    const day = isoDate(fields.Day!);
    if (!day) return { kind: "quarantine", rule: "date-format", field: "Day", reason: "day is not YYYY-MM-DD" };
    const amount = decimalToMinor(fields["Amount spent (NZD)"]!, { thousands: false });
    if (amount === null) return { kind: "quarantine", rule: "amount-format", field: "Amount spent (NZD)", reason: "amount is not a plain decimal with up to two places" };
    const ints: Record<string, number> = {};
    for (const f of ["Impressions", "Link clicks", "Results"] as const) {
      const v = integer(fields[f]!, { thousands: false });
      if (v === null) return { kind: "quarantine", rule: "integer-format", field: f, reason: "value is not a non-negative integer" };
      ints[f] = v;
    }
    return {
      kind: "row",
      table: "spend",
      row: {
        campaign_key: `meta:${id}`,
        platform: "meta",
        campaign_name: name,
        client_name: name.slice(0, sep).trim(),
        day,
        amount_cents: amount,
        impressions: ints.Impressions!,
        clicks: ints["Link clicks"]!,
        conversions: ints.Results!,
      },
    };
  },
  schema: { spend: schema },
};
