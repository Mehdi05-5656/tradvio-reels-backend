// The margin floor (owner, Nov 29 2026: "it can't be under 50 %", higher for some features on purpose). Every 15 minutes
// the paid runs of every feature that finished 20 to 35 minutes ago (time for the worker's and the backend's cost rows
// to land in the cost ledger) are priced against their own costs in studio_costs: what the credits charged earn at the
// cheapest credit we sell (creditValueFloor) against what the run cost us. A run under the floor is emailed to the owner
// with its costs by provider; one email per tick lists them all. Clips and Live Clips are watched by clips-watch.ts
// (same floor, with their own detail). Our own accounts and test re-runs are left out. STUDIO_MARGIN_FLOOR changes the
// floor (default 0.5); STUDIO_MARGIN_WATCH=off stops it. Never throws.
import { watermarkedFloor } from "./studio-anime-people.js";
import type { SupabaseClient } from "@supabase/supabase-js";
import { PLANS } from "./studio.js";
import { creditValueFloor } from "./studio-pricing.js";
import { ownerAlert } from "./vendor-alerts.js";
import { isInternalEmail } from "./studio-admin-auth.js";
import type { MailDeps } from "./studio-mail.js";

type Env = Record<string, string | undefined>;
const MIN = 60_000;
export const marginFloor = (env: Env = process.env) => { const n = Number(env.STUDIO_MARGIN_FLOOR); return Number.isFinite(n) && n > 0 && n < 1 ? n : 0.5; };

/** The feature a run belongs to, in the owner's words (stories split by kind). */
export function featureOf(j: { tool: string; options?: any }): string {
  const o = j.options ?? {}, st = o.story;
  if (j.tool === "kage_motion") {
    if (st) return st.byo === true ? "Signature in your own Claude" : st.style === "blocky" ? "In This Town" : st.engine === "premium" ? "Stories Signature" : "Build Stories";
    if (o.motivation) return "Motivation";
    if (o.anime_episode?.toon) return "Toonshift";
    if (o.anime_refilm) return "SEKAI new take";
    return "Kage";
  }
  if (o.anime_place) return "SEKAI place"; if (o.anime_make) return "SEKAI characters and places";
  return j.tool;
}

export type UnderFloor = { job: string; feature: string; credits: number; revenue_usd: number; cost_usd: number; margin: number; by: Record<string, number> };

/** The runs under the floor, from the runs and their cost rows. Pure. */
export function underFloor(jobs: Array<{ id: string; tool: string; options?: any; credits_charged: number | null }>, costs: Array<{ job_id: string; provider: string; usd: number | string }>, floor: number, creditUsd: number): UnderFloor[] {
  const by = new Map<string, Record<string, number>>();
  for (const c of costs) { const m = by.get(c.job_id) ?? {}; m[c.provider] = (m[c.provider] ?? 0) + (Number(c.usd) || 0); by.set(c.job_id, m); }
  const out: Array<UnderFloor & { raw: number }> = [];
  for (const j of jobs) {
    const credits = Number(j.credits_charged) || 0, rows = by.get(j.id); if (!(credits > 0) || !rows) continue;
    const cost = Object.values(rows).reduce((a, b) => a + b, 0), revenue = credits * creditUsd, margin = 1 - cost / revenue;
    // a watermarked anime film is sold for 20 % less on purpose (owner, Dec 22 2026): held to that price's own floor
    if (margin < ((j.options?.anime_episode ?? j.options?.anime_refilm?.episode)?.watermark === true ? watermarkedFloor(floor) : floor)) out.push({ raw: margin, job: j.id, feature: featureOf(j), credits, revenue_usd: Math.round(revenue * 100) / 100, cost_usd: Math.round(cost * 100) / 100, margin: Math.round(margin * 100) / 100,
      by: Object.fromEntries(Object.entries(rows).map(([k, v]) => [k, Math.round(v * 100) / 100]).sort((a, b) => (b[1] as number) - (a[1] as number))) });
  }
  return out.sort((a, b) => a.raw - b.raw).map(({ raw: _r, ...x }) => x);
}

