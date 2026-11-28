/**
 * Synthetic agency fixture generator (slice 1).
 *
 * Writes five sources in their native export shapes, with seeded defects, to
 * fixtures/synthetic-agency/sources/, and from the same seed the answer key to
 * fixtures/synthetic-agency/expected/.
 *
 * Rules:
 * - Fixed seed, invented names only (the lists below). No real business or person.
 * - This file must not import adapter or pipeline code (test/fixture.test.ts checks the
 *   import graph), so the adapters are graded against this generator's truth.
 *
 * Usage: npm run fixture [-- <out-dir>]   (default: fixtures/synthetic-agency)
 */
import { createHash } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ExcelJS from "exceljs";

export const SEED = 20261127;

// ---------- seeded randomness ----------
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
let rand = mulberry32(SEED);
const int = (lo: number, hi: number): number => lo + Math.floor(rand() * (hi - lo + 1));
const digits = (n: number): string => {
  let s = String(int(1, 9));
  while (s.length < n) s += String(int(0, 9));
  return s;
};

// ---------- invented names ----------
const CLIENTS = {
  kauri: "Kauri Ridge Bakery",
  tuatara: "Tuatara Tool Hire",
  moana: "Moana Bay Dental",
  pohutukawa: "Pōhutukawa Lane Florist",
} as const;
type ClientId = keyof typeof CLIENTS;
/** The same client as `kauri`, spelled another way on a second media-plan sheet (seeded defect). */
const KAURI_SECOND_SPELLING = "Kauri Ridge Bakery Ltd.";
const PEOPLE = ["Ana W.", "Sam R.", "Jo K.", "Mere T."];

interface Campaign {
  platform: "meta" | "google";
  id: string;
  client: ClientId;
  name: string;
  inPlan: boolean;
}
const buildCampaigns = (): Campaign[] => [
  { platform: "meta", id: "1202" + digits(14), client: "kauri", name: `${CLIENTS.kauri} | Summer Loaves`, inPlan: true },
  { platform: "meta", id: "1202" + digits(14), client: "tuatara", name: `${CLIENTS.tuatara} | Trade Days`, inPlan: true },
  { platform: "meta", id: "1202" + digits(14), client: "moana", name: `${CLIENTS.moana} | New Patients`, inPlan: false },
  { platform: "meta", id: "1202" + digits(14), client: "pohutukawa", name: `${CLIENTS.pohutukawa} | Valentines`, inPlan: false },
  { platform: "google", id: digits(11), client: "kauri", name: `${CLIENTS.kauri} | Search - Brand`, inPlan: true },
  { platform: "google", id: digits(11), client: "moana", name: `${CLIENTS.moana} | Search - Implants`, inPlan: true },
  { platform: "google", id: digits(11), client: "tuatara", name: `${CLIENTS.tuatara} | Search, Hire`, inPlan: true },
];
let CAMPAIGNS: Campaign[] = [];

const DAYS: string[] = [];
for (let d = 1; d <= 14; d++) DAYS.push(`2026-02-${String(d).padStart(2, "0")}`);
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// ---------- helpers ----------
const sha256 = (b: Uint8Array | string): string => createHash("sha256").update(b).digest("hex");
function csvField(v: string): string {
  return /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}
function csvLine(cells: string[]): string {
  return cells.map(csvField).join(",");
}
function money(cents: number, opts: { thousands: boolean }): string {
  const whole = Math.floor(cents / 100);
  const frac = String(cents % 100).padStart(2, "0");
  const w = opts.thousands ? whole.toLocaleString("en-US") : String(whole);
  return `${w}.${frac}`;
}
const thousands = (n: number): string => n.toLocaleString("en-US");
const dmy = (iso: string): string => {
  const [y, m, d] = iso.split("-");
  return `${Number(d)}/${m}/${y}`;
};
const dMonY = (iso: string): string => {
  const [y, m, d] = iso.split("-");
  return `${Number(d)} ${MONTHS[Number(m) - 1]} ${y}`;
};
function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === "object") {
    const o: Record<string, unknown> = {};
    for (const k of Object.keys(v as object).sort()) o[k] = sortKeys((v as Record<string, unknown>)[k]);
    return o;
  }
  return v;
}
const json = (v: unknown): string => JSON.stringify(sortKeys(v), null, 2) + "\n";
const byString = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
/** Same rule as the contract: lower case, NFC, punctuation removed, spaces collapsed, trimmed. */
function clientKey(name: string): string {
  return name
    .normalize("NFC")
    .toLowerCase()
    .replace(/[\p{P}\p{S}]/gu, "")
    .replace(/\s+/g, " ")
    .trim();
}

