import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { discover, isAmountValue, isDateValue, type ColumnProfile } from "../src/pipeline/discover.js";
import { cli, SOURCES_DIR, tempDir } from "./helpers.js";

async function caseWith(pairs: [string, string][]): Promise<string> {
  const dir = join(tempDir(), "case");
  expect((await cli(["init", "--case", dir])).code).toBe(0);
  for (const [s, p] of pairs) expect((await cli(["extract", "--case", dir, s, p])).code).toBe(0);
  return dir;
}

const col = (cols: ColumnProfile[], name: string): ColumnProfile => {
  const c = cols.find((x) => x.name === name);
  if (!c) throw new Error(`no column ${name}`);
  return c;
};

describe("discover (Acceptance 3)", () => {
  it("records type, null rate, distinct count, min/max and key, date and amount roles per column", async () => {
    const src = join(tempDir(), "orders.csv");
    writeFileSync(
      src,
      [
        "order_id,placed,amount,note,qty",
        "A1,2026-02-01,\"NZ$1,200.50\",,3",
        "A2,2026-02-02,$15.00,rush,4",
        "A3,2026-02-03,\"1,000\",,5",
        "A4,2026-02-04,12,,3",
      ].join("\n") + "\n",
    );
    const dir = await caseWith([["generic", src]]);
    const [batch] = await discover(dir, "generic");
    const t = batch!.tables[0]!;
    expect(t.rows).toBe(4);
    const id = col(t.columns, "order_id");
    expect(id).toMatchObject({ type: "VARCHAR", nullRate: 0, distinct: 4, min: "A1", max: "A4", candidateKey: true, date: false, amount: false });
    const placed = col(t.columns, "placed");
    expect(placed).toMatchObject({ type: "DATE", distinct: 4, min: "2026-02-01", max: "2026-02-04", candidateKey: true, date: true, amount: false });
    const note = col(t.columns, "note");
    expect(note).toMatchObject({ nullRate: 0.75, distinct: 1, candidateKey: false });
    const qty = col(t.columns, "qty");
    expect(qty).toMatchObject({ type: "BIGINT", distinct: 3, min: "3", max: "5", candidateKey: false, amount: true });
  });

  it("profiles the synthetic sources as exported, including title rows, D/M/YYYY dates, currency amounts and XLSX sheets", async () => {
    const dir = await caseWith([
      ["google-ads-csv", join(SOURCES_DIR, "google-ads-csv")],
      ["ledger-csv", join(SOURCES_DIR, "ledger-csv")],
      ["media-plan-xlsx", join(SOURCES_DIR, "media-plan-xlsx")],
    ]);
    const [g] = await discover(dir, "google-ads-csv");
    const gt = g!.tables[0]!;
    expect(gt.headerRow).toBe(3);
    expect(col(gt.columns, "Day")).toMatchObject({ date: true, nullRate: 1 / 43 });
    expect(col(gt.columns, "Cost")).toMatchObject({ amount: true, type: "VARCHAR" });

    const [l] = await discover(dir, "ledger-csv");
    const lt = l!.tables[0]!;
    expect(col(lt.columns, "Date")).toMatchObject({ date: true });
    expect(col(lt.columns, "Paid").date).toBe(true);
    // 12 of 13 amounts parse (one is TBC): 92%, under the 95% bar.
    expect(col(lt.columns, "Amount").amount).toBe(false);

    const [m] = await discover(dir, "media-plan-xlsx");
    expect(m!.tables.map((t) => t.sheet)).toEqual(["Kauri Ridge Bakery", "Tuatara Tool Hire", "Moana Bay Dental", "Pōhutukawa Lane Florist", "Kauri Ridge Bakery Q2"]);
    const first = m!.tables[0]!;
    expect(first.headerRow).toBe(4);
    expect(col(first.columns, "Budget (NZD)").amount).toBe(true);

    const md = readFileSync(join(dir, "out", "discover-ledger-csv.md"), "utf8");
    expect(md).toContain("| Date | ");
    expect(md).toMatch(/\| Amount \| VARCHAR \|/);
  });

  it("lists non-tabular files by name, size and type only", async () => {
    const src = join(tempDir(), "notes.pdf");
    writeFileSync(src, Buffer.from("%PDF-1.4 not really"));
    const dir = await caseWith([["generic", src]]);
    const [b] = await discover(dir, "generic");
    expect(b!.tables).toEqual([]);
    expect(b!.other).toEqual([{ file: "notes.pdf", bytes: 19, type: "pdf" }]);
  });

  it("role patterns are adapter-independent", () => {
    for (const v of ["2026-02-03", "3/02/2026", "03/2/2026", "3 Feb 2026", "2026-02-03T09:00:00Z"]) expect(isDateValue(v), v).toBe(true);
    for (const v of ["Feb 3", "2026/02/03", "tomorrow"]) expect(isDateValue(v), v).toBe(false);
    for (const v of ["NZ$1,234.50", "$5", "1,000", "12.5", "€3.20", "-4"]) expect(isAmountValue(v), v).toBe(true);
    for (const v of ["TBC", "1,23", "$$5", "12a"]) expect(isAmountValue(v), v).toBe(false);
  });

  it("refuses a source with no raw batches (exit 1)", async () => {
    const dir = await caseWith([]);
    expect((await cli(["discover", "--case", dir, "ledger-csv"])).code).toBe(1);
  });
});