export function floorMail(list: UnderFloor[], floor: number): { subject: string; text: string } {
  const pct = (x: number) => `${Math.round(x * 100)} %`;
  const feats = [...new Set(list.map((x) => x.feature))];
  return {
    subject: `${list.length} run${list.length > 1 ? "s" : ""} under the ${pct(floor)} margin floor (${feats.join(", ")})`,
    text: [`Runs that finished under the ${pct(floor)} margin floor (revenue at the cheapest credit we sell, costs from the cost ledger):`, "",
      ...list.map((x) => `${x.feature} · run ${x.job} · ${x.credits} credits = $${x.revenue_usd.toFixed(2)} · cost $${x.cost_usd.toFixed(2)} · margin ${pct(x.margin)} · ${Object.entries(x.by).map(([k, v]) => `${k} $${v.toFixed(2)}`).join(", ")}`),
      "", "Costs per run: GET /api/studio/admin/costs?job=<run id>"].join("\n"),
  };
}

export async function marginTick(sb: SupabaseClient, deps: MailDeps & { now?: () => number; since?: number } = {}): Promise<UnderFloor[]> {
  const env = deps.env ?? process.env, log = deps.log ?? ((l: string) => console.log(l)), now = (deps.now ?? Date.now)();
  try {
    const to = new Date(now - 20 * MIN).toISOString(), from = new Date(deps.since ?? now - 35 * MIN).toISOString();
    const j = await sb.from("studio_jobs").select("id,user_id,tool,options,credits_charged").eq("status", "done").gt("credits_charged", 0).neq("tool", "clips").gt("finished_at", from).lte("finished_at", to).limit(500);
    if (j.error) throw j.error;
    let jobs = (j.data ?? []).filter((x: any) => x.options?.via !== "test-rerun");
    if (!jobs.length) return [];
    const ids = [...new Set(jobs.map((x: any) => x.user_id).filter(Boolean))] as string[]; const internal = new Set<string>();
    for (const id of ids) { try { const r: any = await (sb as any).auth.admin.getUserById(id); if (isInternalEmail(r?.data?.user?.email, env)) internal.add(id); } catch { /* unknown: kept */ } }
    jobs = jobs.filter((x: any) => !internal.has(x.user_id));
    if (!jobs.length) return [];
    const c = await sb.from("studio_costs").select("job_id,provider,usd").in("job_id", jobs.map((x: any) => x.id)).limit(20000);
    if (c.error) throw c.error;
    const floor = marginFloor(env), list = underFloor(jobs as any, (c.data ?? []) as any, floor, creditValueFloor(PLANS));
    if (list.length) { const m = floorMail(list, floor); log(`[margin-watch] ${m.subject}`); await ownerAlert(`margin_floor_${list[0].job}`, m.subject, m.text, 0, { ...deps, env, log }); }
    return list;
  } catch (e) { log(`[margin-watch] tick failed: ${String((e as Error)?.message ?? e).slice(0, 200)}`); return []; }
}

export function startMarginWatch(sbFn: () => SupabaseClient, deps: MailDeps & { everyMs?: number } = {}): ReturnType<typeof setInterval> | null {
  const env = deps.env ?? process.env; if (env.STUDIO_MARGIN_WATCH === "off") return null;
  const every = deps.everyMs ?? 15 * MIN; let since = Date.now() - 35 * MIN;
  const tick = () => { const now = Date.now(); void marginTick(sbFn(), { ...deps, since, now: () => now }).finally(() => { since = now - 20 * MIN; }); };
  const t = setInterval(tick, every); t.unref?.();
  // a first look 90 s after the server starts (frequent deploys restart the clock); the window reaches back 35 minutes,
  // so a run that finished across a restart is still judged (one twice at worst: an email, never a change)
  const first = setTimeout(tick, Math.min(every, 90_000)); first.unref?.();
  return t;
}