interface ExpectedRow {
  recordId: string;
  pointer: string;
  table: string;
  row: Record<string, unknown>;
}
interface SourceTruth {
  sourceId: string;
  fileName: string;
  bytes: Uint8Array;
  rows: { pointer: string; table: string; row: Record<string, unknown> }[];
  quarantine: { pointer: string; rule: string; field: string }[];
  drops: { pointer: string; rule: string }[];
  duplicates: string[]; // pointers
  read: number;
}

// ---------- meta-ads-csv ----------
function makeMeta(): SourceTruth {
  const lines = [csvLine(["Campaign name", "Campaign ID", "Day", "Amount spent (NZD)", "Impressions", "Link clicks", "Results"])];
  const t: SourceTruth = { sourceId: "meta-ads-csv", fileName: "meta-ads-export.csv", bytes: new Uint8Array(), rows: [], quarantine: [], drops: [], duplicates: [], read: 0 };
  for (const c of CAMPAIGNS.filter((c) => c.platform === "meta")) {
    for (const day of DAYS) {
      const cents = int(1500, 18000);
      const impressions = int(800, 12000);
      const clicks = int(5, Math.floor(impressions / 40));
      const results = int(0, Math.max(1, Math.floor(clicks / 6)));
      lines.push(csvLine([c.name, c.id, day, money(cents, { thousands: false }), String(impressions), String(clicks), String(results)]));
      t.rows.push({
        pointer: `${t.fileName}:${lines.length}`,
        table: "spend",
        row: {
          campaign_key: `meta:${c.id}`, platform: "meta", campaign_name: c.name, client_name: CLIENTS[c.client].normalize("NFC"),
          day, amount_cents: cents, impressions, clicks, conversions: results,
        },
      });
      t.read++;
    }
  }
  t.bytes = new TextEncoder().encode(lines.join("\n") + "\n");
  return t;
}

// ---------- google-ads-csv ----------
function makeGoogle(): SourceTruth {
  const t: SourceTruth = { sourceId: "google-ads-csv", fileName: "Campaign report.csv", bytes: new Uint8Array(), rows: [], quarantine: [], drops: [], duplicates: [], read: 0 };
  const lines = ["Campaign report", csvLine(["1 February 2026 - 14 February 2026"]), csvLine(["Campaign", "Campaign ID", "Day", "Cost", "Impr.", "Clicks", "Conversions"])];
  let totCents = 0, totImpr = 0, totClicks = 0, totConv = 0;
  const usdCampaign = CAMPAIGNS.filter((c) => c.platform === "google")[1]!;
  for (const c of CAMPAIGNS.filter((c) => c.platform === "google")) {
    for (const day of DAYS) {
      const cents = int(900, 250000);
      const impressions = int(200, 9000);
      const clicks = int(3, Math.floor(impressions / 25));
      const conv = int(0, Math.max(1, Math.floor(clicks / 8)));
      const usd = c === usdCampaign && day === "2026-02-09";
      const cost = `${usd ? "US$" : "NZ$"}${money(cents, { thousands: true })}`;
      lines.push(csvLine([c.name, c.id, day, cost, thousands(impressions), thousands(clicks), `${conv}.00`]));
      const pointer = `${t.fileName}:${lines.length}`;
      t.read++;
      if (usd) {
        t.quarantine.push({ pointer, rule: "currency-nzd", field: "Cost" });
        continue;
      }
      totCents += cents; totImpr += impressions; totClicks += clicks; totConv += conv;
      t.rows.push({
        pointer,
        table: "spend",
        row: {
          campaign_key: `google:${c.id}`, platform: "google", campaign_name: c.name, client_name: CLIENTS[c.client].normalize("NFC"),
          day, amount_cents: cents, impressions, clicks, conversions: conv,
        },
      });
    }
  }
  lines.push(csvLine(["Total: Account", "--", "", `NZ$${money(totCents, { thousands: true })}`, thousands(totImpr), thousands(totClicks), `${totConv}.00`]));
  t.drops.push({ pointer: `${t.fileName}:${lines.length}`, rule: "totals-row" });
  t.read++;
  t.bytes = new TextEncoder().encode(lines.join("\r\n") + "\r\n");
  return t;
}

