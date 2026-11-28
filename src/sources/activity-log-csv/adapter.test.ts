import { describe, expect, it } from "vitest";
import { checkDetect, gradeAgainstExpected } from "../../../test/adapter-harness.js";
import { adapter } from "./adapter.js";

describe("activity-log-csv adapter (Acceptance 1a)", () => {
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

  it("declared rules: local D/M/YYYY HH:mm is handed to the framework as local wall time", () => {
    const fields = { Task: "Brief", Campaign: "C", Status: "Approved", "Changed at": "3/02/2026 09:05", "Changed by": "Ana W." };
    expect(adapter.transform({ pointer: "a.csv:2", fields })).toEqual({
      kind: "row",
      table: "workflow_event",
      row: { case_id: "C", activity: "Brief: Approved", at: "2026-02-03T09:05:00", resource: "Ana W." },
    });
    expect(adapter.transform({ pointer: "a.csv:2", fields: { ...fields, "Changed at": "3/02/2026 9am" } })).toMatchObject({ kind: "quarantine", rule: "date-format" });
  });
});
