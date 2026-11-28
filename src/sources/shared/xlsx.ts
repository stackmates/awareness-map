/**
 * Synchronous XLSX reader for stored cell values only. Pure (node:zlib is computation only).
 *
 * Why not ExcelJS here: the adapter interface requires `parse` to be synchronous, and ExcelJS
 * only loads workbooks asynchronously. This reader keeps the contract's input rules: it reads
 * stored cell values, never evaluates formulas (a formula cell gives its cached value), ignores
 * macros and external links, and executes nothing. test/xlsx-reader.test.ts checks it against
 * ExcelJS on the fixture.
 */
import { inflateRawSync } from "node:zlib";

export class XlsxError extends Error {}

export interface Sheet {
  name: string;
  /** row number -> column letters -> stored value as text */
  rows: Map<number, Map<string, string>>;
  merges: string[];
}

const MAX_ENTRY_BYTES = 256 * 1024 * 1024;

function readZip(bytes: Uint8Array): Map<string, () => Uint8Array> {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = bytes.length - 22;
  const floor = Math.max(0, bytes.length - 22 - 65535);
  while (eocd >= floor && v.getUint32(eocd, true) !== 0x06054b50) eocd--;
  if (eocd < floor) throw new XlsxError("not a zip archive (no end of central directory)");
  const count = v.getUint16(eocd + 10, true);
  let p = v.getUint32(eocd + 16, true);
  if (count === 0xffff || p === 0xffffffff) throw new XlsxError("zip64 archives are not supported");
  const entries = new Map<string, () => Uint8Array>();
  const dec = new TextDecoder("utf-8");
  for (let n = 0; n < count; n++) {
    if (p + 46 > bytes.length || v.getUint32(p, true) !== 0x02014b50) throw new XlsxError("bad zip central directory");
    const flags = v.getUint16(p + 8, true);
    const method = v.getUint16(p + 10, true);
    const csize = v.getUint32(p + 20, true);
    const usize = v.getUint32(p + 24, true);
    const nameLen = v.getUint16(p + 28, true);
    const extraLen = v.getUint16(p + 30, true);
    const commentLen = v.getUint16(p + 32, true);
    const local = v.getUint32(p + 42, true);
    const name = dec.decode(bytes.subarray(p + 46, p + 46 + nameLen));
    p += 46 + nameLen + extraLen + commentLen;
    if (flags & 1) throw new XlsxError("encrypted zip entries are not supported");
    if (usize > MAX_ENTRY_BYTES) throw new XlsxError(`zip entry too large: ${name}`);
    entries.set(name, () => {
      if (v.getUint32(local, true) !== 0x04034b50) throw new XlsxError(`bad zip local header: ${name}`);
      const start = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true);
      const data = bytes.subarray(start, start + csize);
      if (method === 0) return data;
      if (method === 8) return new Uint8Array(inflateRawSync(data, { maxOutputLength: Math.max(usize, 1) }));
      throw new XlsxError(`unsupported zip compression method ${method}: ${name}`);
    });
  }
  return entries;
}

function unescapeXml(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (_, e: string) => {
    if (e === "amp") return "&";
    if (e === "lt") return "<";
    if (e === "gt") return ">";
    if (e === "quot") return '"';
    if (e === "apos") return "'";
    const code = e.startsWith("#x") ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return String.fromCodePoint(code);
  });
}

function attrs(s: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of s.matchAll(/([\w:]+)\s*=\s*"([^"]*)"/g)) out[m[1]!] = unescapeXml(m[2]!);
  return out;
}

/** Text of all <t> runs inside a fragment, ignoring phonetic runs. */
function textRuns(fragment: string): string {
  const clean = fragment.replace(/<rPh\b[\s\S]*?<\/rPh>/g, "");
  let out = "";
  for (const m of clean.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>|<t\b[^>]*\/>/g)) out += unescapeXml(m[1] ?? "");
  return out;
}

export function readXlsx(bytes: Uint8Array): Sheet[] {
  const zip = readZip(bytes);
  const dec = new TextDecoder("utf-8");
  const text = (name: string): string | null => {
    const get = zip.get(name);
    return get ? dec.decode(get()) : null;
  };
  const workbook = text("xl/workbook.xml");
  if (!workbook) throw new XlsxError("xl/workbook.xml not found");
  const rels = text("xl/_rels/workbook.xml.rels") ?? "";
  const targets = new Map<string, string>();
  for (const m of rels.matchAll(/<Relationship\b([^>]*)\/?>/g)) {
    const a = attrs(m[1]!);
    if (a.Id && a.Target) {
      const t = a.Target.startsWith("/") ? a.Target.slice(1) : `xl/${a.Target}`;
      targets.set(a.Id, t.replace(/\/\.\//g, "/"));
    }
  }
  const shared: string[] = [];
  const sst = text("xl/sharedStrings.xml");
  if (sst) for (const m of sst.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>|<si\b[^>]*\/>/g)) shared.push(textRuns(m[1] ?? ""));

  const sheets: Sheet[] = [];
  for (const m of workbook.matchAll(/<sheet\b([^>]*)\/?>/g)) {
    const a = attrs(m[1]!);
    const rid = a["r:id"] ?? Object.entries(a).find(([k]) => k.endsWith(":id"))?.[1];
    const name = a.name;
    if (!name || !rid) continue;
    const target = targets.get(rid);
    const xml = target ? text(target) : null;
    if (!xml) throw new XlsxError(`worksheet for sheet ${name} not found`);
    const rows = new Map<number, Map<string, string>>();
    for (const c of xml.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const ca = attrs(c[1]!);
      const ref = ca.r;
      if (!ref) continue;
      const rm = /^([A-Z]+)(\d+)$/.exec(ref);
      if (!rm) continue;
      const body = c[2] ?? "";
      let value: string;
      if (ca.t === "inlineStr") {
        value = textRuns(/<is\b[^>]*>([\s\S]*?)<\/is>/.exec(body)?.[1] ?? "");
      } else {
        const vm = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(body);
        if (!vm) continue;
        const raw = unescapeXml(vm[1]!);
        if (ca.t === "s") {
          const s = shared[Number(raw)];
          if (s === undefined) throw new XlsxError(`shared string ${raw} missing (sheet ${name}, cell ${ref})`);
          value = s;
        } else value = raw;
      }
      const row = Number(rm[2]);
      let r = rows.get(row);
      if (!r) rows.set(row, (r = new Map()));
      r.set(rm[1]!, value);
    }
    const merges = [...xml.matchAll(/<mergeCell\b([^>]*)\/?>/g)].map((x) => attrs(x[1]!).ref ?? "").filter(Boolean);
    sheets.push({ name, rows, merges });
  }
  return sheets;
}

export function cell(sheet: Sheet, col: string, row: number): string {
  return sheet.rows.get(row)?.get(col) ?? "";
}
