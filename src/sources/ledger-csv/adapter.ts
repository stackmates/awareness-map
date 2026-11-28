import { z } from "zod";
import { csvRecords, firstLines, sameCells } from "../shared/csv.js";
import { decimalToMinor, dmyDate, missing } from "../shared/formats.js";
import { cents, isoDay, text } from "../shared/schemas.js";
import type { SourceAdapter } from "../types.js";

export const HEADER = ["Date", "Client", "Type", "Amount", "Paid"] as const;
const schema = z.strictObject({
  client_name: text,
  kind: z.enum(["commission", "retainer"]),
  issued_on: isoDay,
  paid_on: isoDay.nullable(),
  amount_cents: cents,
});
type Row = z.infer<typeof schema>;

/**
 * Accounting / commission ledger export (CSV): `Date, Client, Type, Amount, Paid`.
 * Declared rules (v1.0.0):
 * - Date and Paid are `D/M/YYYY`; an empty Paid means not paid (null).
 * - Type is Commission or Retainer (any case). Amount is NZD (the ledger's only currency),
 *   a decimal with up to two places and optional thousands separators.
 */
export const adapter: SourceAdapter<Row> = {
  id: "ledger-csv",
  version: "1.0.0",
  describes: "Accounting / commission ledger export (CSV)",
  detect(files) {
    for (const f of files) {
      if (!/\.csv$/i.test(f.name)) return { ok: false, reason: `${f.name}: not a .csv file` };
      const [first] = firstLines(f.head, 1);
      if (!first || !sameCells(first, HEADER)) return { ok: false, reason: `${f.name}: first line is not the ledger header` };
    }
    return { ok: true };
  },
  parse(file) {
    return csvRecords(file, HEADER);
  },
  transform({ fields }) {
    if (fields.Date === "Date" && fields.Client === "Client") return { kind: "drop", rule: "repeated-header" };
    const extra = Object.keys(fields).find((k) => k.startsWith("__extra_"));
    if (extra) return { kind: "quarantine", rule: "row-shape", field: extra, reason: "more cells than the header" };
    const m = missing(fields, ["Date", "Client", "Type", "Amount"]);
    if (m) return { kind: "quarantine", rule: "required", field: m, reason: "required field is empty" };
    const issued = dmyDate(fields.Date!);
    if (!issued) return { kind: "quarantine", rule: "date-format", field: "Date", reason: "date is not D/M/YYYY" };
    const type = fields.Type!.trim().toLowerCase();
    if (type !== "commission" && type !== "retainer") return { kind: "quarantine", rule: "kind", field: "Type", reason: "type is not Commission or Retainer" };
    const amount = decimalToMinor(fields.Amount!, { thousands: true });
    if (amount === null) return { kind: "quarantine", rule: "amount-format", field: "Amount", reason: "amount is not a decimal like 1,234.50" };
    let paid: string | null = null;
    if ((fields.Paid ?? "").trim() !== "") {
      paid = dmyDate(fields.Paid!);
      if (!paid) return { kind: "quarantine", rule: "date-format", field: "Paid", reason: "paid date is not D/M/YYYY" };
    }
    return { kind: "row", table: "invoice_line", row: { client_name: fields.Client!.trim(), kind: type, issued_on: issued, paid_on: paid, amount_cents: amount } };
  },
  schema: { invoice_line: schema },
};
