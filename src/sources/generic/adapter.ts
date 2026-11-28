import type { SourceAdapter } from "../types.js";

/** Lands any file so it can be discovered. Never transformed or loaded. */
export const adapter: SourceAdapter = {
  id: "generic",
  version: "1.0.0",
  describes: "Any file no adapter recognises: landed and discoverable, never transformed or loaded",
  detect() {
    return { ok: true };
  },
  parse() {
    return [];
  },
  transform() {
    return { kind: "drop", rule: "generic-not-transformed" };
  },
  schema: {},
};
