import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { Refusal } from "./errors.js";

/**
 * All-or-nothing write of a folder (foundation 3): build it in `<target>.tmp-<id>`, verify, then rename.
 * A failure removes the temporary folder and rethrows.
 */
export function writeFolderAtomically(target: string, id: string, build: (tmp: string) => void, verify: (tmp: string) => void): void {
  const tmp = `${target}.tmp-${id}`;
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(dirname(target), { recursive: true });
  mkdirSync(tmp);
  try {
    build(tmp);
    verify(tmp);
    if (existsSync(target)) {
      const old = `${target}.old-${id}`;
      rmSync(old, { recursive: true, force: true });
      renameSync(target, old);
      renameSync(tmp, target);
      rmSync(old, { recursive: true, force: true });
    } else {
      renameSync(tmp, target);
    }
  } catch (e) {
    rmSync(tmp, { recursive: true, force: true });
    throw e;
  }
}

/** Write one file atomically (temp file in the same folder, then rename). */
export function writeFileAtomically(path: string, data: string | Uint8Array): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp-write`;
  writeFileSync(tmp, data);
  renameSync(tmp, path);
}

export function writeReadOnly(path: string, data: string | Uint8Array): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, data);
  chmodSync(path, 0o444);
}

export interface InputFile {
  /** Relative to the input path, `/`-separated (basename for a single file). */
  name: string;
  abs: string;
  bytes: number;
}

/** A regular file or a folder of regular files. Symlinks, devices and other special files are refused. */
export function listInputFiles(path: string): InputFile[] {
  let st;
  try {
    st = lstatSync(path);
  } catch {
    throw new Refusal(`input not found: ${path}`);
  }
  if (st.isSymbolicLink()) throw new Refusal(`input is a symlink, refused: ${path}`);
  if (st.isFile()) {
    const name = path.split(/[\\/]/).pop()!;
    return [{ name, abs: path, bytes: st.size }];
  }
  if (!st.isDirectory()) throw new Refusal(`input is not a regular file or folder: ${path}`);
  const out: InputFile[] = [];
  const walk = (dir: string): void => {
    for (const ent of readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const abs = join(dir, ent.name);
      const rel = relative(path, abs).split(sep).join("/");
      if (ent.isSymbolicLink()) throw new Refusal(`symlink refused: ${rel}`);
      if (ent.isDirectory()) walk(abs);
      else if (ent.isFile()) out.push({ name: rel, abs, bytes: lstatSync(abs).size });
      else throw new Refusal(`not a regular file, refused: ${rel}`);
    }
  };
  walk(path);
  if (out.length === 0) throw new Refusal(`input folder has no files: ${path}`);
  return out;
}

/** A relative name the tool may write inside raw: no `..`, no absolute path, no backslash, no empty segment. */
export function safeRelativeName(name: string): boolean {
  if (name.length === 0 || name.startsWith("/") || name.includes("\\") || name.includes("\u0000")) return false;
  return name.split("/").every((s) => s !== "" && s !== "." && s !== "..");
}

export function listDirs(path: string): string[] {
  if (!existsSync(path)) return [];
  return readdirSync(path, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.includes(".tmp-") && !d.name.includes(".old-"))
    .map((d) => d.name)
    .sort();
}
