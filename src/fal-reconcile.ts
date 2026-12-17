// fal, squared with fal's own usage once a day (owner, Dec 17 2026: fal costs "def should be" on the R&D page; then "yes
// please build what is needed"). Our code books what it spends on fal (studio_costs provider "fal"), but lab scripts and
// bake-offs call fal straight with the key, and nothing booked them: on Dec 17 2026 fal had billed $211.99 since Nov 10
// against $29 in the ledger. This loop reads fal's usage for each finished UTC day and books the difference as one R&D row
// (ref fal-gap:<day>, writer rnd-fal), so the R&D cost page (src/studio-rnd.ts) shows all fal spend. The rows our code
// wrote are left as they are; a day fal billed less than the ledger is booked at $0 with both numbers kept.
//
// Off unless FAL_BILLING_KEY is set: a fal key on the BILLING preset (fal > API keys; it reads usage and cannot run
// models). Read-only on fal's side: it only GETs https://api.fal.ai/v1/models/usage
// (docs: https://fal.ai/docs/platform-apis/v1/models/usage). Days are UTC, as fal buckets them.
import type { SupabaseClient } from "@supabase/supabase-js";
import { cleanCost } from "./studio-costs.js";
import { recordEvent } from "./studio-events.js";
import { ownerAlert } from "./vendor-alerts.js";
import type { MailDeps } from "./studio-mail.js";

type Env = Record<string, string | undefined>;
const API = "https://api.fal.ai/v1/models/usage";
const HOUR = 3600_000, DAY = 24 * HOUR;
/** fal's numbers for a day are read once it has been over for this long. */
export const SETTLE_HOURS = 6;
/** How far back a missing day is looked for (a restart or an outage fills itself in). */
export const LOOKBACK_DAYS = 14;
/** Above this much unbooked fal spend in one day the owner is told (a leaked key looks like this too). */
export const ALERT_USD = 150;
export const WRITER = "rnd-fal";

const r6 = (n: number) => Math.round(n * 1e6) / 1e6;
const utcDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const nextDay = (d: string) => utcDay(Date.parse(`${d}T00:00:00Z`) + DAY);

export type FalLine = { endpoint_id: string; unit?: string; quantity?: number; cost_total?: number; cost?: number; currency?: string };
/** fal's usage lines added up: dollars and the endpoints that cost most. Lines not in USD are refused. */
export function sumUsage(lines: FalLine[]): { usd: number; top: Array<{ endpoint: string; usd: number }> } {
  const by = new Map<string, number>(); let usd = 0;
  for (const l of lines) {
    if (l.currency && l.currency.toUpperCase() !== "USD") throw new Error(`fal usage in ${l.currency}, not USD`);
    const v = Number(l.cost_total ?? l.cost) || 0; usd += v; by.set(l.endpoint_id, (by.get(l.endpoint_id) ?? 0) + v);
  }
  return { usd: r6(usd), top: [...by.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([endpoint, v]) => ({ endpoint, usd: r6(v) })) };
}
/** What fal billed beyond what the ledger booked (never negative). */
export const falGap = (billed: number, booked: number) => r6(Math.max(0, billed - booked));

/** fal's usage for one UTC day (all pages of the summary). */
export async function billedDay(day: string, env: Env, f: typeof fetch): Promise<{ usd: number; top: Array<{ endpoint: string; usd: number }> }> {
  const lines: FalLine[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < 50; page++) {
    const q = new URLSearchParams({ start: day, end: nextDay(day), timezone: "UTC", timeframe: "day", expand: "summary", limit: "200" });
    if (cursor) q.set("cursor", cursor);
    const r = await f(`${API}?${q}`, { headers: { Authorization: `Key ${env.FAL_BILLING_KEY}`, Accept: "application/json" } });
    if (!r.ok) throw new Error(`fal usage answered ${r.status}${r.status === 403 ? " (the key needs the BILLING preset)" : ""}`);
    const j: any = await r.json();
    lines.push(...(Array.isArray(j?.summary) ? j.summary : []));
    if (!j?.has_more || !j?.next_cursor) break;
    cursor = String(j.next_cursor);
  }
  return sumUsage(lines);
}
/** What our code booked on fal that UTC day (the reconcile's own rows left out). */
export async function bookedDay(sb: SupabaseClient, day: string): Promise<{ usd: number; rows: number }> {
  let usd = 0, rows = 0;
  for (let at = 0; ; at += 1000) {
    const r = await sb.from("studio_costs").select("usd,ref").eq("provider", "fal").gte("spent_at", `${day}T00:00:00Z`).lt("spent_at", `${nextDay(day)}T00:00:00Z`).order("id").range(at, at + 999);
    if (r.error) throw r.error;
    for (const x of r.data ?? []) { if (String((x as any).ref ?? "").startsWith("fal-gap:")) continue; usd += Number((x as any).usd) || 0; rows++; }
    if ((r.data ?? []).length < 1000) break;
  }
  return { usd: r6(usd), rows };
}

