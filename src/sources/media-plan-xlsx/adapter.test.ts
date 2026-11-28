import { describe, expect, it } from "vitest";
import { checkDetect, gradeAgainstExpected } from "../../../test/adapter-harness.js";
import { adapter } from "./adapter.js";

describe("media-plan-xlsx adapter (Acceptance 1a)", () => {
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

  it("reads stored cell values the same as ExcelJS does (the generator's library)", async () => {
    const { readFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const ExcelJS = (await import("exceljs")).default;
    const { readXlsx } = await import("../shared/xlsx.js");
    const { SOURCES_DIR } = await import("../../../test/helpers.js");
    const bytes = readFileSync(join(SOURCES_DIR, "media-plan-xlsx", "Media plan 2026.xlsx"));
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(bytes as never);
    const ours = readXlsx(new Uint8Array(bytes));
    expect(ours.map((s) => s.name)).toEqual(wb.worksheets.map((w) => w.name));
    for (const ws of wb.worksheets) {
      const sheet = ours.find((s) => s.name === ws.name)!;
      ws.eachRow({ includeEmpty: false }, (row, r) => {
        row.eachCell({ includeEmpty: false }, (c) => {
          if (c.isMerged && c.master !== c) return;
          expect(sheet.rows.get(r)?.get(c.address.replace(/\d+$/, ""))).toBe(String(c.value));
        });
      });
      expect(sheet.merges.sort()).toEqual(Object.keys((ws as unknown as { _merges: Record<string, unknown> })._merges).map((k) => ((ws as unknown as { _merges: Record<string, { range: string }> })._merges[k]!.range)).sort());
    }
  });

  it("declared rules: D Mon YYYY flights, stored-number budget, flight order", () => {
    const base = { Client: "Kauri Ridge Bakery", Channel: "Meta", "Campaign ID": "", Start: "3 Feb 2026", End: "28 Feb 2026", "Budget (NZD)": "1234.5", Notes: "" };
    const t = (f: Partial<typeof base>) => adapter.transform({ pointer: "p.xlsx#S!6", fields: { ...base, ...f } });
    expect(t({})).toMatchObject({ kind: "row", row: { flight_start: "2026-02-03", budget_cents: 123450 } });
    expect(t({ End: "1 Feb 2026" })).toMatchObject({ kind: "quarantine", rule: "flight-order" });
    expect(t({ Start: "2026-02-03" })).toMatchObject({ kind: "quarantine", rule: "date-format", field: "Start" });
    expect(t({ "Budget (NZD)": "1234.567" })).toMatchObject({ kind: "quarantine", rule: "amount-format" });
    expect(adapter.transform({ pointer: "p.xlsx#Notes!1", fields: { __layout: "missing" } })).toMatchObject({ kind: "quarantine", rule: "sheet-layout" });
  });
});
