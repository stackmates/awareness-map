import { z } from "zod";
import { csvRecords, firstLines, sameCells } from "../shared/csv.js";
import { decimal2, decimalToMinor, integer, isoDate, missing } from "../shared/formats.js";
import { spendRow } from "../shared/schemas.js";
import type { SourceAdapter } from "../types.js";

export const HEADER = ["Campaign", "Campaign ID", "Day", "Cost", "Impr.", "Clicks", "Conversions"] as const;
const schema = spendRow("google");
type Row = z.infer<typeof schema>;

/**
 * Google Ads campaign report (CSV): title rows, then the header, then one row per campaign per day,
 * then a closing total row.
 * Declared rules (v1.0.0):
 * - Rows before the header (the report title and date range) are preamble, not records.
 * - A row whose Campaign starts with `Total` is the totals row: dropped (rule totals-row).
 * - Cost is a currency prefix and an amount with thousands separators, e.g. `NZ$1,234.50`. A prefix
 *   other than `NZ$` is quarantined (rule currency-nzd): slice 1 has no exchange rates.
 * - Impr. and Clicks are integers with optional thousands separators; Conversions a decimal with up to two places.
 */
export const adapter: SourceAdapter<Row> = {
  id: "google-ads-csv",
  version: "1.0.0",
  describes: "Google Ads campaign report by day (CSV)",
  detect(files) {
    for (const f of files) {
      if (!/\.csv$/i.test(f.name)) return { ok: false, reason: `${f.name}: not a .csv file` };
      if (!firstLines(f.head, 6).some((l) => sameCells(l, HEADER))) return { ok: false, reason: `${f.name}: no Google Ads campaign report header in the first lines` };
    }
    return { ok: true };
  },
  parse(file) {
    return csvRecords(file, HEADER);
  },
  transform({ fields }) {
    const campaign = (fields.Campaign ?? "").trim();
    if (/^Total\b/i.test(campaign)) return { kind: "drop", rule: "totals-row" };
    if (campaign === HEADER[0] && fields["Campaign ID"] === HEADER[1]) return { kind: "drop", rule: "repeated-header" };
    const extra = Object.keys(fields).find((k) => k.startsWith("__extra_"));
    if (extra) return { kind: "quarantine", rule: "row-shape", field: extra, reason: "more cells than the header" };
    const m = missing(fields, HEADER);
    if (m) return { kind: "quarantine", rule: "required", field: m, reason: "required field is empty" };
    const id = fields["Campaign ID"]!.trim();
    if (!/^\d+$/.test(id)) return { kind: "quarantine", rule: "id-format", field: "Campaign ID", reason: "campaign id is not digits" };
    const sep = campaign.indexOf(" | ");
    if (sep <= 0) return { kind: "quarantine", rule: "campaign-name-client", field: "Campaign", reason: "campaign name has no `<client> | ` prefix" };
    const day = isoDate(fields.Day!);
    if (!day) return { kind: "quarantine", rule: "date-format", field: "Day", reason: "day is not YYYY-MM-DD" };
    const cost = /^([A-Z]{0,3}\$|€|£)(.*)$/.exec(fields.Cost!.trim());
    if (cost && cost[1] !== "NZ$") return { kind: "quarantine", rule: "currency-nzd", field: "Cost", reason: "currency is not NZD (slice 1 has no exchange rates)" };
    const amount = cost ? decimalToMinor(cost[2]!, { thousands: true }) : null;
    if (amount === null) return { kind: "quarantine", rule: "amount-format", field: "Cost", reason: "cost is not NZ$ with an amount like 1,234.50" };
    const impressions = integer(fields["Impr."]!, { thousands: true });
    if (impressions === null) return { kind: "quarantine", rule: "integer-format", field: "Impr.", reason: "value is not a non-negative integer" };
    const clicks = integer(fields.Clicks!, { thousands: true });
    if (clicks === null) return { kind: "quarantine", rule: "integer-format", field: "Clicks", reason: "value is not a non-negative integer" };
    const conversions = decimal2(fields.Conversions!);
    if (conversions === null) return { kind: "quarantine", rule: "decimal-format", field: "Conversions", reason: "value is not a decimal with up to two places" };
    return {
      kind: "row",
      table: "spend",
      row: {
        campaign_key: `google:${id}`,
        platform: "google",
        campaign_name: campaign,
        client_name: campaign.slice(0, sep).trim(),
        day,
        amount_cents: amount,
        impressions,
        clicks,
        conversions,
      },
    };
  },
  schema: { spend: schema },
};
