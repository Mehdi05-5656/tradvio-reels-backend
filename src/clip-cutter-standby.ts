// The extra cutting machines on standby (Dec 26 2026; owner: "i want to be able to have one on standbuy").
//
//  - No line: this server cuts, as always, and the extra machines cost nothing.
//  - A line (every run place taken and runs waiting for one, or this server's cutter full): the runs under way cut
//    their next clips on extra machines, side by side, so they end sooner and the people waiting start sooner.
//  - The day's limit is an alarm, not a budget (owner: "it shouldnt be for the reason of trying to save money rather smh is
//    wrong"): the busiest day so far (~1,600 clips) would cost about $20 if every clip were cut there. Half of the limit
//    emails the owner; the limit emails again and leaves the machines alone until midnight Pacific. No run fails for it: the
//    clips are cut on this server.
//  - Just after midnight Pacific the owner gets one email: what the extra machines cost that day, nothing else.
import type { SupabaseClient } from "@supabase/supabase-js";
import { cutGate } from "./studio-capacity.js";
import { flushCosts } from "./studio-costs.js";
import { recordEvent } from "./studio-events.js";
import { ptDay, ptDayBounds } from "./proxy-reconcile.js";
import { readAllResult } from "./read-all.js";
import { ownerAlert } from "./vendor-alerts.js";
import type { MailDeps } from "./studio-mail.js";

type Env = Record<string, string | undefined>;
type Log = (l: string) => void;
/** The ledger's two lines for the extra machines (studio_costs.source). */
export const FAR_SOURCES = { machine: "clips_remote_cutter", data: "clips_remote_cutter_data" } as const;
/** STUDIO_REMOTE_CUT_MODE: "always" cuts every covered clip there (tests); anything else is standby. */
export const alwaysFar = (env: Env) => env.STUDIO_REMOTE_CUT_MODE === "always";
/** Set up at all (a workflow named and the switch not off): nothing here is read or sent otherwise. */
export const farSetUp = (env: Env) => !!env.STUDIO_REMOTE_CUT_WORKFLOW && !["", "off"].includes(String(env.STUDIO_REMOTE_CUT ?? "").trim());

// ---- the line -----------------------------------------------------------------------------------------------------
/** A run counts as waiting after this long: one just asked for is taken within seconds when there is room. */
export const LINE = { after_ms: 30_000, stale_ms: 90_000 };
const line = { waiting: 0, at: 0 };
/** Read on every turn of the Clips loop. `full`: this server can take no more runs (its places, memory or disk). A run
 *  that waits while places are free waits for its own person's earlier runs, which no machine can help. */
export async function readLine(sb: SupabaseClient | any, full: boolean, env: Env, now = Date.now()): Promise<void> {
  if (!farSetUp(env)) return;
  if (!full) { line.waiting = 0; line.at = now; return; }
  try {
    const r = await sb.from("studio_jobs").select("id", { count: "exact", head: true }).eq("tool", "clips").eq("status", "queued").lt("created_at", new Date(now - LINE.after_ms).toISOString());
    if (!r.error) { line.waiting = Number(r.count) || 0; line.at = now; }
  } catch { /* the last reading stands until it is stale */ }
}
export const lineNow = (env: Env, now = Date.now()): boolean => {
  const g = cutGate(env);
  return (line.waiting > 0 && now - line.at < LINE.stale_ms) || g.busy >= g.slots;
};
/** This server's cutter has no place free: a clip sent to it would wait. */
export const hereFull = (env: Env): boolean => { const g = cutGate(env); return g.busy >= g.slots; };

// ---- the day's cost -------------------------------------------------------------------------------------------------
/** STUDIO_REMOTE_CUT_DAY_USD (default 100): about five times the busiest day so far. */
export const dayLimitUsd = (env: Env): number => { const n = Number(env.STUDIO_REMOTE_CUT_DAY_USD); return Number.isFinite(n) && n > 0 ? n : 100; };
const spend = { day: "", usd: 0 };
const today = (now: number) => { const d = ptDay(now); if (spend.day !== d) { spend.day = d; spend.usd = 0; } return d; };
/** A clip's cost, counted the moment it is known. */
export function noteFarSpend(usd: number, env: Env, now = Date.now(), log?: Log) {
  today(now); if (Number.isFinite(usd) && usd > 0) spend.usd += usd;
  checkSpend(env, now, log);
}
export const farSpendToday = (now = Date.now()) => { today(now); return spend.usd; };
export const overDayLimit = (env: Env, now = Date.now()): boolean => { today(now); return spend.usd >= dayLimitUsd(env); };
const usd2 = (n: number) => `$${n.toFixed(2)}`;
function checkSpend(env: Env, now: number, log?: Log) {
  const max = dayLimitUsd(env), day = spend.day, deps = { env, log, now: () => now };
  if (spend.usd >= max) {
    void ownerAlert(`far_cut_limit_${day}`, `The extra cutting machines were stopped: ${usd2(spend.usd)} today`,
      `The extra cutting machines have cost ${usd2(spend.usd)} today (${day}, Pacific), over the ${usd2(max)} safety limit. A very busy day costs about $20, so something is probably wrong.\n\nThey are off until midnight Pacific. Nobody's run fails because of this: clips are cut on the main server, so a line may form.\n\nIf it is only a lot of customers, the limit can be raised (STUDIO_REMOTE_CUT_DAY_USD on the backend).`, 24 * 3600_000, deps);
  } else if (spend.usd >= max / 2) {
    void ownerAlert(`far_cut_half_${day}`, `The extra cutting machines have cost ${usd2(spend.usd)} today`,
      `The extra cutting machines have cost ${usd2(spend.usd)} today (${day}, Pacific), half of the ${usd2(max)} safety limit. A very busy day costs about $20.\n\nThey are still working. At ${usd2(max)} they stop until midnight Pacific and clips are cut on the main server.`, 24 * 3600_000, deps);
  }
}
type FarDay = { day: string; usd: number; machine_usd: number; data_usd: number; clips: number; runs: number };
/** What the ledger holds for the extra machines on one Pacific day. */
export async function farDay(sb: SupabaseClient | any, day: string): Promise<FarDay> {
  const { from, to } = ptDayBounds(day);
  const r = await readAllResult<any>((a, b) => sb.from("studio_costs").select("job_id,source,usd").in("source", Object.values(FAR_SOURCES)).gte("spent_at", from).lt("spent_at", to).order("id").range(a, b));
  if (r.error) throw r.error;
  const rows = r.data ?? [], sum = (s: string) => rows.filter((x) => x.source === s).reduce((a, x) => a + (Number(x.usd) || 0), 0);
  const machine = rows.filter((x) => x.source === FAR_SOURCES.machine), m = sum(FAR_SOURCES.machine), d = sum(FAR_SOURCES.data);
  return { day, usd: m + d, machine_usd: m, data_usd: d, clips: machine.length, runs: new Set(machine.map((x) => x.job_id).filter(Boolean)).size };
}

