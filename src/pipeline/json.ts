/** Canonical JSON: keys sorted, strings NFC. */
export function canonical(v: unknown): unknown {
  if (typeof v === "string") return v.normalize("NFC");
  if (Array.isArray(v)) return v.map(canonical);
  if (v && typeof v === "object") {
    const o: Record<string, unknown> = {};
    for (const k of Object.keys(v as object).sort()) o[k] = canonical((v as Record<string, unknown>)[k]);
    return o;
  }
  return v;
}
export const stableLine = (v: unknown): string => JSON.stringify(canonical(v));
export const stablePretty = (v: unknown): string => JSON.stringify(canonical(v), null, 2) + "\n";
export const jsonl = (rows: unknown[]): string => rows.map((r) => stableLine(r) + "\n").join("");
