import { z } from "zod";
import { dMonYDate, missing, storedNumberToMinor } from "../shared/formats.js";
import { cents, isoDay, text } from "../shared/schemas.js";
import { cell, readXlsx } from "../shared/xlsx.js";
import type { SourceAdapter, SourceRecord } from "../types.js";

const schema = z.strictObject({
  client_name: text,
  channel: text,
  flight_start: isoDay,
  flight_end: isoDay,
  budget_cents: cents,
});
type Row = z.infer<typeof schema>;

const COLS = { Channel: "A", "Campaign ID": "B", Start: "C", End: "D", "Budget (NZD)": "E", Notes: "F" } as const;

/**
 * The agency's media-plan workbook: one sheet per client.
 * Layout (declared, v1.0.0): A2 is `Client` and B2 (merged across) the client's name; row 4 holds
 * `Channel, Campaign ID, Flight (merged over two columns), Budget (NZD), Notes`, row 5 `Start, End`
 * under Flight; plan lines follow from row 6 until the sheet ends.
 * - Flight dates are text `D Mon YYYY`. Budget is a stored number in NZD, rounded to cents only when
 *   within 1e-6 of a whole cent.
 * - A sheet without this layout gives one quarantined record (rule sheet-layout) at its row 1.
 * - A line whose Channel starts with `Total` is a totals line: dropped (rule totals-row).
 * - The Campaign ID column is read but not loaded in slice 1 (plan_line has no campaign column).
 */
export const adapter: SourceAdapter<Row> = {
  id: "media-plan-xlsx",
  version: "1.0.0",
  describes: "Agency media-plan workbook, one sheet per client (XLSX)",
  detect(files) {
    for (const f of files) {
      if (!/\.xlsx$/i.test(f.name)) return { ok: false, reason: `${f.name}: not a .xlsx file` };
      const h = f.head;
      if (!(h[0] === 0x50 && h[1] === 0x4b && h[2] === 0x03 && h[3] === 0x04)) return { ok: false, reason: `${f.name}: not a zip-based workbook` };
    }
    return { ok: true };
  },
  *parse(file): Iterable<SourceRecord> {
    for (const sheet of readXlsx(file.bytes)) {
      const at = (row: number) => `${file.name}#${sheet.name}!${row}`;
      const layout =
        cell(sheet, "A", 2).trim() === "Client" &&
        cell(sheet, "A", 4).trim() === "Channel" &&
        cell(sheet, "B", 4).trim() === "Campaign ID" &&
        cell(sheet, "C", 4).trim() === "Flight" &&
        cell(sheet, "E", 4).trim() === "Budget (NZD)" &&
        cell(sheet, "C", 5).trim() === "Start" &&
        cell(sheet, "D", 5).trim() === "End";
      if (!layout) {
        yield { pointer: at(1), fields: { __layout: "missing" } };
        continue;
      }
      const client = cell(sheet, "B", 2);
      const last = Math.max(0, ...sheet.rows.keys());
      for (let r = 6; r <= last; r++) {
        const fields: Record<string, string> = { Client: client };
        let any = false;
        for (const [name, col] of Object.entries(COLS)) {
          const v = cell(sheet, col, r);
          fields[name] = v;
          if (v.trim() !== "") any = true;
        }
        if (any) yield { pointer: at(r), fields };
      }
    }
  },
  transform({ fields }) {
    if (fields.__layout) return { kind: "quarantine", rule: "sheet-layout", field: "sheet", reason: "sheet does not have the media-plan layout" };
    if (/^Total\b/i.test((fields.Channel ?? "").trim())) return { kind: "drop", rule: "totals-row" };
    const m = missing(fields, ["Client", "Channel", "Start", "End", "Budget (NZD)"]);
    if (m) return { kind: "quarantine", rule: "required", field: m, reason: "required field is empty" };
    const start = dMonYDate(fields.Start!);
    if (!start) return { kind: "quarantine", rule: "date-format", field: "Start", reason: "flight start is not D Mon YYYY" };
    const end = dMonYDate(fields.End!);
    if (!end) return { kind: "quarantine", rule: "date-format", field: "End", reason: "flight end is not D Mon YYYY" };
    if (end < start) return { kind: "quarantine", rule: "flight-order", field: "End", reason: "flight ends before it starts" };
    const budget = storedNumberToMinor(fields["Budget (NZD)"]!);
    if (budget === null) return { kind: "quarantine", rule: "amount-format", field: "Budget (NZD)", reason: "budget is not a stored number in whole cents" };
    return {
      kind: "row",
      table: "plan_line",
      row: { client_name: fields.Client!.trim(), channel: fields.Channel!.trim(), flight_start: start, flight_end: end, budget_cents: budget },
    };
  },
  schema: { plan_line: schema },
};
