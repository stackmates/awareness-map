/** RFC 4180 CSV reader that keeps the 1-based physical line where each record starts. Pure. */
export interface CsvRecord {
  line: number;
  cells: string[];
}

export class CsvError extends Error {}

export function decodeText(bytes: Uint8Array): string {
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

export function parseCsv(text: string): CsvRecord[] {
  const out: CsvRecord[] = [];
  let line = 1;
  let i = 0;
  const n = text.length;
  while (i < n) {
    const start = line;
    const cells: string[] = [];
    let cell = "";
    let quoted = false;
    let atCellStart = true;
    let ended = false;
    while (i < n) {
      const ch = text[i]!;
      if (quoted) {
        if (ch === '"') {
          if (text[i + 1] === '"') {
            cell += '"';
            i += 2;
            continue;
          }
          quoted = false;
          i++;
          continue;
        }
        if (ch === "\n") line++;
        cell += ch;
        i++;
        continue;
      }
      if (ch === '"' && atCellStart) {
        quoted = true;
        atCellStart = false;
        i++;
        continue;
      }
      if (ch === ",") {
        cells.push(cell);
        cell = "";
        atCellStart = true;
        i++;
        continue;
      }
      if (ch === "\r" || ch === "\n") {
        i += ch === "\r" && text[i + 1] === "\n" ? 2 : 1;
        line++;
        ended = true;
        break;
      }
      cell += ch;
      atCellStart = false;
      i++;
    }
    if (quoted) throw new CsvError(`unterminated quoted field starting on line ${start}`);
    cells.push(cell);
    void ended;
    if (cells.length === 1 && cells[0] === "") continue; // blank line
    out.push({ line: start, cells });
  }
  return out;
}

/** The first line of a file head as CSV cells (for detect). */
export function firstLines(head: Uint8Array, count: number): string[][] {
  let text: string;
  try {
    text = new TextDecoder("utf-8").decode(head);
  } catch {
    return [];
  }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const lines = text.split(/\r?\n/).slice(0, count);
  const out: string[][] = [];
  for (const l of lines) {
    try {
      const recs = parseCsv(l);
      out.push(recs[0]?.cells ?? []);
    } catch {
      out.push([]);
    }
  }
  return out;
}

export const sameCells = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((v, i) => v.trim() === b[i]);

/** Builds a header-keyed field map. Missing cells are ""; extra cells go to `__extra_<n>`. */
export function fieldsOf(header: readonly string[], cells: readonly string[]): Record<string, string> {
  const f: Record<string, string> = {};
  header.forEach((h, i) => {
    f[h] = cells[i] ?? "";
  });
  for (let i = header.length; i < cells.length; i++) f[`__extra_${i + 1}`] = cells[i]!;
  return f;
}

/** Yields one record per data row after a header row found by `isHeader`. Rows before the header are preamble, not records. */
export function* csvRecords(
  file: { name: string; bytes: Uint8Array },
  header: readonly string[],
): Iterable<{ pointer: string; fields: Record<string, string> }> {
  const recs = parseCsv(decodeText(file.bytes));
  const at = recs.findIndex((r) => sameCells(r.cells, header));
  if (at < 0) throw new CsvError(`${file.name}: header row not found`);
  for (const r of recs.slice(at + 1)) {
    yield { pointer: `${file.name}:${r.line}`, fields: fieldsOf(header, r.cells) };
  }
}