// ---------- media-plan-xlsx ----------
interface PlanLine { channel: string; campaignId: string; start: string; end: string; budgetCents: number; notes: string }
async function makePlan(): Promise<SourceTruth> {
  const t: SourceTruth = { sourceId: "media-plan-xlsx", fileName: "Media plan 2026.xlsx", bytes: new Uint8Array(), rows: [], quarantine: [], drops: [], duplicates: [], read: 0 };
  const camp = (client: ClientId, platform: "meta" | "google"): Campaign => CAMPAIGNS.find((c) => c.client === client && c.platform === platform && c.inPlan)!;
  const budget = (): number => int(20, 400) * 2500;
  const sheets: { sheet: string; client: string; lines: PlanLine[] }[] = [
    { sheet: CLIENTS.kauri, client: CLIENTS.kauri, lines: [
      { channel: "Meta", campaignId: camp("kauri", "meta").id, start: "2026-02-01", end: "2026-02-28", budgetCents: budget(), notes: "Always on" },
      { channel: "Google Search", campaignId: camp("kauri", "google").id, start: "2026-02-01", end: "2026-03-31", budgetCents: budget(), notes: "" },
    ] },
    { sheet: CLIENTS.tuatara, client: CLIENTS.tuatara, lines: [
      { channel: "Meta", campaignId: camp("tuatara", "meta").id, start: "2026-02-03", end: "2026-02-24", budgetCents: budget(), notes: "Trade days push" },
      { channel: "Google Search", campaignId: camp("tuatara", "google").id, start: "2026-02-01", end: "2026-02-28", budgetCents: budget(), notes: "" },
    ] },
    { sheet: CLIENTS.moana, client: CLIENTS.moana, lines: [
      { channel: "Google Search", campaignId: camp("moana", "google").id, start: "2026-02-01", end: "2026-04-30", budgetCents: budget(), notes: "" },
    ] },
    { sheet: CLIENTS.pohutukawa, client: CLIENTS.pohutukawa, lines: [
      { channel: "Print", campaignId: "", start: "2026-02-07", end: "2026-02-14", budgetCents: budget(), notes: "Local paper, Valentines" },
    ] },
    { sheet: "Kauri Ridge Bakery Q2", client: KAURI_SECOND_SPELLING, lines: [
      { channel: "Meta", campaignId: "", start: "2026-04-01", end: "2026-05-31", budgetCents: budget() + 50, notes: "Autumn range, to be set up" },
    ] },
  ];
  const wb = new ExcelJS.Workbook();
  wb.creator = "make-fixture";
  wb.created = new Date(Date.UTC(2026, 0, 15));
  wb.modified = new Date(Date.UTC(2026, 0, 15));
  for (const s of sheets) {
    const ws = wb.addWorksheet(s.sheet);
    ws.getCell("A1").value = "Media plan 2026";
    ws.mergeCells("A1:F1");
    ws.getCell("A2").value = "Client";
    ws.getCell("B2").value = s.client;
    ws.mergeCells("B2:F2");
    ws.getCell("A4").value = "Channel";
    ws.getCell("B4").value = "Campaign ID";
    ws.getCell("C4").value = "Flight";
    ws.mergeCells("C4:D4");
    ws.getCell("E4").value = "Budget (NZD)";
    ws.getCell("F4").value = "Notes";
    ws.getCell("C5").value = "Start";
    ws.getCell("D5").value = "End";
    let r = 6;
    for (const l of s.lines) {
      ws.getCell(`A${r}`).value = l.channel;
      if (l.campaignId) ws.getCell(`B${r}`).value = l.campaignId;
      ws.getCell(`C${r}`).value = dMonY(l.start);
      ws.getCell(`D${r}`).value = dMonY(l.end);
      ws.getCell(`E${r}`).value = l.budgetCents / 100;
      if (l.notes) ws.getCell(`F${r}`).value = l.notes;
      t.rows.push({
        pointer: `${t.fileName}#${s.sheet}!${r}`,
        table: "plan_line",
        row: { client_name: s.client.normalize("NFC"), channel: l.channel, flight_start: l.start, flight_end: l.end, budget_cents: l.budgetCents },
      });
      t.read++;
      r++;
    }
  }
  t.bytes = fixZipTimes(new Uint8Array(await wb.xlsx.writeBuffer()));
  return t;
}

