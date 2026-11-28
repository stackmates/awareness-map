import { describe, expect, it } from "vitest";
import { checkDetect, gradeAgainstExpected } from "../../../test/adapter-harness.js";
import { adapter } from "./adapter.js";

describe("google-ads-csv adapter (Acceptance 1a)", () => {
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

  it("declared rules: totals row dropped, non-NZD quarantined, NZ$ amounts to cents", () => {
    const base = { Campaign: "Moana Bay Dental | X", "Campaign ID": "12", Day: "2026-02-01", Cost: "NZ$1,234.50", "Impr.": "1,000", Clicks: "10", Conversions: "1.50" };
    const t = (f: Partial<typeof base>) => adapter.transform({ pointer: "a.csv:4", fields: { ...base, ...f } });
    expect(t({})).toMatchObject({ kind: "row", row: { amount_cents: 123450, impressions: 1000, conversions: 1.5 } });
    expect(t({ Campaign: "Total: Account" })).toEqual({ kind: "drop", rule: "totals-row" });
    expect(t({ Cost: "A$10.00" })).toMatchObject({ kind: "quarantine", rule: "currency-nzd", field: "Cost" });
    expect(t({ Cost: "1,234.50" })).toMatchObject({ kind: "quarantine", rule: "amount-format", field: "Cost" });
  });
});
