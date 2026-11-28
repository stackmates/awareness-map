/** Declared value formats shared by adapters. Pure; each returns null when the value is not in the format. */

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

function validYmd(y: number, m: number, d: number): string | null {
  if (m < 1 || m > 12 || d < 1 || y < 1900 || y > 2999) return null;
  const dim = new Date(Date.UTC(y, m, 0)).getUTCDate();
  if (d > dim) return null;
  return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** `YYYY-MM-DD`. */
export function isoDate(s: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s.trim());
  return m ? validYmd(Number(m[1]), Number(m[2]), Number(m[3])) : null;
}

/** `D/M/YYYY` (day first, as New Zealand writes it). */
export function dmyDate(s: string): string | null {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s.trim());
  return m ? validYmd(Number(m[3]), Number(m[2]), Number(m[1])) : null;
}

/** `D Mon YYYY`, e.g. `3 Feb 2026`. */
export function dMonYDate(s: string): string | null {
  const m = /^(\d{1,2}) ([A-Za-z]{3}) (\d{4})$/.exec(s.trim());
  if (!m) return null;
  const mon = MONTHS.indexOf(m[2]!.toLowerCase());
  return mon < 0 ? null : validYmd(Number(m[3]), mon + 1, Number(m[1]));
}

/** `D/M/YYYY HH:mm` local wall time to `YYYY-MM-DDTHH:mm:00`. */
export function dmyHmLocal(s: string): string | null {
  const m = /^(\d{1,2}\/\d{1,2}\/\d{4}) (\d{2}):(\d{2})$/.exec(s.trim());
  if (!m) return null;
  const d = dmyDate(m[1]!);
  const hh = Number(m[2]);
  const mm = Number(m[3]);
  if (!d || hh > 23 || mm > 59) return null;
  return `${d}T${m[2]}:${m[3]}:00`;
}

/** A decimal amount with at most two decimals, optional thousands separators when allowed, to integer minor units. */
export function decimalToMinor(s: string, opts: { thousands: boolean }): number | null {
  const t = s.trim();
  const re = opts.thousands ? /^(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?$/ : /^(\d+)(?:\.(\d{1,2}))?$/;
  const m = re.exec(t);
  if (!m) return null;
  const whole = Number(m[1]!.replace(/,/g, ""));
  const frac = Number((m[2] ?? "").padEnd(2, "0"));
  const v = whole * 100 + frac;
  return Number.isSafeInteger(v) ? v : null;
}

/** A stored spreadsheet number (as written in the cell XML) to minor units, when it is within 1e-6 of a whole cent. */
export function storedNumberToMinor(s: string): number | null {
  const t = s.trim();
  if (!/^-?\d+(\.\d+)?(E[+-]?\d+)?$/i.test(t)) return null;
  const v = Number(t) * 100;
  const r = Math.round(v);
  if (!Number.isFinite(v) || Math.abs(v - r) > 1e-6 || r < 0 || !Number.isSafeInteger(r)) return null;
  return r;
}

/** A non-negative integer, optionally with thousands separators. */
export function integer(s: string, opts: { thousands: boolean }): number | null {
  const t = s.trim();
  const re = opts.thousands ? /^(\d{1,3}(?:,\d{3})+|\d+)$/ : /^\d+$/;
  if (!re.test(t)) return null;
  const v = Number(t.replace(/,/g, ""));
  return Number.isSafeInteger(v) ? v : null;
}

/** A non-negative decimal with at most two decimals (e.g. Google Ads conversions `3.00`). */
export function decimal2(s: string): number | null {
  const t = s.trim();
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return null;
  return Number(t);
}

export function missing(fields: Record<string, string>, names: readonly string[]): string | null {
  for (const n of names) if ((fields[n] ?? "").trim() === "") return n;
  return null;
}
