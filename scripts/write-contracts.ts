/** Writes src/sources/<id>/contract.yaml for every adapter with a schema, from its Zod schema. */
import { writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { contractYaml } from "../src/pipeline/contract-yaml.js";
import { ADAPTERS } from "../src/sources/registry.js";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
for (const a of ADAPTERS.values()) {
  if (Object.keys(a.schema).length === 0) continue;
  const p = join(root, "src", "sources", a.id, "contract.yaml");
  writeFileSync(p, contractYaml(a));
  console.log(`wrote ${p}`);
}