/** The zip writer stamps entries with the current time; pin every entry to 1 Jan 2026 00:00 so the file is reproducible. */
function fixZipTimes(b: Uint8Array): Uint8Array {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const dosDate = ((2026 - 1980) << 9) | (1 << 5) | 1;
  let eocd = b.length - 22;
  while (eocd >= 0 && v.getUint32(eocd, true) !== 0x06054b50) eocd--;
  if (eocd < 0) throw new Error("not a zip");
  const count = v.getUint16(eocd + 10, true);
  let p = v.getUint32(eocd + 16, true);
  for (let n = 0; n < count; n++) {
    if (v.getUint32(p, true) !== 0x02014b50) throw new Error("bad central directory");
    v.setUint16(p + 12, 0, true);
    v.setUint16(p + 14, dosDate, true);
    const local = v.getUint32(p + 42, true);
    v.setUint16(local + 10, 0, true);
    v.setUint16(local + 12, dosDate, true);
    p += 46 + v.getUint16(p + 28, true) + v.getUint16(p + 30, true) + v.getUint16(p + 32, true);
  }
  return b;
}

// ---------- ledger-csv ----------
function makeLedger(): SourceTruth {
  const t: SourceTruth = { sourceId: "ledger-csv", fileName: "ledger.csv", bytes: new Uint8Array(), rows: [], quarantine: [], drops: [], duplicates: [], read: 0 };
  const lines = [csvLine(["Date", "Client", "Type", "Amount", "Paid"])];
  const ids = Object.keys(CLIENTS) as ClientId[];
  // The ledger writes one client's name decomposed (NFD), as some accounting exports do.
  const written = (c: ClientId): string => (c === "pohutukawa" ? CLIENTS[c].normalize("NFD") : CLIENTS[c]);
  type L = { date: string; client: ClientId; kind: "retainer" | "commission"; cents: number | null; paid: string | null };
  const entries: L[] = [];
  for (const month of ["2026-01", "2026-02"]) {
    for (const c of ids) {
      const date = `${month}-01`;
      const paid = month === "2026-02" && c === "moana" ? null : `${month}-${String(int(10, 27)).padStart(2, "0")}`;
      entries.push({ date, client: c, kind: "retainer", cents: int(8, 30) * 12500, paid });
    }
  }
  for (const c of ids) entries.push({ date: "2026-02-15", client: c, kind: "commission", cents: c === "pohutukawa" ? null : int(5000, 90000), paid: null });
  let dupDone = false;
  for (const e of entries) {
    const cells = [dmy(e.date), written(e.client), e.kind === "retainer" ? "Retainer" : "Commission", e.cents === null ? "TBC" : money(e.cents, { thousands: true }), e.paid ? dmy(e.paid) : ""];
    const times = !dupDone && e.client === "tuatara" && e.kind === "retainer" && e.date === "2026-02-01" ? 2 : 1;
    for (let i = 0; i < times; i++) {
      lines.push(csvLine(cells));
      const pointer = `${t.fileName}:${lines.length}`;
      t.read++;
      if (i === 1) {
        t.duplicates.push(pointer);
        dupDone = true;
        continue;
      }
      if (e.cents === null) {
        t.quarantine.push({ pointer, rule: "amount-format", field: "Amount" });
        continue;
      }
      t.rows.push({
        pointer,
        table: "invoice_line",
        row: { client_name: CLIENTS[e.client].normalize("NFC"), kind: e.kind, issued_on: e.date, paid_on: e.paid, amount_cents: e.cents },
      });
    }
  }
  t.bytes = new TextEncoder().encode(lines.join("\n") + "\n");
  return t;
}

