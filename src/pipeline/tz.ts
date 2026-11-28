/** Local wall time in an IANA zone to UTC. Pure; uses the runtime's time-zone data. */

export function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

function offsetMinutes(tz: string, utcMs: number): number {
  const f = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const p = Object.fromEntries(f.formatToParts(new Date(utcMs)).map((x) => [x.type, x.value]));
  const asUtc = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute), Number(p.second));
  return Math.round((asUtc - utcMs) / 60000);
}

export type LocalToUtc = { ok: true; utc: string } | { ok: false; reason: "nonexistent-local-time" | "ambiguous-local-time" | "bad-local-time" };

/** `YYYY-MM-DDTHH:mm:ss` local in `tz` to `YYYY-MM-DDTHH:mm:ssZ`. A time skipped or repeated by a clock change is refused, never guessed. */
export function localToUtc(local: string, tz: string): LocalToUtc {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})$/.exec(local);
  if (!m) return { ok: false, reason: "bad-local-time" };
  const wall = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6]));
  const candidates = new Set<number>();
  for (const probe of [wall - 36 * 3600_000, wall, wall + 36 * 3600_000]) {
    const off = offsetMinutes(tz, probe);
    const utc = wall - off * 60000;
    if (utc - wall + offsetMinutes(tz, utc) * 60000 === 0) candidates.add(utc);
  }
  if (candidates.size === 0) return { ok: false, reason: "nonexistent-local-time" };
  if (candidates.size > 1) return { ok: false, reason: "ambiguous-local-time" };
  const [utc] = [...candidates];
  return { ok: true, utc: new Date(utc!).toISOString().replace(/\.\d{3}Z$/, "Z") };
}
