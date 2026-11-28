import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { contractYaml } from "../src/pipeline/contract-yaml.js";
import { ADAPTERS } from "../src/sources/registry.js";
import { ROOT } from "./helpers.js";

describe("data contracts (foundation 5)", () => {
  it("each adapter's contract.yaml is generated from its Zod schema and is up to date (run npm run contracts)", () => {
    for (const a of ADAPTERS.values()) {
      if (Object.keys(a.schema).length === 0) continue;
      const p = join(ROOT, "src", "sources", a.id, "contract.yaml");
      expect(existsSync(p), p).toBe(true);
      expect(readFileSync(p, "utf8")).toBe(contractYaml(a));
    }
  });

  it("adapters have valid ids and semver versions", () => {
    for (const a of ADAPTERS.values()) {
      expect(a.id).toMatch(/^[a-z0-9-]{1,40}$/);
      expect(a.version).toMatch(/^\d+\.\d+\.\d+$/);
    }
  });
});