// ---------- activity-log-csv ----------
function makeActivity(): SourceTruth {
  const t: SourceTruth = { sourceId: "activity-log-csv", fileName: "task-activity.csv", bytes: new Uint8Array(), rows: [], quarantine: [], drops: [], duplicates: [], read: 0 };
  const steps: [string, string][] = [
    ["Brief", "Received"], ["Brief", "Approved"], ["Creative", "In progress"], ["Creative", "In review"], ["Creative", "Approved"], ["Launch", "Done"],
  ];
  type E = { localMinutes: number; task: string; campaign: string; status: string; by: string };
  const events: E[] = [];
  // Local wall time in Pacific/Auckland. 20 Jan to 6 Feb 2026 is all NZDT (UTC+13), no DST change.
  const base = Date.UTC(2026, 0, 20, 0, 0) / 60000; // minutes, as if local midnight 20 Jan
  for (const c of CAMPAIGNS) {
    let m = base + int(0, 3) * 1440 + int(8 * 60, 11 * 60);
    for (const [task, status] of steps) {
      events.push({ localMinutes: m, task, campaign: c.name, status, by: PEOPLE[int(0, PEOPLE.length - 1)]! });
      m += int(1, 2) * 1440 + int(-90, 180);
      const hour = Math.floor((m % 1440) / 60);
      if (hour < 8) m += (8 - hour) * 60;
      if (hour >= 18) m -= (hour - 17) * 60;
    }
  }
  events.sort((a, b) => a.localMinutes - b.localMinutes || byString(a.campaign, b.campaign));
  const lines = [csvLine(["Task", "Campaign", "Status", "Changed at", "Changed by"])];
  for (const e of events) {
    const local = new Date(e.localMinutes * 60000);
    const iso = local.toISOString().slice(0, 10);
    const hm = local.toISOString().slice(11, 16);
    lines.push(csvLine([e.task, e.campaign, e.status, `${dmy(iso)} ${hm}`, e.by]));
    const utc = new Date((e.localMinutes - 13 * 60) * 60000).toISOString().replace(/\.000Z$/, "Z");
    t.rows.push({
      pointer: `${t.fileName}:${lines.length}`,
      table: "workflow_event",
      row: { case_id: e.campaign, activity: `${e.task}: ${e.status}`, at: utc, resource: e.by },
    });
    t.read++;
  }
  t.bytes = new TextEncoder().encode(lines.join("\n") + "\n");
  return t;
}

// ---------- answer key ----------
function inputDigest(files: { name: string; sha256: string }[]): string {
  const sorted = [...files].sort((a, b) => byString(a.name, b.name));
  return sha256(sorted.map((f) => `${f.sha256} ${f.name}\n`).join(""));
}

