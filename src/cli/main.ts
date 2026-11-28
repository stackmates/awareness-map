import { resolve } from "node:path";
import { CANONICAL_TABLES } from "../pipeline/canonical.js";
import { DEFAULT_TIME_ZONE, initCase } from "../pipeline/case.js";
import type { Context } from "../pipeline/context.js";
import { discover } from "../pipeline/discover.js";
import { Refusal } from "../pipeline/errors.js";
import { extract } from "../pipeline/extract.js";
import { load, writeRunNoteStarter } from "../pipeline/load.js";
import { supersede } from "../pipeline/supersede.js";
import { transform } from "../pipeline/transform.js";
import { TOOL_NAME } from "../version.js";

export const USAGE = `${TOOL_NAME}: extract as-is, discover, transform and load a business's exports (slice 1)

  ${TOOL_NAME} init      --case <dir> [--tz <IANA zone>]          (default zone ${DEFAULT_TIME_ZONE})
  ${TOOL_NAME} extract   --case <dir> <source-id> <path> [--max-mb <n>]
  ${TOOL_NAME} discover  --case <dir> <source-id>
  ${TOOL_NAME} transform --case <dir> [<source-id>]
  ${TOOL_NAME} load      --case <dir>
  ${TOOL_NAME} supersede --case <dir> <source-id> <old-input-digest> <new-input-digest>
  ${TOOL_NAME} run       --case <dir>

Exit codes: 0 success, 1 refusal (bad input or a guard), 2 internal fault.
No command calls a model or the network.`;

const COMMANDS: Record<string, { positional: [number, number]; flags: string[] }> = {
  init: { positional: [0, 0], flags: ["tz"] },
  extract: { positional: [2, 2], flags: ["max-mb"] },
  discover: { positional: [1, 1], flags: [] },
  transform: { positional: [0, 1], flags: [] },
  load: { positional: [0, 0], flags: [] },
  supersede: { positional: [3, 3], flags: [] },
  run: { positional: [0, 0], flags: [] },
};

interface Parsed {
  command: string;
  caseDir: string;
  positional: string[];
  flags: Record<string, string>;
}

function parse(argv: string[]): Parsed {
  const [command, ...rest] = argv;
  if (!command || command === "--help" || command === "-h" || command === "help") throw new Refusal(USAGE);
  const spec = COMMANDS[command];
  if (!spec) throw new Refusal(`unknown command: ${command}\n\n${USAGE}`);
  const flags: Record<string, string> = {};
  const positional: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!;
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      const name = eq > 0 ? a.slice(2, eq) : a.slice(2);
      const value = eq > 0 ? a.slice(eq + 1) : rest[++i];
      if (name !== "case" && !spec.flags.includes(name)) throw new Refusal(`unknown option for ${command}: --${name}`);
      if (value === undefined || value === "") throw new Refusal(`--${name} needs a value`);
      flags[name] = value;
    } else positional.push(a);
  }
  if (!flags.case) throw new Refusal(`${command} needs --case <dir>`);
  const [lo, hi] = spec.positional;
  if (positional.length < lo || positional.length > hi) throw new Refusal(`${command}: wrong number of arguments\n\n${USAGE}`);
  return { command, caseDir: resolve(flags.case), positional, flags };
}

async function runCommand(ctx: Context, p: Parsed): Promise<void> {
  const say = ctx.out;
  switch (p.command) {
    case "init": {
      const cfg = initCase(p.caseDir, p.flags.tz ?? DEFAULT_TIME_ZONE);
      say(`case created: ${p.caseDir} (time zone ${cfg.timeZone})`);
      return;
    }
    case "extract": {
      const maxMb = p.flags["max-mb"] === undefined ? 200 : Number(p.flags["max-mb"]);
      if (!Number.isFinite(maxMb) || maxMb <= 0) throw new Refusal("--max-mb must be a positive number");
      const [source, path] = p.positional as [string, string];
      const r = extract(ctx, p.caseDir, source, path, maxMb);
      say(r.noop ? `already landed: raw/${source}/${r.inputDigest} (no change)` : `landed ${r.files} file(s): raw/${source}/${r.inputDigest}`);
      return;
    }
    case "discover": {
      const source = p.positional[0]!;
      const profiles = await discover(p.caseDir, source);
      say(`profiled ${profiles.length} raw batch(es): out/discover-${source}.md`);
      return;
    }
    case "transform": {
      for (const o of transform(ctx, p.caseDir, p.positional[0])) {
        if (o.status === "prepared") {
          const c = o.counts!;
          say(`prepared ${o.source}/${o.preparedId}: read ${c.read}, prepared ${c.prepared}, quarantined ${c.quarantined}, dropped ${c.dropped}, duplicates ${c.duplicates}`);
        } else if (o.status === "up-to-date") say(`up to date ${o.source}/${o.preparedId}`);
        else say(`not transformed (${o.source} is discover-only): raw/${o.source}/${o.inputDigest.slice(0, 12)}`);
      }
      return;
    }
    case "load": {
      await doLoad(ctx, p.caseDir);
      return;
    }
    case "supersede": {
      const [source, oldD, newD] = p.positional as [string, string, string];
      const r = supersede(p.caseDir, source, oldD, newD);
      say(r.recorded ? `recorded: ${source} ${oldD.slice(0, 12)} is replaced by ${newD.slice(0, 12)}` : "already recorded (no change)");
      return;
    }
    case "run": {
      await runCommand(ctx, { ...p, command: "transform", positional: [] });
      await doLoad(ctx, p.caseDir);
      return;
    }
  }
}

async function doLoad(ctx: Context, caseDir: string): Promise<void> {
  const r = await load(ctx, caseDir);
  ctx.out(`loaded ${r.batches.length} prepared batch(es) into case.duckdb: ${CANONICAL_TABLES.map((t) => `${t} ${r.tables[t]}`).join(", ")}`);
  if (r.unmatchedClients.length > 0) ctx.out(`unmatched clients: ${r.unmatchedClients.join("; ")} (see out/load-summary.md)`);
  if (writeRunNoteStarter(caseDir)) ctx.out("wrote out/run-note.md starter");
}

/** Runs one command. Returns the exit code: 0 success, 1 refusal, 2 internal fault. */
export async function main(argv: string[], ctx: Context, err: (line: string) => void = (l) => process.stderr.write(l + "\n")): Promise<number> {
  if (argv.length === 1 && ["--help", "-h", "help"].includes(argv[0]!)) {
    ctx.out(USAGE);
    return 0;
  }
  try {
    await runCommand(ctx, parse(argv));
    return 0;
  } catch (e) {
    if (e instanceof Refusal) {
      err(`${TOOL_NAME}: ${e.message}`);
      return 1;
    }
    err(`${TOOL_NAME}: internal fault: ${e instanceof Error ? e.message : String(e)}`);
    return 2;
  }
}
