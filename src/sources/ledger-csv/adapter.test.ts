import { describe, expect, it } from "vitest";
import { checkDetect, gradeAgainstExpected } from "../../../test/adapter-harness.js";
import { adapter } from "./adapter.js";

describe("ledger-csv adapter (Acceptance 1a)", () => {
  it("prepares the synthetic export exactly as the generator's answer key says", () => {
    gradeAgainstExpected(adapter);
  });

  it("detect accepts its own export and refuses the others", () => {
    checkDetect(adapter);
  });

  it("is pure: transforming the same record twice gives the same result", () => {
    const rec = { pointer: "x.csv:2", fields: {} as Record<string, string> };
    expect(adapter.transform(rec)).toEqual(adapter.transform(rec));
  });

  it("declared rules: D/M/YYYY dates, empty Paid is null, unknown Type quarantined", () => {
    const base = { Date: "3/02/2026", Client: "Tuatara Tool Hire", Type: "Retainer", Amount: "1,000.00", Paid: "" };
    const t = (f: Partial<typeof base>) => adapter.transform({ pointer: "l.csv:2", fields: { ...base, ...f } });
    expect(t({})).toMatchObject({ kind: "row", row: { issued_on: "2026-02-03", paid_on: null, amount_cents: 100000, kind: "retainer" } });
    expect(t({ Type: "Refund" })).toMatchObject({ kind: "quarantine", rule: "kind", field: "Type" });
    expect(t({ Date: "2026-02-03" })).toMatchObject({ kind: "quarantine", rule: "date-format", field: "Date" });
    expect(t({ Amount: "TBC" })).toMatchObject({ kind: "quarantine", rule: "amount-format", field: "Amount" });
  });
});
