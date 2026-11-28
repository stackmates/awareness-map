import { describe, expect, it } from "vitest";
import { checkDetect, gradeAgainstExpected } from "../../../test/adapter-harness.js";
import { adapter } from "./adapter.js";

describe("meta-ads-csv adapter (Acceptance 1a)", () => {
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

  it("declared rules: repeated header dropped; bad formats quarantined by field and rule", () => {
    const base = { "Campaign name": "Kauri Ridge Bakery | Test", "Campaign ID": "1", Day: "2026-02-01", "Amount spent (NZD)": "1.50", Impressions: "1", "Link clicks": "1", Results: "0" };
    const t = (f: Partial<typeof base>) => adapter.transform({ pointer: "a.csv:2", fields: { ...base, ...f } });
    expect(t({}).kind).toBe("row");
    expect(t({ "Campaign name": "Campaign name", "Campaign ID": "Campaign ID" })).toEqual({ kind: "drop", rule: "repeated-header" });
    expect(t({ Day: "1/02/2026" })).toMatchObject({ kind: "quarantine", rule: "date-format", field: "Day" });
    expect(t({ "Amount spent (NZD)": "1,234.50" })).toMatchObject({ kind: "quarantine", rule: "amount-format" });
    expect(t({ "Campaign name": "No client prefix" })).toMatchObject({ kind: "quarantine", rule: "campaign-name-client" });
    expect(t({ Results: "" })).toMatchObject({ kind: "quarantine", rule: "required", field: "Results" });
  });
});
