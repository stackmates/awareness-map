import { createHash } from "node:crypto";

export const sha256 = (data: Uint8Array | string): string => createHash("sha256").update(data).digest("hex");

const byName = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** sha256 over the lines `<sha256 of file> <relative name>\n`, sorted by name. */
export function inputDigest(files: { name: string; sha256: string }[]): string {
  const sorted = [...files].sort((a, b) => byName(a.name, b.name));
  return sha256(sorted.map((f) => `${f.sha256} ${f.name}\n`).join(""));
}

/** First 16 hex of sha256(`<inputDigest>\n<adapter>@<version>`). */
export function preparedId(digest: string, adapterId: string, version: string): string {
  return sha256(`${digest}\n${adapterId}@${version}`).slice(0, 16);
}

/** `<source-id>:<first 12 hex of inputDigest>:<pointer>`. */
export function recordId(sourceId: string, digest: string, pointer: string): string {
  return `${sourceId}:${digest.slice(0, 12)}:${pointer}`;
}

/** A sha256 laid out as a UUID (8-4-4-4-12 from the first 32 hex). */
export function uuidFromHash(hex: string): string {
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

export const byString = byName;
