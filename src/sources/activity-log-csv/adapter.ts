import { z } from "zod";
import { csvRecords, firstLines, sameCells } from "../shared/csv.js";
import { dmyHmLocal, missing } from "../shared/formats.js";
import { text, utcTimestamp } from "../shared/schemas.js";
import type { SourceAdapter } from "../types.js";

export const HEADER = ["Task", "Campaign", "Status", "Changed at", "Changed by"] as const;
const schema = z.strictObject({
  case_id: text,
  activity: text,
  at: utcTimestamp,
  resource: text,
});
type Row = z.infer<typeof schema>;

/**
 * Task-tool activity export (CSV): `Task, Campaign, Status, Changed at, Changed by`.
 * Declared rules (v1.0.0):
 * - case_id is the Campaign the line names; activity is `<Task>: <Status>`; resource is Changed by.
 * - Changed at is local wall time `D/M/YYYY HH:mm` in the case's time zone; the framework converts it to UTC.
 */
export const adapter: SourceAdapter<Row> = {
  id: "activity-log-csv",
  version: "1.0.0",
  describes: "Task-tool activity log export (CSV)",
  detect(files) {
    for (const f of files) {
      if (!/\.csv$/i.test(f.name)) return { ok: false, reason: `${f.name}: not a .csv file` };
      const [first] = firstLines(f.head, 1);
      if (!first || !sameCells(first, HEADER)) return { ok: false, reason: `${f.name}: first line is not the task activity header` };
    }
    return { ok: true };
  },
  parse(file) {
    return csvRecords(file, HEADER);
  },
  transform({ fields }) {
    if (fields.Task === "Task" && fields.Campaign === "Campaign") return { kind: "drop", rule: "repeated-header" };
    const extra = Object.keys(fields).find((k) => k.startsWith("__extra_"));
    if (extra) return { kind: "quarantine", rule: "row-shape", field: extra, reason: "more cells than the header" };
    const m = missing(fields, HEADER);
    if (m) return { kind: "quarantine", rule: "required", field: m, reason: "required field is empty" };
    const at = dmyHmLocal(fields["Changed at"]!);
    if (!at) return { kind: "quarantine", rule: "date-format", field: "Changed at", reason: "changed at is not D/M/YYYY HH:mm" };
    return {
      kind: "row",
      table: "workflow_event",
      row: { case_id: fields.Campaign!.trim(), activity: `${fields.Task!.trim()}: ${fields.Status!.trim()}`, at, resource: fields["Changed by"]!.trim() },
    };
  },
  schema: { workflow_event: schema },
};
