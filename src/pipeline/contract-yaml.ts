import { z } from "zod";
import type { SourceAdapter } from "../sources/types.js";
import { TOOL_NAME } from "../version.js";
import { CANONICAL_TABLES } from "./canonical.js";

/**
 * contract.yaml in Open Data Contract Standard v3 shape, generated from the adapter's Zod schema
 * (foundation 5). Zod decides validity; this file documents the same rules for readers. Never hand-edited:
 * `npm run contracts` writes it and test/contracts.test.ts fails when it is stale.
 */
type Json = { [k: string]: unknown };

const yamlScalar = (v: unknown): string => {
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  if (v === null) return "null";
  const s = String(v);
  return /^[A-Za-z0-9_][A-Za-z0-9_ .@/-]*$/.test(s) && !/^(true|false|null|yes|no|~)$/i.test(s) && !/^\d/.test(s) ? s : JSON.stringify(s);
};

function emit(v: unknown, indent: string): string[] {
  if (Array.isArray(v)) {
    if (v.length === 0) return [`${indent}[]`];
    const out: string[] = [];
    for (const item of v) {
      if (item && typeof item === "object" && !Array.isArray(item)) {
        const inner = emit(item, `${indent}  `);
        out.push(`${indent}- ${inner[0]!.trimStart()}`, ...inner.slice(1));
      } else out.push(`${indent}- ${yamlScalar(item)}`);
    }
    return out;
  }
  if (v && typeof v === "object") {
    const out: string[] = [];
    for (const [k, val] of Object.entries(v as Json)) {
      if (val === undefined) continue;
      if (val && typeof val === "object" && (!Array.isArray(val) || val.length > 0)) out.push(`${indent}${k}:`, ...emit(val, `${indent}  `));
      else out.push(`${indent}${k}: ${Array.isArray(val) ? "[]" : yamlScalar(val)}`);
    }
    return out;
  }
  return [`${indent}${yamlScalar(v)}`];
}

function property(name: string, s: Json, required: boolean): Json {
  let nullable = false;
  let t = s;
  if (Array.isArray(s.anyOf)) {
    const parts = s.anyOf as Json[];
    nullable = parts.some((p) => p.type === "null");
    t = parts.find((p) => p.type !== "null") ?? {};
  }
  const logicalType = t.type === "integer" ? "integer" : t.type === "number" ? "number" : t.type === "boolean" ? "boolean" : "string";
  const options: Json = {};
  if (typeof t.pattern === "string") options.pattern = t.pattern;
  if (typeof t.minLength === "number") options.minLength = t.minLength;
  if (typeof t.minimum === "number") options.minimum = t.minimum;
  if (typeof t.maximum === "number" && t.maximum !== Number.MAX_SAFE_INTEGER) options.maximum = t.maximum;
  if (Array.isArray(t.enum)) options.enum = t.enum;
  if (t.const !== undefined) options.enum = [t.const];
  return {
    name,
    logicalType,
    required: required && !nullable,
    ...(nullable ? { nullable: true } : {}),
    ...(Object.keys(options).length ? { logicalTypeOptions: options } : {}),
  };
}

export function contractYaml(adapter: SourceAdapter<any>): string {
  const schema: Json[] = [];
  for (const table of CANONICAL_TABLES) {
    const zs = adapter.schema[table];
    if (!zs) continue;
    const js = z.toJSONSchema(zs) as Json;
    const props = (js.properties ?? {}) as Record<string, Json>;
    const req = new Set((js.required ?? []) as string[]);
    schema.push({
      name: table,
      physicalType: "table",
      logicalType: "object",
      description: `Prepared ${table} rows written by ${adapter.id}@${adapter.version}; unknown fields are rejected.`,
      properties: Object.keys(props).map((k) => property(k, props[k]!, req.has(k))),
    });
  }
  const doc: Json = {
    apiVersion: "v3.0.2",
    kind: "DataContract",
    id: `${TOOL_NAME}/${adapter.id}`,
    name: adapter.id,
    version: adapter.version,
    status: "active",
    description: { purpose: adapter.describes, usage: "Prepared batches of this source are validated against the adapter's Zod schema; failing records are quarantined with a reason." },
    schema,
  };
  return `# Generated from the Zod schema in adapter.ts by \`npm run contracts\`. Do not edit by hand.\n${emit(doc, "").join("\n")}\n`;
}
