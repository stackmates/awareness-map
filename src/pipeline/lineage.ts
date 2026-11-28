import { join } from "node:path";
import { TOOL_NAME } from "../version.js";
import type { Context } from "./context.js";
import { sha256, uuidFromHash } from "./hash.js";
import { writeFileAtomically } from "./fsx.js";
import { stablePretty } from "./json.js";

export interface Dataset {
  name: string;
  sha256: string;
}

/**
 * OpenLineage-shaped START and COMPLETE (or FAIL) pair for one step (foundation 6).
 * runId = sha256(job + inputs + tool version) laid out as a UUID; eventTime comes from the clock port.
 */
export class LineageRun {
  readonly runId: string;
  private readonly events: unknown[] = [];
  constructor(
    private readonly ctx: Context,
    private readonly caseDir: string,
    private readonly file: string,
    readonly job: string,
    private readonly inputs: Dataset[],
  ) {
    const key = `${job}\n${inputs.map((d) => `${d.name}@${d.sha256}`).join("\n")}\n${ctx.toolVersion}`;
    this.runId = uuidFromHash(sha256(key));
  }

  private event(type: "START" | "COMPLETE" | "FAIL", outputs: Dataset[], extra?: Record<string, unknown>): unknown {
    const ds = (d: Dataset) => ({ namespace: "awareness-map-case", name: d.name, facets: { digest: { sha256: d.sha256 } } });
    return {
      eventType: type,
      eventTime: this.ctx.clock.now().toISOString(),
      producer: `${TOOL_NAME}@${this.ctx.toolVersion}`,
      schemaURL: "https://openlineage.io/spec/2-0-2/OpenLineage.json#/$defs/RunEvent",
      run: { runId: this.runId, facets: { tool: { name: TOOL_NAME, version: this.ctx.toolVersion, gitRevision: this.ctx.gitRevision }, ...(extra ?? {}) } },
      job: { namespace: TOOL_NAME, name: this.job },
      inputs: this.inputs.map(ds),
      outputs: outputs.map(ds),
    };
  }

  start(): void {
    this.events.push(this.event("START", []));
  }

  complete(outputs: Dataset[]): void {
    this.events.push(this.event("COMPLETE", outputs));
    this.write();
  }

  fail(message: string): void {
    this.events.push(this.event("FAIL", [], { errorMessage: { message } }));
    this.write();
  }

  private write(): void {
    writeFileAtomically(join(this.caseDir, "lineage", this.file), stablePretty(this.events));
  }
}
