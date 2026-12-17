// R&D cost (admin panel, Business > R&D cost; owner, Dec 17 2026: "all cost that goes to testing through anything (fal,
// Higgsfield, etc, absolutely everything we use) to run tests and iterate our product ... historically, current and
// future ... a bar graph coloured per tool, with misc in its own colour ... weekly by default, options for 2 weeks,
// monthly").
//
// What counts as R&D, in this order (each studio_costs row is counted once):
//   1. rows of our own accounts (admin emails, @tradvio.com, @clone8.io, STUDIO_INTERNAL_EMAILS): every test run in the app;
//   2. rows a test thread booked by hand (source "r&d …", writer "<name>-thread", "manual" or "rnd-…"), e.g. lab runs
//      outside the app (scripts/rnd-cost.mjs books them);
//   3. rows of runs re-run as tests (studio_jobs.options.via = "test-rerun"), whoever's run it was;
//   4. bills the owner enters on the page (studio_rnd_bills): subscriptions and top-ups bought for testing, such as the
//      Higgsfield web plan or Claude. A monthly bill counts its price once per billing period (start day to the same
//      day next month), spread evenly over that period's days; a one-off counts on its day.
// Not R&D: customers' runs, company running costs (fixed Render bill, Stripe fees, the ElevenLabs plan remainder) and
// background work with no person on it (Content performance reads).
//
// Days are Pacific days. The forecast is the last 28 days' metered R&D per day (per vendor) plus the bills that will run.
import type { Express, Request, Response } from "express";
import type { SupabaseClient } from "@supabase/supabase-js";
import { isInternalEmail, isStudioAdmin } from "./studio-admin-auth.js";

export type Grain = "week" | "2week" | "month";
export type RndRow = { spent_at: string; provider: string; product?: string | null; source?: string | null; tool?: string | null; writer?: string | null; usd: number | string; user_id?: string | null; job_id?: string | null };
export type RndBill = { id: string; vendor: string; label: string; usd: number | string; cadence: "monthly" | "once"; starts_on: string; ends_on: string | null; note: string | null };

/** Fixed colour slots, in order (colour follows the vendor, never its rank). The first four always keep their colour;
 *  the rest do at 3 % of the total or more; anything else is "Other". */
export const VENDORS: Array<{ key: string; label: string }> = [
  { key: "anthropic", label: "Claude (Anthropic)" }, { key: "higgsfield", label: "Higgsfield" }, { key: "fal", label: "fal.ai" },
  { key: "elevenlabs", label: "ElevenLabs" }, { key: "aws", label: "AWS Lambda renders" }, { key: "render", label: "Render worker time" },
  { key: "youtube_proxy", label: "YouTube proxy (IPRoyal)" },
];
const NAMED = new Set(VENDORS.map((v) => v.key));
/** The main AI vendors keep their own colour however small they are (owner, Dec 17 2026: fal "def should be here"). */
const ALWAYS = new Set(["anthropic", "higgsfield", "fal", "elevenlabs"]);
const ALIAS: Record<string, string> = { elevenlabs_scribe: "elevenlabs", claude: "anthropic", iproyal: "youtube_proxy", lambda: "aws", "fal.ai": "fal", falai: "fal" };
export const vendorKey = (p: string | null | undefined) => { const k = String(p ?? "unknown").trim().toLowerCase(); return ALIAS[k] ?? k; };
const OTHER_NAMES: Record<string, string> = { zernio: "Zernio", groq_whisper: "Groq Whisper", modal: "Modal", scrapecreators: "ScrapeCreators", monid: "Monid", openai: "OpenAI", kling: "Kling", replicate: "Replicate", nvidia: "NVIDIA" };
export const vendorLabel = (k: string) => VENDORS.find((v) => v.key === k)?.label ?? OTHER_NAMES[k] ?? k.replace(/[_-]+/g, " ").replace(/^./, (c) => c.toUpperCase());

