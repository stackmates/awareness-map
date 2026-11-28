import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { TOOL_VERSION } from "../version.js";
import { type Clock, systemClock } from "./clock.js";

export interface Context {
  clock: Clock;
  toolVersion: string;
  gitRevision: string;
  out: (line: string) => void;
}

/** The tool's own git revision, read from its .git folder without running git; "unknown" when installed from a package. */
export function toolGitRevision(): string {
  try {
    let d = dirname(fileURLToPath(import.meta.url));
    for (let i = 0; i < 6; i++) {
      if (existsSync(join(d, "package.json"))) break;
      d = dirname(d);
    }
    const git = join(d, ".git");
    if (!existsSync(git)) return "unknown";
    const head = readFileSync(join(git, "HEAD"), "utf8").trim();
    if (!head.startsWith("ref: ")) return head;
    const ref = head.slice(5);
    if (existsSync(join(git, ref))) return readFileSync(join(git, ref), "utf8").trim();
    const packed = existsSync(join(git, "packed-refs")) ? readFileSync(join(git, "packed-refs"), "utf8") : "";
    const line = packed.split("\n").find((l) => l.endsWith(` ${ref}`));
    return line ? line.split(" ")[0]! : "unknown";
  } catch {
    return "unknown";
  }
}

export function defaultContext(out: (line: string) => void = (l) => process.stdout.write(l + "\n")): Context {
  return { clock: systemClock, toolVersion: TOOL_VERSION, gitRevision: toolGitRevision(), out };
}