export async function makeFixture(outDir: string): Promise<void> {
  rand = mulberry32(SEED);
  CAMPAIGNS = buildCampaigns();
  const truths = [makeMeta(), makeGoogle(), await makePlan(), makeLedger(), makeActivity()];
  rmSync(join(outDir, "sources"), { recursive: true, force: true });
  rmSync(join(outDir, "expected"), { recursive: true, force: true });
  const canonical: Record<string, Record<string, unknown>[]> = { client: [], campaign: [], spend: [], plan_line: [], invoice_line: [], workflow_event: [] };
  const named: { key: string; name: string; recordId: string; source: string }[] = [];
  const campaigns = new Map<string, { recordId: string; row: Record<string, unknown> }>();
  for (const t of truths) {
    const srcDir = join(outDir, "sources", t.sourceId);
    mkdirSync(srcDir, { recursive: true });
    writeFileSync(join(srcDir, t.fileName), t.bytes);
    const fileSha = sha256(t.bytes);
    const digest = inputDigest([{ name: t.fileName, sha256: fileSha }]);
    const rid = (pointer: string): string => `${t.sourceId}:${digest.slice(0, 12)}:${pointer}`;
    const exp = join(outDir, "expected", t.sourceId);
    mkdirSync(exp, { recursive: true });
    const rows: ExpectedRow[] = t.rows.map((r) => ({ recordId: rid(r.pointer), pointer: r.pointer, table: r.table, row: r.row })).sort((a, b) => byString(a.recordId, b.recordId));
    writeFileSync(join(exp, "input.json"), json({ source: t.sourceId, inputDigest: digest, files: [{ name: t.fileName, sha256: fileSha, bytes: t.bytes.length }] }));
    writeFileSync(join(exp, "rows.json"), json(rows));
    writeFileSync(join(exp, "quarantine.json"), json(t.quarantine.map((q) => ({ recordId: rid(q.pointer), rule: q.rule, field: q.field })).sort((a, b) => byString(a.recordId, b.recordId))));
    writeFileSync(join(exp, "drops.json"), json(t.drops.map((d) => ({ recordId: rid(d.pointer), rule: d.rule })).sort((a, b) => byString(a.recordId, b.recordId))));
    writeFileSync(join(exp, "duplicates.json"), json(t.duplicates.map(rid).sort(byString)));
    writeFileSync(join(exp, "counts.json"), json({ read: t.read, prepared: t.rows.length, quarantined: t.quarantine.length, dropped: t.drops.length, duplicates: t.duplicates.length }));

    for (const r of rows) {
      const row = r.row;
      const base = { source_record_id: r.recordId };
      if (typeof row.client_name === "string") named.push({ key: clientKey(row.client_name), name: row.client_name, recordId: r.recordId, source: t.sourceId });
      if (r.table === "spend") {
        canonical.spend!.push({ ...base, campaign_key: row.campaign_key, day: row.day, amount_cents: row.amount_cents, impressions: row.impressions, clicks: row.clicks, conversions: row.conversions });
        const prev = campaigns.get(row.campaign_key as string);
        if (!prev || r.recordId < prev.recordId) {
          campaigns.set(row.campaign_key as string, { recordId: r.recordId, row: { source_record_id: r.recordId, campaign_key: row.campaign_key, client_key: clientKey(row.client_name as string), platform: row.platform, name: row.campaign_name } });
        }
      } else if (r.table === "plan_line") {
        canonical.plan_line!.push({ ...base, plan_line_id: r.recordId, client_key: clientKey(row.client_name as string), channel: row.channel, flight_start: row.flight_start, flight_end: row.flight_end, budget_cents: row.budget_cents });
      } else if (r.table === "invoice_line") {
        canonical.invoice_line!.push({ ...base, invoice_line_id: r.recordId, client_key: clientKey(row.client_name as string), kind: row.kind, issued_on: row.issued_on, paid_on: row.paid_on, amount_cents: row.amount_cents });
      } else if (r.table === "workflow_event") {
        canonical.workflow_event!.push({ ...base, event_id: r.recordId, case_id: row.case_id, activity: row.activity, at: row.at, resource: row.resource });
      }
    }
  }
  canonical.campaign = [...campaigns.values()].map((c) => c.row);

  const aliases: Record<string, string> = { [clientKey(KAURI_SECOND_SPELLING)]: clientKey(CLIENTS.kauri) };
  const clientTable = (alias: Record<string, string>) => {
    const m = new Map<string, { name: string; recordId: string; sources: Set<string> }>();
    for (const n of named) {
      const key = alias[n.key] ?? n.key;
      const prev = m.get(key);
      if (!prev) m.set(key, { name: n.name, recordId: n.recordId, sources: new Set([n.source]) });
      else {
        prev.sources.add(n.source);
        if (n.recordId < prev.recordId) { prev.name = n.name; prev.recordId = n.recordId; }
      }
    }
    const rows = [...m.entries()].map(([k, v]) => ({ client_key: k, name: v.name, source_record_id: v.recordId })).sort((a, b) => byString(a.client_key, b.client_key));
    const unmatched = [...m.entries()].filter(([, v]) => v.sources.size === 1).map(([k]) => k).sort(byString);
    return { rows, unmatched };
  };
  const plain = clientTable({});
  canonical.client = plain.rows;

  const keyOf: Record<string, (r: Record<string, unknown>) => string> = {
    client: (r) => r.client_key as string,
    campaign: (r) => r.campaign_key as string,
    spend: (r) => `${r.campaign_key}\u0000${r.day}`,
    plan_line: (r) => r.plan_line_id as string,
    invoice_line: (r) => r.invoice_line_id as string,
    workflow_event: (r) => r.event_id as string,
  };
  const cdir = join(outDir, "expected", "canonical");
  mkdirSync(cdir, { recursive: true });
  for (const [table, rows] of Object.entries(canonical)) {
    rows.sort((a, b) => byString(keyOf[table]!(a), keyOf[table]!(b)));
    writeFileSync(join(cdir, `${table}.json`), json(rows));
  }
  const aliased = clientTable(aliases);
  const adir = join(outDir, "expected", "canonical-with-aliases");
  mkdirSync(adir, { recursive: true });
  writeFileSync(join(adir, "client.json"), json(aliased.rows));
  writeFileSync(
    join(adir, "plan_line.json"),
    json(canonical.plan_line!.map((r) => ({ ...r, client_key: aliases[r.client_key as string] ?? r.client_key }))),
  );
  writeFileSync(join(outDir, "expected", "load.json"), json({ unmatchedClients: plain.unmatched, unmatchedClientsWithAliases: aliased.unmatched }));
  writeFileSync(
    join(outDir, "aliases.yaml"),
    "# Client aliases for the synthetic agency case: written by the engineer, read by load.\n" +
      `- from: ${KAURI_SECOND_SPELLING}\n  to: ${CLIENTS.kauri}\n`,
  );
  writeFileSync(
    join(outDir, "expected", "defects.json"),
    json({
      seed: SEED,
      defects: [
        { source: "meta-ads-csv", defect: "campaign ids absent from the media plan", campaignKeys: CAMPAIGNS.filter((c) => c.platform === "meta" && !c.inPlan).map((c) => `meta:${c.id}`), checkedIn: "later slice (plan vs actual); slice 1 loads both" },
        { source: "google-ads-csv", defect: "totals row", handling: "dropped by rule totals-row" },
        { source: "google-ads-csv", defect: "one row in USD", handling: "quarantined by rule currency-nzd" },
        { source: "media-plan-xlsx", defect: "one client spelled two ways across sheets", spellings: [CLIENTS.kauri, KAURI_SECOND_SPELLING], handling: "separate clients, listed as unmatched, until aliases.yaml maps them" },
        { source: "ledger-csv", defect: "one line duplicated exactly", handling: "kept once, second listed in duplicates" },
        { source: "ledger-csv", defect: "one amount TBC", handling: "quarantined by rule amount-format" },
        { source: "ledger-csv", defect: "one client name written in Unicode NFD", handling: "stored as NFC" },
      ],
    }),
  );
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  const out = resolve(process.argv[2] ?? join(root, "fixtures", "synthetic-agency"));
  await makeFixture(out);
  console.log(`fixture written to ${out}`);
}