/** Rows a thread booked by hand. */
export const bookedByHand = (r: Pick<RndRow, "source" | "writer">) => { const s = String(r.source ?? "").toLowerCase(), w = String(r.writer ?? "").toLowerCase(); return s.startsWith("r&d") || s.startsWith("rnd") || w.endsWith("-thread") || w === "manual" || w.startsWith("rnd-"); };
/** Which of the four rules counts a row, or null when it is not R&D. */
export function rndReason(r: RndRow, internal: Set<string>, reruns: Set<string>): "our_account" | "booked" | "test_rerun" | null {
  if (r.user_id && internal.has(r.user_id)) return "our_account";
  if (bookedByHand(r)) return "booked";
  if (r.job_id && reruns.has(r.job_id)) return "test_rerun";
  return null;
}

// ---- days (Pacific) ---------------------------------------------------------------------------------------------
const PT = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit" });
export const ptDay = (iso: string | number | Date) => PT.format(new Date(iso));
const D = (day: string) => Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10));
const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const addDays = (d: string, n: number) => day(D(d) + n * 86400_000);
const daysBetween = (a: string, b: string) => Math.round((D(b) - D(a)) / 86400_000); // b exclusive
const monthStart = (d: string) => `${d.slice(0, 7)}-01`;
const nextMonth = (d: string) => { const y = +d.slice(0, 4), m = +d.slice(5, 7); return m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, "0")}-01`; };
/** The same day of the month k months later, clamped to that month's last day. */
const monthsAfter = (d: string, k: number) => { const y = +d.slice(0, 4), m = +d.slice(5, 7) - 1 + k, dd = +d.slice(8, 10); const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate(); return day(Date.UTC(y, m, Math.min(dd, last))); };
const monday = (d: string) => addDays(d, -((new Date(D(d)).getUTCDay() + 6) % 7));
const ANCHOR = "2026-11-09"; // a Monday; two-week periods are counted from it so they never shift
/** The period [start, end) holding a day. */
export function periodOf(d: string, g: Grain): { start: string; end: string } {
  if (g === "month") return { start: monthStart(d), end: nextMonth(d) };
  const m = monday(d);
  if (g === "week") return { start: m, end: addDays(m, 7) };
  const k = Math.floor(daysBetween(ANCHOR, m) / 14); const s = addDays(ANCHOR, k * 14); return { start: s, end: addDays(s, 14) };
}
const nextPeriod = (p: { end: string }, g: Grain) => periodOf(p.end, g);
const short = (d: string) => new Date(D(d)).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
export function periodLabel(p: { start: string; end: string }, g: Grain) {
  if (g === "month") return new Date(D(p.start)).toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" });
  return `${short(p.start)} – ${short(addDays(p.end, -1))}`;
}

/** A bill's dollars on each day of [from, to). Monthly: its price spread over each calendar month's days. */
export function billDays(b: RndBill, from: string, to: string): Map<string, number> {
  const out = new Map<string, number>(), usd = Math.max(0, Number(b.usd) || 0);
  if (!usd) return out;
  if (b.cadence === "once") { if (b.starts_on >= from && b.starts_on < to) out.set(b.starts_on, usd); return out; }
  // billing periods run from the start day to the same day next month (Nov 28 -> Dec 28; a 31st clamps to the month's
  // last day); each period's price is spread over its own days, so a period always adds up to the price paid
  const endEx = b.ends_on ? addDays(b.ends_on, 1) : to, e = endEx < to ? endEx : to;
  for (let k = 0; ; k++) {
    const ps = monthsAfter(b.starts_on, k), pe = monthsAfter(b.starts_on, k + 1); if (ps >= e) break;
    const per = usd / daysBetween(ps, pe);
    for (let d = ps > from ? ps : from; d < pe && d < e; d = addDays(d, 1)) out.set(d, per);
  }
  return out;
}

const r2 = (v: number) => Math.round(v * 100) / 100, r4 = (v: number) => Math.round(v * 1e4) / 1e4;
type Split = Record<string, number>;
const add = (m: Split, k: string, v: number) => { m[k] = (m[k] ?? 0) + v; };
const sum = (m: Split) => Object.values(m).reduce((a, v) => a + v, 0);

export type RndPeriod = { start: string; end: string; label: string; kind: "past" | "current" | "forecast"; days: number; elapsed_days: number;
  by: Split; forecast_by: Split; metered: number; bills: number; total: number; forecast: number };
export type RndView = ReturnType<typeof buildRnd>;

/** Everything the page shows. Pure: the route reads, this counts. `today` is a Pacific day. */
export function buildRnd(rows: RndRow[], bills: RndBill[], o: { grain: Grain; today: string; internal: Set<string>; reruns: Set<string>; ahead?: number; window?: number; billsReady?: boolean; truncated?: boolean }) {
  const g = o.grain, today = o.today, ahead = o.ahead ?? (g === "month" ? 3 : 4), windowDays = o.window ?? 28;
  // 1. the R&D rows, by day and vendor
  const daily = new Map<string, Split>(), purpose = new Map<string, { usd: number; rows: number; last: string; kind: string }>(), reasons: Split = {};
  const recent = new Map<string, { day: string; vendor: string; what: string; usd: number; rows: number }>();
  let first: string | null = null;
  const feeds: Record<string, { last: string; usd: number }> = {}; // where the rows came from, for the "what is counted" card
  for (const r of rows) {
    const why = rndReason(r, o.internal, o.reruns); if (!why) continue;
    const usd = Number(r.usd) || 0; if (usd <= 0) continue;
    const d = ptDay(r.spent_at), v = vendorKey(r.provider);
    if (d > today) continue;
    if (!first || d < first) first = d;
    add(daily.get(d) ?? (daily.set(d, {}), daily.get(d)!), v, usd);
    add(reasons, why, usd);
    const feed = why === "booked" ? "booked" : why === "test_rerun" ? "rerun" : String(r.writer ?? "backend") === "backend" ? "app" : "workers";
    const f = feeds[feed] ?? (feeds[feed] = { last: d, usd: 0 }); f.usd += usd; if (d > f.last) f.last = d;
    const what = why === "booked" ? threadName(r.writer, r.source) : toolName(r.tool);
    const p = purpose.get(what) ?? { usd: 0, rows: 0, last: d, kind: why === "booked" ? "booked" : "app" }; p.usd += usd; p.rows++; if (d > p.last) p.last = d; purpose.set(what, p);
    const rk = `${d}|${v}|${what}`; const x = recent.get(rk) ?? { day: d, vendor: v, what, usd: 0, rows: 0 }; x.usd += usd; x.rows++; recent.set(rk, x);
  }
  // 2. bills, from the earliest of the ledger and the bills, through the forecast
  const billStart = bills.reduce<string | null>((a, b) => (!a || b.starts_on < a ? b.starts_on : a), null);
  const start = [first, billStart].filter(Boolean).sort()[0] ?? today;
  const firstP = periodOf(start, g);
  const periods: Array<{ start: string; end: string }> = []; let cur = periodOf(today, g);
  for (let p = firstP; p.start <= cur.start; p = nextPeriod(p, g)) periods.push(p);
  for (let i = 0, p = cur; i < ahead; i++) { p = nextPeriod(p, g); periods.push(p); }
  const horizon = periods[periods.length - 1].end;
  const billDaily = new Map<string, Split>();
  for (const b of bills) for (const [d, usd] of billDays(b, start, horizon)) add(billDaily.get(d) ?? (billDaily.set(d, {}), billDaily.get(d)!), vendorKey(b.vendor), usd);
  // 3. the run rate: the last `windowDays` full days (yesterday back), per vendor; fewer days when the ledger is younger
  const rateFrom = [addDays(today, -windowDays), first ?? today].sort().reverse()[0], rateDays = Math.max(1, daysBetween(rateFrom, today));
  const rate: Split = {};
  for (let d = rateFrom; d < today; d = addDays(d, 1)) for (const [v, usd] of Object.entries(daily.get(d) ?? {})) add(rate, v, usd / rateDays);
  // 4. the periods
  const out: RndPeriod[] = periods.map((p) => {
    const kind = p.end <= today ? "past" : p.start > today ? "forecast" : "current";
    const by: Split = {}, fb: Split = {}; let metered = 0, billUsd = 0, elapsed = 0;
    for (let d = p.start; d < p.end; d = addDays(d, 1)) {
      if (d <= today) { elapsed++; for (const [v, usd] of Object.entries(daily.get(d) ?? {})) { add(by, v, usd); metered += usd; } for (const [v, usd] of Object.entries(billDaily.get(d) ?? {})) { add(by, v, usd); billUsd += usd; } }
      else { for (const [v, usd] of Object.entries(rate)) add(fb, v, usd); for (const [v, usd] of Object.entries(billDaily.get(d) ?? {})) add(fb, v, usd); }
    }
    const round = (m: Split) => Object.fromEntries(Object.entries(m).map(([k, v]) => [k, r4(v)]).filter(([, v]) => (v as number) > 0));
    return { ...p, label: periodLabel(p, g), kind, days: daysBetween(p.start, p.end), elapsed_days: elapsed, by: round(by), forecast_by: round(fb), metered: r2(metered), bills: r2(billUsd), total: r2(sum(by)), forecast: r2(sum(fb)) };
  });
  // 5. which vendors get a colour: the fixed seven, when they are at least 3 % of everything shown; the rest is Other
  // (what was spent decides the colours; the forecast only follows them)
  const tot: Split = {}, fc: Split = {}; for (const p of out) { for (const [k, v] of Object.entries(p.by)) add(tot, k, v); for (const [k, v] of Object.entries(p.forecast_by)) add(fc, k, v); }
  for (const k of Object.keys(fc)) if (!(k in tot)) tot[k] = 0;
  const grand = sum(tot);
  const shown = VENDORS.filter((v) => (tot[v.key] ?? 0) > 0 && (ALWAYS.has(v.key) || (tot[v.key] ?? 0) >= grand * 0.03)).map((v) => v.key);
  const other = Object.keys(tot).filter((k) => !shown.includes(k)).sort((a, b) => (tot[b] ?? 0) - (tot[a] ?? 0));
  const complete = out.filter((p) => p.kind === "past"), last = complete[complete.length - 1] ?? null, current = out.find((p) => p.kind === "current")!;
  const lastFour = complete.slice(-4);
  const allTime = out.reduce((a, p) => a + p.total, 0);
  return {
    grain: g, today, first_day: first, start, rate_window_days: rateDays, bills_ready: o.billsReady !== false, truncated: !!o.truncated,
    vendors: [...shown.map((k) => ({ key: k, label: vendorLabel(k), slot: VENDORS.findIndex((v) => v.key === k) + 1, usd: r2(tot[k] ?? 0), forecast_usd: r2(fc[k] ?? 0) })),
      ...(other.length ? [{ key: "other", label: "Other", slot: 0, usd: r2(other.reduce((a, k) => a + (tot[k] ?? 0), 0)), forecast_usd: r2(other.reduce((a, k) => a + (fc[k] ?? 0), 0)), parts: other.filter((k) => (tot[k] ?? 0) > 0).map((k) => ({ key: k, label: vendorLabel(k), usd: r2(tot[k] ?? 0) })) }] : [])],
    periods: out,
    totals: {
      all_time: r2(allTime), current_so_far: current.total, current_projected: r2(current.total + current.forecast), last_period: last?.total ?? null,
      avg_period: lastFour.length ? r2(lastFour.reduce((a, p) => a + p.total, 0) / lastFour.length) : null,
      next_period: out.find((p) => p.kind === "forecast")?.forecast ?? null, per_day: r2(sum(rate)),
      metered_all_time: r2(out.reduce((a, p) => a + p.metered, 0)), bills_all_time: r2(out.reduce((a, p) => a + p.bills, 0)),
    },
    feeds: Object.fromEntries(Object.entries(feeds).map(([k, v]) => [k, { last: v.last, usd: r2(v.usd) }])),
    reasons: Object.fromEntries(Object.entries(reasons).map(([k, v]) => [k, r2(v)])),
    purposes: [...purpose.entries()].map(([what, p]) => ({ what, usd: r2(p.usd), rows: p.rows, last: p.last, kind: p.kind })).sort((a, b) => b.usd - a.usd).slice(0, 40),
    recent: [...recent.values()].sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : b.usd - a.usd)).slice(0, 60).map((x) => ({ ...x, usd: r4(x.usd), vendor_label: vendorLabel(x.vendor) })),
    bills: bills.map((b) => ({ ...b, usd: Number(b.usd), vendor_label: vendorLabel(vendorKey(b.vendor)), active: b.cadence === "monthly" ? !b.ends_on || b.ends_on >= today : b.starts_on <= today })),
  };
}

const TOOL: Record<string, string> = { instrument: "Instruments (models one by one)", look_examples: "Look examples", social: "Posting (Zernio)", cast_content: "Cast content", kage_motion: "AI Stories / Kage", clips: "Clips", clip_hook: "Viral Hook", recast: "Recast / Swap", swap: "Swap", anime: "Anime Studio", captions: "Captions", post_captions: "Post captions", longform: "Films", ad_studio: "Ad Studio", tiktok_shop: "TikTok Shop Studio", product_ads: "Product Ads" };
export const toolName = (t: string | null | undefined) => (t ? TOOL[t] ?? t.replace(/[_-]+/g, " ").replace(/^./, (c) => c.toUpperCase()) : "Other app runs");
const WORD: Record<string, string> = { tiktok: "TikTok", ai: "AI", ugc: "UGC", ad: "Ad", ads: "Ads", hf: "Higgsfield", fal: "fal" };
const words = (x: string) => x.split(/[-_\s]+/).filter(Boolean).map((w, i) => WORD[w] ?? w.charAt(0).toUpperCase() + w.slice(1)).join(" ");
export function threadName(writer: string | null | undefined, source: string | null | undefined) {
  const w = String(writer ?? "").toLowerCase();
  if (w.endsWith("-thread")) return `${words(w.slice(0, -7))} (lab test)`;
  if (w.startsWith("rnd-")) return `${words(w.slice(4))} (lab test)`;
  return source && !/^r&?d/i.test(source) ? `${source} (booked by hand)` : "Booked by hand";
}

// ---------------------------------------------------------------------------------------------------
// Routes (owner's account only; 404 for anyone else, like the rest of the admin panel)
// ---------------------------------------------------------------------------------------------------
const PAGE = 1000, MAX_ROWS = 120_000, SERVICE_WRITERS = ["backend", "kage-motion", "clone8-longform-worker", "cost-overheads", "proxy-reconcile", "leader-refresh"];
let cache: { at: number; key: string; rows: RndRow[]; internal: Set<string>; reruns: Set<string>; truncated: boolean } | null = null;
export const clearRndCacheForTests = () => { cache = null; };

async function readAll<T>(q: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: any }>, max = MAX_ROWS): Promise<{ rows: T[]; truncated: boolean }> {
  const rows: T[] = [];
  for (let at = 0; ; at += PAGE) { const r = await q(at, at + PAGE - 1); if (r.error) throw r.error; rows.push(...(r.data ?? [])); if ((r.data ?? []).length < PAGE) return { rows, truncated: false }; if (rows.length >= max) return { rows, truncated: true }; }
}
/** Our own accounts' ids. */
async function internalIds(sb: SupabaseClient, env: Record<string, string | undefined>): Promise<Set<string>> {
  const admin = (sb as any).auth?.admin, out = new Set<string>(); if (!admin?.listUsers) return out;
  for (let page = 1; page <= 50; page++) { const users = ((await admin.listUsers({ page, perPage: 1000 }))?.data?.users ?? []) as any[]; for (const u of users) if (isInternalEmail(u.email, env)) out.add(u.id); if (users.length < 1000) break; }
  return out;
}
/** The rows that can be R&D, read narrowly: our accounts' rows, hand-booked rows, and test re-runs' rows. */
export async function loadRnd(sb: SupabaseClient, env: Record<string, string | undefined> = process.env) {
  const internal = await internalIds(sb, env);
  const cols = "id,spent_at,provider,product,source,tool,writer,usd,user_id,job_id";
  const ids = [...internal];
  const byUser = ids.length ? await readAll<RndRow>((a, b) => sb.from("studio_costs").select(cols).in("user_id", ids).order("id").range(a, b)) : { rows: [], truncated: false };
  const booked = await readAll<RndRow>((a, b) => sb.from("studio_costs").select(cols).not("writer", "in", `(${SERVICE_WRITERS.join(",")})`).order("id").range(a, b));
  const bookedSrc = await readAll<RndRow>((a, b) => sb.from("studio_costs").select(cols).in("writer", SERVICE_WRITERS).ilike("source", "r&d%").order("id").range(a, b));
  const reruns = new Set((await readAll<{ id: string }>((a, b) => sb.from("studio_jobs").select("id").eq("options->>via", "test-rerun").order("id").range(a, b), 20_000)).rows.map((x) => x.id));
  const rerunRows: RndRow[] = []; const rr = [...reruns];
  for (let i = 0; i < rr.length; i += 200) rerunRows.push(...(await readAll<RndRow>((a, b) => sb.from("studio_costs").select(cols).in("job_id", rr.slice(i, i + 200)).order("id").range(a, b))).rows);
  // one copy of each row (a row can match two reads)
  const seen = new Set<string>(), rows: RndRow[] = [];
  for (const r of [...byUser.rows, ...booked.rows, ...bookedSrc.rows, ...rerunRows]) { const k = String((r as any).id); if (!seen.has(k)) { seen.add(k); rows.push(r); } }
  return { rows, internal, reruns, truncated: byUser.truncated || booked.truncated || bookedSrc.truncated };
}

const GRAINS: Grain[] = ["week", "2week", "month"];
const CADENCE = new Set(["monthly", "once"]);
const isDay = (s: unknown): s is string => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && Number.isFinite(D(s));
/** A bill as the table takes it, or the reason it cannot be saved. */
export function cleanBill(b: any): { ok: true; bill: Omit<RndBill, "id"> } | { ok: false; error: string } {
  const vendor = String(b?.vendor ?? "").trim().toLowerCase().slice(0, 40), label = String(b?.label ?? "").trim().slice(0, 120), usd = Number(b?.usd);
  if (!vendor) return { ok: false, error: "vendor_required" };
  if (!label) return { ok: false, error: "label_required" };
  if (!Number.isFinite(usd) || usd <= 0 || usd > 100_000) return { ok: false, error: "usd_invalid" };
  if (!CADENCE.has(b?.cadence)) return { ok: false, error: "cadence_invalid" };
  if (!isDay(b?.starts_on)) return { ok: false, error: "starts_on_invalid" };
  const ends = b?.ends_on == null || b?.ends_on === "" ? null : b.ends_on; if (ends !== null && (!isDay(ends) || ends < b.starts_on)) return { ok: false, error: "ends_on_invalid" };
  return { ok: true, bill: { vendor, label, usd: Math.round(usd * 100) / 100, cadence: b.cadence, starts_on: b.starts_on, ends_on: b.cadence === "once" ? null : ends, note: b?.note ? String(b.note).trim().slice(0, 300) || null : null } };
}

export function registerStudioRnd(app: Express, sbFn: () => SupabaseClient, deps: { env?: Record<string, string | undefined>; now?: () => number } = {}) {
  const env = deps.env ?? process.env, now = deps.now ?? Date.now;
  const guard = async (req: Request, res: Response) => { res.setHeader("Cache-Control", "private, no-store"); const sb = sbFn(); if (!(await isStudioAdmin(req, sb, env))) { res.status(404).json({ error: "not_found" }); return null; } return sb; };
  const oops = (res: Response, what: string) => (e: any) => { console.log(`[admin] rnd ${what}: ${String(e?.message ?? e).slice(0, 200)}`); res.status(500).json({ error: "admin_rnd_failed" }); };
  const readBills = async (sb: SupabaseClient): Promise<{ bills: RndBill[]; ready: boolean }> => {
    const r = await sb.from("studio_rnd_bills").select("id,vendor,label,usd,cadence,starts_on,ends_on,note").is("deleted_at", null).order("starts_on");
    if (r.error) { if (/does not exist|schema cache|42P01/i.test(String(r.error.message ?? r.error.code ?? ""))) return { bills: [], ready: false }; throw r.error; }
    return { bills: (r.data ?? []) as RndBill[], ready: true };
  };
  app.get("/api/studio/admin/rnd", async (req, res) => {
    try { const sb = await guard(req, res); if (!sb) return;
      const grain = (GRAINS as string[]).includes(String(req.query.grain)) ? (String(req.query.grain) as Grain) : "week";
      const fresh = req.query.fresh === "1";
      if (!cache || fresh || now() - cache.at > 60_000) { const l = await loadRnd(sb, env); cache = { at: now(), key: "all", ...l }; }
      const { bills, ready } = await readBills(sb);
      res.json({ ...buildRnd(cache.rows, bills, { grain, today: ptDay(now()), internal: cache.internal, reruns: cache.reruns, billsReady: ready, truncated: cache.truncated }), generated_at: new Date(cache.at).toISOString() });
    } catch (e) { oops(res, "view")(e); }
  });
  app.post("/api/studio/admin/rnd/bills", async (req, res) => {
    try { const sb = await guard(req, res); if (!sb) return;
      const c = cleanBill(req.body); if (c.ok === false) return res.status(400).json({ error: c.error });
      const r = await sb.from("studio_rnd_bills").insert(c.bill).select("id").single(); if (r.error) throw r.error;
      res.json({ ok: true, id: (r.data as any)?.id });
    } catch (e) { oops(res, "add")(e); }
  });
  app.put("/api/studio/admin/rnd/bills/:id", async (req, res) => {
    try { const sb = await guard(req, res); if (!sb) return;
      const c = cleanBill(req.body); if (c.ok === false) return res.status(400).json({ error: c.error });
      const r = await sb.from("studio_rnd_bills").update({ ...c.bill, updated_at: new Date(now()).toISOString() }).eq("id", req.params.id).is("deleted_at", null).select("id"); if (r.error) throw r.error;
      if (!(r.data ?? []).length) return res.status(404).json({ error: "not_found" });
      res.json({ ok: true });
    } catch (e) { oops(res, "edit")(e); }
  });
  app.delete("/api/studio/admin/rnd/bills/:id", async (req, res) => {
    try { const sb = await guard(req, res); if (!sb) return;
      const r = await sb.from("studio_rnd_bills").update({ deleted_at: new Date(now()).toISOString() }).eq("id", req.params.id).is("deleted_at", null).select("id"); if (r.error) throw r.error;
      res.json({ ok: true, removed: (r.data ?? []).length });
    } catch (e) { oops(res, "remove")(e); }
  });
}