type Deps = MailDeps & { fetch?: typeof fetch; now?: () => number };
/** Square one UTC day: one R&D row (ref fal-gap:<day>, written once). */
export async function reconcileFalDay(sb: SupabaseClient, day: string, deps: Deps = {}) {
  const env = deps.env ?? process.env, f = deps.fetch ?? fetch, log = deps.log ?? ((l: string) => console.log(l));
  if (!env.FAL_BILLING_KEY) return { day, skipped: "no FAL_BILLING_KEY" };
  const ref = `fal-gap:${day}`;
  const had = await sb.from("studio_costs").select("id").eq("ref", ref).limit(1);
  if (had.error) throw had.error;
  if ((had.data ?? []).length) return { day, skipped: "already squared" };
  const [billed, booked] = await Promise.all([billedDay(day, env, f), bookedDay(sb, day)]);
  const usd = falGap(billed.usd, booked.usd);
  const row = cleanCost({ spent_at: `${day}T12:00:00Z`, provider: "fal", product: "fal usage (billed, not in ledger)", source: "r&d test", writer: WRITER, ref, basis: "metered", usd,
    units: { billed_usd: billed.usd, booked_usd: booked.usd, booked_rows: booked.rows },
    note: `fal billed $${billed.usd.toFixed(2)} on ${day} (UTC); our code booked $${booked.usd.toFixed(2)}. The rest is lab tests on the fal key. Top: ${billed.top.map((t) => `${t.endpoint} $${t.usd.toFixed(2)}`).join(", ") || "none"}.` });
  const ins = await sb.from("studio_costs").insert(row);
  if (ins.error) throw ins.error;
  recordEvent({ kind: "feature", name: "fal_reconcile", props: { day, billed_usd: billed.usd, booked_usd: booked.usd, gap_usd: usd } });
  log(`[fal-reconcile] ${JSON.stringify({ day, billed_usd: billed.usd, booked_usd: booked.usd, gap_usd: usd })}`);
  if (usd >= ALERT_USD) {
    await ownerAlert(`fal_reconcile_${day}`, `fal: $${usd.toFixed(2)} of usage on ${day} that no run recorded`,
      `fal billed $${billed.usd.toFixed(2)} on ${day} (UTC); Clone8's code recorded $${booked.usd.toFixed(2)}. The difference is booked as R&D (lab tests on the fal key).\n\n`
      + `Top endpoints: ${billed.top.map((t) => `${t.endpoint} $${t.usd.toFixed(2)}`).join(", ")}.\n`
      + `If no test that size ran that day, check fal's usage page by API key: a feature may have stopped recording its cost, or the key is in use elsewhere.`, DAY, { ...deps, env, log });
  }
  return { day, billed_usd: billed.usd, booked_usd: booked.usd, gap_usd: usd };
}

/** The finished UTC days to square: the last LOOKBACK_DAYS up to yesterday, once SETTLE_HOURS have passed. */
export function daysToSquare(now: number): string[] {
  const last = utcDay(now - SETTLE_HOURS * HOUR - DAY), out: string[] = [];
  for (let i = LOOKBACK_DAYS - 1; i >= 0; i--) out.push(utcDay(Date.parse(`${last}T00:00:00Z`) - i * DAY));
  return out;
}

/** Checked every hour; each day is written once (ref), across restarts. */
export function startFalReconcile(sbFn: () => SupabaseClient, deps: Deps & { everyMs?: number } = {}): ReturnType<typeof setInterval> | null {
  const env = deps.env ?? process.env, log = deps.log ?? ((l: string) => console.log(l)), now = deps.now ?? Date.now;
  if (!env.FAL_BILLING_KEY) return null;
  const done = new Set<string>();
  const tick = async () => {
    for (const day of daysToSquare(now())) {
      if (done.has(day)) continue;
      await reconcileFalDay(sbFn(), day, { ...deps, env, log });
      done.add(day);
    }
  };
  const run = () => { void tick().catch((e) => log(`[fal-reconcile] ${String(e?.message ?? e).slice(0, 200)}`)); };
  const timer = setInterval(run, deps.everyMs ?? HOUR);
  timer.unref?.();
  setTimeout(run, 90_000).unref?.();
  return timer;
}
