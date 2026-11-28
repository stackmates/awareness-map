import { appendFileSync, existsSync, mkdirSync, openSync, readFileSync, readSync, closeSync } from "node:fs";
import { join, resolve } from "node:path";
import { z } from "zod";
import { adapterFor } from "../sources/registry.js";
import { SOURCE_ID } from "../sources/types.js";
import { openCase } from "./case.js";
import type { Context } from "./context.js";
import { Refusal } from "./errors.js";
import { listInputFiles, safeRelativeName, writeFolderAtomically, writeReadOnly } from "./fsx.js";
import { inputDigest, sha256 } from "./hash.js";
import { stableLine, stablePretty } from "./json.js";

export const HEAD_BYTES = 64 * 1024;

export const rawManifestSchema = z.object({
  schema: z.literal("raw-manifest@1"),
  source: z.string(),
  inputDigest: z.string().regex(/^[0-9a-f]{64}$/),
  files: z.array(z.object({ name: z.string(), sha256: z.string(), bytes: z.number() })),
  acceptedBy: z.string(),
});
export type RawManifest = z.infer<typeof rawManifestSchema>;

export function readRawManifest(batchDir: string): RawManifest {
  const parsed = rawManifestSchema.safeParse(JSON.parse(readFileSync(join(batchDir, "manifest.json"), "utf8")));
  if (!parsed.success) throw new Refusal(`raw manifest is not valid: ${batchDir}`);
  return parsed.data;
}

function readHead(path: string): Uint8Array {
  const fd = openSync(path, "r");
  try {
    const buf = Buffer.alloc(HEAD_BYTES);
    const n = readSync(fd, buf, 0, HEAD_BYTES, 0);
    return new Uint8Array(buf.subarray(0, n));
  } finally {
    closeSync(fd);
  }
}

export interface ExtractResult {
  inputDigest: string;
  noop: boolean;
  files: number;
}

/** Lands the input's bytes as-is in raw/<source-id>/<inputDigest>/ with a manifest; files are written read-only (foundations 1, 2). */
export function extract(ctx: Context, caseDir: string, sourceId: string, inputPath: string, maxMb = 200): ExtractResult {
  const dir = resolve(caseDir);
  openCase(dir);
  if (!SOURCE_ID.test(sourceId)) throw new Refusal(`source id must match [a-z0-9-]{1,40}: ${sourceId}`);
  const adapter = adapterFor(sourceId);
  if (!adapter) throw new Refusal(`no adapter for source id ${sourceId} (use generic to land a file for discovery only)`);
  const files = listInputFiles(resolve(inputPath));
  for (const f of files) if (!safeRelativeName(f.name)) throw new Refusal(`file name refused: ${f.name}`);
  const total = files.reduce((s, f) => s + f.bytes, 0);
  if (total > maxMb * 1024 * 1024) throw new Refusal(`input is ${Math.ceil(total / 1024 / 1024)} MB, over the ${maxMb} MB limit (raise it with --max-mb)`);

  const detected = adapter.detect(files.map((f) => ({ name: f.name, head: readHead(f.abs) })));
  if (!detected.ok) throw new Refusal(`${sourceId} does not accept this input: ${detected.reason}`);

  const contents = files.map((f) => {
    const bytes = new Uint8Array(readFileSync(f.abs));
    return { name: f.name, bytes, sha256: sha256(bytes) };
  });
  const digest = inputDigest(contents);
  const target = join(dir, "raw", sourceId, digest);
  const manifest: RawManifest = {
    schema: "raw-manifest@1",
    source: sourceId,
    inputDigest: digest,
    files: [...contents].sort((a, b) => (a.name < b.name ? -1 : 1)).map((c) => ({ name: c.name, sha256: c.sha256, bytes: c.bytes.length })),
    acceptedBy: `${adapter.id}@${adapter.version}`,
  };

  const log = (outcome: string): void => {
    mkdirSync(join(dir, "log"), { recursive: true });
    appendFileSync(
      join(dir, "log", "extract.jsonl"),
      stableLine({ at: ctx.clock.now().toISOString(), source: sourceId, inputDigest: digest, path: resolve(inputPath), files: files.length, outcome }) + "\n",
    );
  };

  if (existsSync(target)) {
    const existing = readRawManifest(target);
    if (existing.inputDigest !== digest) throw new Refusal(`raw batch folder does not match its manifest: ${target}`);
    log("already-landed");
    return { inputDigest: digest, noop: true, files: files.length };
  }

  writeFolderAtomically(
    target,
    digest.slice(0, 16),
    (tmp) => {
      for (const c of contents) writeReadOnly(join(tmp, "files", c.name), c.bytes);
      writeReadOnly(join(tmp, "manifest.json"), stablePretty(manifest));
    },
    (tmp) => {
      for (const c of contents) {
        if (sha256(readFileSync(join(tmp, "files", c.name))) !== c.sha256) throw new Error(`landed file does not match its hash: ${c.name}`);
      }
    },
  );
  log("landed");
  return { inputDigest: digest, noop: false, files: files.length };
}

/** Re-hashes every raw file of a batch against its manifest; refuses naming the first file that changed. */
export function verifyRawBatch(batchDir: string, manifest: RawManifest): void {
  for (const f of manifest.files) {
    const p = join(batchDir, "files", f.name);
    if (!existsSync(p)) throw new Refusal(`raw file missing: ${manifest.source}/${manifest.inputDigest.slice(0, 12)}/${f.name}`);
    if (sha256(readFileSync(p)) !== f.sha256) throw new Refusal(`raw file changed since it was landed: ${manifest.source}/${manifest.inputDigest.slice(0, 12)}/${f.name}`);
  }
}