// ---- the midnight email ---------------------------------------------------------------------------------------------
/** The day to report, from 00:02 Pacific (the last costs are written by then) until 06:00; null at other times, so a
 *  server that starts in the afternoon does not send yesterday's again or late. */
export function dayToReport(now: number): string | null {
  const p = new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(now));
  const get = (t: string) => Number(p.find((x) => x.type === t)?.value), at = get("hour") * 60 + get("minute");
  return at >= 2 && at < 360 ? ptDay(now, 1) : null;
}
export function dayText(d: FarDay): { subject: string; text: string } {
  const when = new Date(`${d.day}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" });
  if (!d.clips) return { subject: `Extra cutting machines: $0.00 on ${when}`, text: `The extra cutting machines were not needed on ${when} (Pacific), so they cost nothing.` };
  const n = (k: number, w: string) => `${k.toLocaleString("en-US")} ${w}${k === 1 ? "" : "s"}`;
  return { subject: `Extra cutting machines: ${usd2(d.usd)} on ${when}`,
    text: [`The extra cutting machines cost ${usd2(d.usd)} on ${when} (Pacific).`, "", `Clips sent to them: ${n(d.clips, "clip")}, in ${n(d.runs, "run")}`, `Cost per clip: ${(d.usd / d.clips * 100).toFixed(1)} cents`, `Machine time: ${usd2(d.machine_usd)}`, `Moving the files (estimate): ${usd2(d.data_usd)}`, "", "Only the extra machines are counted here, at Render's listed prices. The main server and everything else are not."].join("\n") };
}
let sentFor = "", lastRead = 0, busy = false;
/** Every minute: the day's cost read again every 5 minutes (a restart, or a second server during a deploy), and the
 *  day that ended reported once (kept as an event, so a restart does not send it twice). */
export function startFarWatch(sbFn: () => SupabaseClient | any, deps: MailDeps & { now?: () => number; everyMs?: number } = {}): ReturnType<typeof setInterval> | null {
  const env = deps.env ?? process.env, log = deps.log ?? ((l: string) => console.log(l)), now = deps.now ?? Date.now;
  if (!farSetUp(env)) return null;
  const run = async () => {
    if (busy) return; busy = true;
    try {
      const t = now(), sb = sbFn();
      if (t - lastRead > 5 * 60_000) { const d = today(t), got = await farDay(sb, d); lastRead = t; if (spend.day === d) spend.usd = Math.max(spend.usd, got.usd); checkSpend(env, t, log); }
      const day = dayToReport(t);
      if (day && sentFor !== day) {
        const had = await sb.from("studio_events").select("id").eq("kind", "vendor").eq("name", "remote_cut_day").eq("props->>day", day).limit(1);
        if (had.error) throw had.error;
        if (!(had.data ?? []).length) {
          await flushCosts().catch(() => 0);
          const d = await farDay(sb, day), m = dayText(d);
          if (!(await ownerAlert(`far_cut_day_${day}`, m.subject, m.text, 30_000, { ...deps, env, log, now }))) return; // (not sent: tried again in a minute)
          recordEvent({ kind: "vendor", name: "remote_cut_day", props: { ...d } });
        }
        sentFor = day;
      }
    } catch (e: any) { log(`[far-cut] ${String(e?.message ?? e).slice(0, 160)}`); }
    finally { busy = false; }
  };
  void run();
  const timer = setInterval(run, deps.everyMs ?? 60_000); timer.unref?.();
  return timer;
}
export function resetStandby() { line.waiting = 0; line.at = 0; spend.day = ""; spend.usd = 0; sentFor = ""; lastRead = 0; busy = false; }
