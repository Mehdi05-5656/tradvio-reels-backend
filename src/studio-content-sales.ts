// Sales on the Content accounts page (owner, Dec 11 2026): "99% of our sales come from organic marketing and all of our
// creators are linked", so the page shows the money that came in over the range next to the views that brought it:
// revenue, revenue per 1,000 views gained (RPM; renewals left out), new paying customers, what each sale was (a new plan, an upgrade, a
// renewal, a top-up), what the owner paid creators that month (one figure a month, entered on the page) and what is
// left, and which videos most likely brought each new buyer.
//
// Money: Stripe's own list of charges (every card payment: plans, upgrades, renewals, top-ups and auto top-ups, which
// never pass through a checkout page), read with the server's key, refunds taken off. Our own accounts (owner pass,
// internal emails) are left out. Fees are Stripe's standard 2.9% + $0.30, an estimate.
//
// "Most likely from": each buyer carries the match of their sign-up (studio-content-attribution.ts): the videos that were
// gaining before it, weighed by what they gained between readings, how their account converts and what the person came
// for, in full. It is an estimate and the page says so.
import type { Match, MatchBasis, Want, WantKind } from "./studio-content-attribution.js";
import { gate, readAll } from "./read-all.js";
import { GROUPS, groupOf, readCaption, type Group } from "./studio-content-features.js";
import type { SupabaseClient } from "@supabase/supabase-js";

export const HOUR = 3600_000, DAY = 86400_000;
/** Live Stripe started on Oct 30 2026; nothing earlier is read. */
export const SALES_START = Date.UTC(2026, 9, 29);
const FEE_RATE = 0.029, FEE_FIXED = 0.3;

export type SaleKind = "new" | "upgrade" | "renewal" | "topup" | "auto_topup" | "other";
export const SALE_KINDS: Array<[SaleKind, string]> = [["new", "New plans"], ["upgrade", "Upgrades"], ["renewal", "Renewals"], ["topup", "Top-ups"], ["auto_topup", "Auto top-ups"], ["other", "Other"]];
export type SaleRow = { id: string; at: string; usd: number; refunded_usd: number; kind: SaleKind; customer: string | null; user_id: string | null; country: string | null };
export type CreatorPayRow = { month: string; usd: number; note: string | null; updated_at?: string | null };
/** What the page knows about a buyer: their sign-up and its answers, and the tools they have run (the most used first). */
export type BuyerInfo = {
  user_id: string; signed_up_at: string | null; heard: string | null; heard_account: string | null; heard_video: string | null; utm_source: string | null;
  goals: string[]; wants: string[]; role: string | null; country: string | null; plan: string | null; tools: Array<[string, number]>; internal: boolean;
  /** what they said they came for (sign-up version 6, Dec 18 2026: one answer, e.g. "clipping", "sekai", "town") */
  came_for?: string | null;
  /** their tools in the order first run (studio_jobs), SEKAI films named "sekai" */
  first_tools?: string[]; pressed?: string | null; opened?: string[];
};
/** What a video markets and a buyer wanted: the Features page's groups (studio-content-features.ts). */
export type Theme = Group;
export const THEME_LABELS: Record<Theme, string> = Object.fromEntries(GROUPS.map((g) => [g.id, g.label])) as Record<Theme, string>;

// ---------------------------------------------------------------------------------------------------
// Reading Stripe
// ---------------------------------------------------------------------------------------------------
/** What a charge was, from Stripe's own description and our metadata. */
export function classifyCharge(c: any): SaleKind {
  const d = String(c?.description ?? "").toLowerCase(), m = c?.metadata ?? {};
  if (/auto top-?up/.test(d) || m.auto === "true") return "auto_topup";
  if (m.topup != null || /top-?up/.test(d)) return "topup";
  if (/subscription creation/.test(d)) return "new";
  if (/subscription update/.test(d)) return "upgrade";
  if (/subscription cycle/.test(d)) return "renewal";
  if (/subscription/.test(d)) return "renewal";
  return "other";
}

/** A renewal is told by the customer's payments, not by Stripe's words (Dec 19 2026: Stripe describes a monthly renewal
 *  as "Subscription update", so 11 renewals ($419, Dec 11-19) showed as upgrades; each was the same plan and price
 *  exactly 30 days after the customer's first payment). A subscription payment that is not a "Subscription creation":
 *  the customer's first subscription payment we have = new; 25 days or more after their previous one = renewal (monthly
 *  or yearly); sooner = an upgrade (a mid-cycle plan change). Top-ups keep their kind. Rows in any order. */
export const RENEWAL_GAP_MS = 25 * DAY;
export function refineSubscriptionKinds(rows: SaleRow[]): SaleRow[] {
  const sub = (k: SaleKind) => k === "new" || k === "upgrade" || k === "renewal";
  const last = new Map<string, number>();
  const order = rows.map((r, i) => i).sort((i, j) => Date.parse(rows[i].at) - Date.parse(rows[j].at));
  const out = rows.slice();
  for (const i of order) {
    const r = rows[i]; const key = r.customer ?? r.user_id;
    if (!sub(r.kind) || !key) continue;
    const t = Date.parse(r.at), prev = last.get(key);
    if (r.kind !== "new") out[i] = { ...r, kind: prev == null ? "new" : t - prev >= RENEWAL_GAP_MS ? "renewal" : "upgrade" };
    last.set(key, t);
  }
  return out;
}

const WEEK_S = 7 * 86_400;
/** Stripe's charges from SALES_START to now, newest first: a week at a time, four weeks side by side (Dec 28 2026: one page
 *  after the other they took about 33 s of the page's 120 s). */
export async function loadCharges(deps: SalesDeps): Promise<any[]> {
  const env = deps.env ?? process.env, f = deps.fetch ?? fetch;
  const key = env.STRIPE_SECRET_KEY;
  if (!key) throw new Error("stripe_unconfigured");
  const go = gate(4), start = Math.floor(SALES_START / 1000), now = Math.floor((deps.now?.() ?? Date.now()) / 1000);
  const weeks = Math.max(1, Math.ceil((now - start) / WEEK_S));
  const week = async (w: number) => {
    const out: any[] = []; let after: string | null = null;
    for (let page = 0; page < 60; page++) {
      const q = new URLSearchParams({ limit: "100", "created[gte]": String(start + w * WEEK_S) });
      if (w < weeks - 1) q.set("created[lt]", String(start + (w + 1) * WEEK_S)); // the newest week has no end
      if (after) q.set("starting_after", after);
      const j: any = await go(async () => {
        const r = await f(`https://api.stripe.com/v1/charges?${q}`, { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(30_000) });
        if (!r.ok) throw new Error(`stripe_charges_${r.status}`);
        return r.json();
      });
      const data: any[] = Array.isArray(j?.data) ? j.data : [];
      out.push(...data);
      if (!j?.has_more || !data.length) break;
      after = data[data.length - 1].id;
    }
    return out;
  };
  return (await Promise.all(Array.from({ length: weeks }, (_, i) => week(weeks - 1 - i)))).flat();
}
type SalesDeps = { env?: Record<string, string | undefined>; fetch?: typeof fetch; now?: () => number };
/** Every successful charge from SALES_START to now, as sale rows. The user comes from our metadata or the customer.
 *  charges: a read of Stripe already under way. */
export async function loadSales(deps: SalesDeps, userOfCustomer: (c: string | null) => string | null, charges: Promise<any[]> = loadCharges(deps)): Promise<SaleRow[]> {
  const out: SaleRow[] = [];
  for (const c of await charges) {
    if (c?.status !== "succeeded" || !c?.paid || c?.livemode === false) continue;
    const cust = typeof c.customer === "string" ? c.customer : c.customer?.id ?? null;
    const meta = c.metadata ?? {};
    const uid = typeof meta.user_id === "string" && /^[0-9a-f-]{36}$/i.test(meta.user_id) ? meta.user_id : userOfCustomer(cust);
    out.push({ id: c.id, at: new Date(Number(c.created) * 1000).toISOString(), usd: Number(c.amount ?? 0) / 100, refunded_usd: Number(c.amount_refunded ?? 0) / 100, kind: classifyCharge(c), customer: cust, user_id: uid ?? null, country: c.billing_details?.address?.country ?? null });
  }
  return refineSubscriptionKinds(out);
}

/** The creator pay entered per month; an empty list when the table is not there yet. */
export async function loadCreatorPay(sb: SupabaseClient): Promise<{ rows: CreatorPayRow[]; ready: boolean }> {
  const r = await sb.from("content_creator_pay").select("month,usd,note,updated_at").order("month");
  if (r.error) { if (/relation .* does not exist|could not find the table/i.test(String(r.error.message))) return { rows: [], ready: false }; throw r.error; }
  return { rows: ((r.data ?? []) as any[]).map((x) => ({ month: x.month, usd: Number(x.usd) || 0, note: x.note ?? null, updated_at: x.updated_at ?? null })), ready: true };
}

/** The tools each person has run, most used first (studio_jobs, in chunks of ids). */
export const toolName = (j: { tool: string; anime?: any; take?: any }) => (j.tool === "kage_motion" && ((j.anime != null && j.anime !== false) || j.take != null) ? "sekai" : j.tool); // `take`: a film's shots filmed again
/** Each buyer's tools in the order they first ran them. */
export async function loadFirstTools(sb: SupabaseClient, userIds: string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  const ids = [...new Set(userIds.filter(Boolean))];
  for (let i = 0; i < ids.length; i += 150) {
    const r = await readAll<any>((a, b) => sb.from("studio_jobs").select("user_id,tool,anime:options->anime_episode,take:options->anime_refilm->v,created_at").in("user_id", ids.slice(i, i + 150)).order("created_at").order("id").range(a, b), 100_000);
    for (const j of r) { const l = out.get(j.user_id) ?? []; const t = toolName(j); if (!l.includes(t)) l.push(t); out.set(j.user_id, l); }
  }
  return out;
}
/** The feature group a tool belongs to (null: account, posting and other non-making tools). */
export const TOOL_GROUP: Record<string, Theme> = {
  clips: "clips", live_clips: "clips", clip_hook: "clips", captions: "clips", post_captions: "clips", splitscreen: "clips", reshoot: "clips",
  sekai: "anime", anime: "anime",
  swap: "swap", recast: "swap", trend: "swap", trendjack: "swap",
  kage_motion: "stories", cartoon: "stories", motivation: "stories", town: "stories", stories: "stories", films: "stories", shorts: "stories",
};
export async function loadTools(sb: SupabaseClient, userIds: string[]): Promise<Map<string, Array<[string, number]>>> {
  const out = new Map<string, Map<string, number>>();
  const ids = [...new Set(userIds.filter(Boolean))];
  for (let i = 0; i < ids.length; i += 150) {
    // a SEKAI film runs as kage_motion with anime_episode set: named "sekai" here so it counts for SEKAI, not AI Stories
    const r = await readAll<any>((a, b) => sb.from("studio_jobs").select("user_id,tool,anime:options->anime_episode,take:options->anime_refilm->v").in("user_id", ids.slice(i, i + 150)).order("id").range(a, b), 100_000);
    for (const j of r) { const t = toolName(j); const m = out.get(j.user_id) ?? new Map<string, number>(); m.set(t, (m.get(t) ?? 0) + 1); out.set(j.user_id, m); }
  }
  return new Map([...out].map(([u, m]) => [u, [...m].sort((a, b) => b[1] - a[1])]));
}

// ---------------------------------------------------------------------------------------------------
// Themes: what a video markets, what a buyer wanted
// ---------------------------------------------------------------------------------------------------
/** A video's theme: its feature label's group first, then what its caption names (one group plainly). */
export function themeOfVideo(feature: string | null, caption: string | null): Theme | null {
  const g = groupOf(feature);
  if (g) return g;
  if (feature === "none" || feature === "other") return null;
  return readCaption(caption).lean;
}
/** An account's theme: the one most of its themed videos share (two thirds or more of at least 3), else none. */
export function accountThemes(videos: Array<{ account_id: string; feature: string | null; caption: string | null }>, defaults: Map<string, string | null> = new Map()): Map<string, Theme | null> {
  const tally = new Map<string, Map<Theme, number>>();
  for (const v of videos) { const t = themeOfVideo(v.feature, v.caption); if (!t) continue; const x = tally.get(v.account_id) ?? new Map<Theme, number>(); x.set(t, (x.get(t) ?? 0) + 1); tally.set(v.account_id, x); }
  const out = new Map<string, Theme | null>();
  for (const [id, def] of defaults) { const t = themeOfVideo(def, null); if (t) out.set(id, t); }
  for (const [id, x] of tally) {
    if (out.has(id)) continue;
    const n = [...x.values()].reduce((a, b) => a + b, 0);
    const top = [...x].sort((a, b) => b[1] - a[1])[0];
    out.set(id, n >= 3 && top && top[1] / n >= 2 / 3 ? top[0] : null);
  }
  return out;
}
/** What a buyer's answers point to, by theme. came_for (one answer) is the plainest; goals and wants add to it. */
const INTENT_THEME: Record<string, Theme> = {
  clips: "clips", clipping: "clips", b_clips: "clips", earn: "clips", long_videos: "clips", live_streams: "clips", splitscreen: "clips", captions: "clips", reshoot: "clips",
  sekai: "anime", anime: "anime",
  swap: "swap", trends: "swap", recast: "swap",
  stories: "stories", town: "stories", motivation: "stories", films: "stories", faceless: "stories", character: "stories", originals: "stories", prompt: "stories", remake: "stories", cartoon: "stories", shorts: "stories",
};
export const themeOfIntent = (x: string | null | undefined): Theme | null => (x ? INTENT_THEME[x] ?? null : null);
/** What a person wanted, from the best thing we know (studio-content-attribution.ts Want): their answer to "What brought you
 *  to Clone8?", else what they pressed before signing up, else the first tool they opened after the questions, else the
 *  first they made something with. What they did beats what they ticked when both steps agree: pressed one feature before
 *  signing up and then made that same one (the rule of buyerGroups). Null when none of them says anything (a chat, the home). */
export function wantOf(x: { came_for?: string | null; pressed?: string | null; opened?: string[]; made?: string | null }): Want | null {
  const p = x.pressed ? kindOfTool(x.pressed) : null, first = x.made ? kindOfTool(x.made) : null;
  if (x.came_for) return p && p !== "else" && p === first ? { by: p === themeOfIntent(x.came_for) ? "said" : "pressed", kind: p } : { by: "said", kind: themeOfIntent(x.came_for) ?? "else" };
  if (p) return { by: "pressed", kind: p };
  for (const o of x.opened ?? []) { const k = kindOfTool(o); if (k) return { by: "opened", kind: k }; }
  return first ? { by: "made", kind: first } : null;
}
/** Pages and tools that say nothing about what brought someone. */
const SAYS_NOTHING = new Set(["home", "chat", "onboarding", "pricing", "account", "library", "earn", "connect", "studios", "admin", "accounts", "automations", "managed", "performance"]);
export function kindOfTool(t: string): WantKind | null { return SAYS_NOTHING.has(t) ? null : PAGE_THEME[t] ?? TOOL_GROUP[t] ?? themeOfIntent(t) ?? "else"; }
/** Pages named otherwise than their tool. */
const PAGE_THEME: Record<string, Theme> = { live: "clips", copy: "anime", toonshift: "anime" };

/** The themes a buyer's answers point to (came_for, goals and wants together). */
export function themesOfBuyer(b: Pick<BuyerInfo, "goals" | "wants" | "role"> & { came_for?: string | null }): Set<Theme> {
  const out = new Set<Theme>();
  const cf = themeOfIntent(b.came_for);
  if (cf) out.add(cf);
  for (const x of [...b.goals, ...b.wants]) { const t = themeOfIntent(x); if (t) out.add(t); }
  if (b.role === "clipper") out.add("clips");
  return out;
}
// ---------------------------------------------------------------------------------------------------
// The summary (pure)
// ---------------------------------------------------------------------------------------------------
export type Confidence = "named" | "likely" | "spread" | "none";
export type BuyerOut = {
  id: string; at: string; signed_up_at: string | null; hours_to_pay: number | null; usd: number; kind: SaleKind; plan: string | null; country: string | null;
  heard: string | null; role: string | null; goals: string[]; wants: string[]; tools: Array<[string, number]>; themes: Theme[];
  /** what they said they came for, and their making tools in the order first run (the Features page) */
  came_for?: string | null; first_tools?: string[];
  /** the tool they pressed before signing up, and the first ones they opened after the questions */
  pressed?: string | null; opened?: string[];
  /** tracked: the part of this sale credited to our videos (1, or 0 when none fits: a partner's link, or before our first
   *  video); fit: how much of it the views moving at that moment explain; basis: how it was matched */
  confidence: Confidence; tracked: number; fit?: number; basis: MatchBasis; videos: Array<{ id: string; share: number }>;
  /** where they most likely came from; proven: their link or the account they named shows it */
  places?: Places; proven?: boolean;
};
/** likely_sales: new customers; likely_usd: every payment by the people it brought (first plans, top-ups, upgrades, renewals);
 *  renewal_usd: the renewals in it (left out of revenue per 1,000 views, owner Dec 19 2026). */
export type SalesVideoOut = { id: string; likely_signups: number; likely_sales: number; likely_usd: number; renewal_usd?: number; buyers: number; wanted: Array<[string, number]>; tools: Array<[string, number]> };
/** Where a person most likely came from, best first; parts of one. */
export type Places = Array<{ place: string; share: number }>;
export type Payment = { at: string; usd: number; first: boolean; renewal?: boolean; tracked?: number; videos?: Array<{ id: string; share: number }>; heard: string | null; came_for: string | null; pressed: string | null; opened: string[]; first_tools: string[]; places: Places };
export type SalesSummary = {
  ready: boolean; error: string | null;
  gross_usd: number; refunds_usd: number; fees_usd: number; net_usd: number; count: number; gross_prev: number | null;
  kinds: Array<{ kind: SaleKind; label: string; count: number; usd: number }>;
  new_customers: number; new_customers_prev: number | null; new_usd: number;
  rpm_usd: number | null; rpm_prev: number | null; new_rpm_usd: number | null; views_per_new: number | null; aov_usd: number | null;
  creator_pay: { ready: boolean; usd: number | null; months: Array<{ month: string; usd: number | null; share: number }>; missing: string[]; this_month: string; this_month_usd: number | null; profit_usd: number | null; return_x: number | null; cost_cpm_usd: number | null; cost_per_new_usd: number | null };
  daily: Array<{ day: string; usd: number; new_customers: number }>;
  buyers: BuyerOut[];
  videos: SalesVideoOut[];
  /** the range's sign-ups with their match (only when asked for in full: the Features page) */
  signups?: Array<{ at: string; heard: string | null; came_for: string | null; want?: string | null; tracked: number; fit?: number; basis: MatchBasis; videos: Array<{ id: string; share: number }>; places?: Places }>;
  /** every payment in the range with who paid it, first plans, top-ups, upgrades and renewals (buyers has the first ones only);
   *  in full only */
  payments?: Payment[];
  /** how often people whose platform we know name it when asked (in full only) */
  answers?: Array<{ place: string; right: number; proven: number }>;
  accounts: Array<{ id: string; likely_signups: number; likely_sales: number; likely_usd: number }>;
  by_heard: Array<{ heard: string; signups: number; buyers: number; usd: number; conversion: number | null }>;
  by_intent: Array<{ intent: string; signups: number; buyers: number; conversion: number | null; enough: boolean }>;
  by_tool: Array<{ tool: string; buyers: number }>;
  /** the part of the new customers credited to our videos; attributed_usd: the part of all the money kept in the range */
  attributed_share: number | null; attributed_usd: number;
  apple_note: number;
};

const localDay = (t: number, off: number) => new Date(t + off * 60_000).toISOString().slice(0, 10);
const startOfLocalDay = (t: number, off: number) => { const d = new Date(t + off * 60_000); d.setUTCHours(0, 0, 0, 0); return d.getTime() - off * 60_000; };
const monthOf = (t: number, off: number) => new Date(t + off * 60_000).toISOString().slice(0, 7);
const daysInMonth = (m: string) => { const [y, mo] = m.split("-").map(Number); return new Date(Date.UTC(y, mo, 0)).getUTCDate(); };
const net = (usd: number) => Math.max(0, usd - (usd * FEE_RATE + FEE_FIXED));
const round2 = (x: number) => Math.round(x * 100) / 100;

export function summarizeSales(input: {
  sales: SaleRow[] | null; error?: string | null; creatorPay: { rows: CreatorPayRow[]; ready: boolean };
  buyers: Map<string, BuyerInfo>;
  /** every sign-up in the loaded window, for conversion by intent and by where they heard of us */
  signups: Array<{ user_id: string; created_at: string; heard: string | null; came_for?: string | null; goals: string[]; wants: string[]; internal: boolean; /** the feature they came for by their best signal (wantOf) */ want?: string | null }>;
  range: { since: number; until: number; tz_offset_min: number };
  views: number; views_prev: number | null;
  videos: Array<{ id: string; account_id: string }>;
  /** each sign-up's match, by user (studio-content-attribution.ts) */
  match: Map<string, Match>;
  apple_paid?: number;
  /** every buyer and video, not the page's newest 80 buyers and top 40 videos (the Features page adds them up) */
  full?: boolean;
}): SalesSummary {
  const { range } = input, off = range.tz_offset_min, since = range.since, until = range.until, prevSince = since - (until - since);
  const inRange = (t: string, a: number, b: number) => { const x = Date.parse(t); return x >= a && x < b; };
  const isInternal = (uid: string | null) => !!uid && !!input.buyers.get(uid)?.internal;
  const sales = (input.sales ?? []).filter((s) => !isInternal(s.user_id));
  const S = sales.filter((s) => inRange(s.at, since, until)), Sprev = sales.filter((s) => inRange(s.at, prevSince, since));
  const paidOf = (s: SaleRow) => Math.max(0, s.usd - s.refunded_usd);
  const gross = S.reduce((a, s) => a + s.usd, 0), refunds = S.reduce((a, s) => a + s.refunded_usd, 0);
  const fees = S.reduce((a, s) => a + (s.usd * FEE_RATE + FEE_FIXED), 0);
  const kept = S.reduce((a, s) => a + paidOf(s), 0);
  const firstPaid = new Map<string, number>();
  for (const s of sales) { const k = s.user_id ?? s.customer; if (!k) continue; const t = Date.parse(s.at); if (!firstPaid.has(k) || t < firstPaid.get(k)!) firstPaid.set(k, t); }
  const isFirst = (s: SaleRow) => { const k = s.user_id ?? s.customer; return !!k && firstPaid.get(k) === Date.parse(s.at); };
  const newSales = S.filter((s) => isFirst(s));
  const newPrev = Sprev.filter((s) => isFirst(s));
  const newUsd = newSales.reduce((a, s) => a + paidOf(s), 0);
  // revenue per 1,000 views leaves renewals out (owner, Dec 19 2026: "is it fair to count revenue per 1k views through
  // renewals"): a renewal is paid by someone won months ago, not by the views gained in the range; new plans, upgrades
  // and top-ups stay in
  const notRenewal = (s: SaleRow) => s.kind !== "renewal";
  const rpm = input.views > 0 ? (S.filter(notRenewal).reduce((a, s) => a + paidOf(s), 0) / input.views) * 1000 : null;
  const keptPrev = Sprev.reduce((a, s) => a + paidOf(s), 0);
  const rpmPrev = input.views_prev && input.views_prev > 0 ? (Sprev.filter(notRenewal).reduce((a, s) => a + paidOf(s), 0) / input.views_prev) * 1000 : null;

  // creator pay: each month's figure, shared by the part of the month the range covers
  const payBy = new Map(input.creatorPay.rows.map((r) => [r.month, r.usd]));
  const months: SalesSummary["creator_pay"]["months"] = [];
  for (let t = startOfLocalDay(since, off); t < until;) {
    const m = monthOf(t, off), [y, mo] = m.split("-").map(Number);
    const mStart = Date.UTC(y, mo - 1, 1) - off * 60_000, mEnd = Date.UTC(y, mo, 1) - off * 60_000;
    const a = Math.max(since, mStart), b = Math.min(until, mEnd);
    // the share of the month: covered days over the month's days (today counts as a whole day so a day's pay is 1/30)
    const coveredDays = Math.max(0, Math.ceil((b - startOfLocalDay(a, off)) / DAY - 1e-9));
    months.push({ month: m, usd: payBy.has(m) ? payBy.get(m)! : null, share: Math.min(1, coveredDays / daysInMonth(m)) });
    t = mEnd;
  }
  const missing = months.filter((m) => m.usd == null).map((m) => m.month);
  const payUsd = months.length && !missing.length ? round2(months.reduce((a, m) => a + (m.usd ?? 0) * m.share, 0)) : null;
  const thisMonth = monthOf(until - 1, off);
  const netKept = S.reduce((a, s) => a + net(paidOf(s)), 0);

  // the days
  const daily: SalesSummary["daily"] = [];
  for (let t = startOfLocalDay(since, off); t < until; t += DAY) {
    const e = Math.min(t + DAY, until), ss = S.filter((s) => inRange(s.at, Math.max(t, since), e));
    daily.push({ day: localDay(t, off), usd: round2(ss.reduce((a, s) => a + paidOf(s), 0)), new_customers: ss.filter(isFirst).length });
  }

  // the buyers and the videos that most likely brought them
  const videoScore = new Map<string, { sales: number; usd: number; renewal: number; buyers: number; wanted: Map<string, number>; tools: Map<string, number> }>();
  const buyersOut: BuyerOut[] = [];
  const signupScore = new Map<string, number>();
  for (const x of input.signups) if (!x.internal && inRange(x.created_at, since, until)) for (const v of input.match.get(x.user_id)?.videos ?? []) signupScore.set(v.id, (signupScore.get(v.id) ?? 0) + v.share);
  let attributed = 0, attributedUsd = 0;
  for (const s of newSales) {
    const b = s.user_id ? input.buyers.get(s.user_id) ?? null : null;
    const themes = b ? themesOfBuyer(b) : new Set<Theme>();
    // their sign-up's match (studio-content-attribution.ts): the videos, and how well the views explain it
    const m = s.user_id ? input.match.get(s.user_id) ?? null : null;
    const top = m?.videos ?? [], tracked = top.reduce((a, x) => a + x.share, 0);
    const confidence: Confidence = !top.length ? "none" : m!.basis === "named" ? "named" : top[0].share >= 0.4 && m!.fit >= 0.5 ? "likely" : "spread";
    attributed += tracked;
    const usd = paidOf(s);
    for (const x of top) {
      const sc = videoScore.get(x.id) ?? { sales: 0, usd: 0, renewal: 0, buyers: 0, wanted: new Map(), tools: new Map() };
      sc.sales += x.share; sc.buyers++;
      for (const w of new Set([...(b?.goals ?? []), ...(b?.wants ?? [])])) sc.wanted.set(w, (sc.wanted.get(w) ?? 0) + 1);
      for (const [t] of (b?.tools ?? []).slice(0, 4)) sc.tools.set(t, (sc.tools.get(t) ?? 0) + 1);
      videoScore.set(x.id, sc);
    }
    buyersOut.push({
      id: (s.user_id ?? s.customer ?? s.id).slice(0, 8), at: s.at, signed_up_at: b?.signed_up_at ?? null, hours_to_pay: b?.signed_up_at ? Math.max(0, (Date.parse(s.at) - Date.parse(b.signed_up_at)) / HOUR) : null,
      usd: round2(usd), kind: s.kind, plan: b?.plan ?? null, country: s.country ?? b?.country ?? null, heard: b?.heard ?? null, role: b?.role ?? null, goals: b?.goals ?? [], wants: b?.wants ?? [], tools: (b?.tools ?? []).slice(0, 6), themes: [...themes], came_for: b?.came_for ?? null, first_tools: (b?.first_tools ?? []).slice(0, 8), pressed: b?.pressed ?? null, opened: b?.opened ?? [],
      confidence, tracked: Math.round(tracked * 1000) / 1000, fit: m ? Math.round(m.fit * 1000) / 1000 : 0, basis: m?.basis ?? "none", videos: (input.full ? top : top.slice(0, 5)).map((x) => ({ id: x.id, share: Math.round(x.share * 1000) / 1000 })), places: m?.places ?? [], ...(m?.proven ? { proven: true } : {}),
    });
  }
  // the money: every payment follows the person who paid it (Dec 24 2026: SEKAI sold $483, $251 of it top-ups)
  for (const s of S) for (const x of (s.user_id ? input.match.get(s.user_id)?.videos : null) ?? []) {
    const sc = videoScore.get(x.id) ?? { sales: 0, usd: 0, renewal: 0, buyers: 0, wanted: new Map(), tools: new Map() }, part = paidOf(s) * x.share;
    sc.usd += part; attributedUsd += part; if (!notRenewal(s)) sc.renewal += part; videoScore.set(x.id, sc);
  }
  buyersOut.sort((a, b) => b.at.localeCompare(a.at));
  const tally = (m: Map<string, number>) => [...m].sort((a, b) => b[1] - a[1]).slice(0, 6);
  const none = { sales: 0, usd: 0, renewal: 0, buyers: 0, wanted: new Map<string, number>(), tools: new Map<string, number>() };
  const videos: SalesVideoOut[] = [...new Set([...videoScore.keys(), ...signupScore.keys()])].map((id) => ({ id, x: videoScore.get(id) ?? none })).map(({ id, x }) => ({ id, likely_signups: Math.round((signupScore.get(id) ?? 0) * 100) / 100, likely_sales: Math.round(x.sales * 100) / 100, likely_usd: round2(x.usd), ...(x.renewal > 0 ? { renewal_usd: round2(x.renewal) } : {}), buyers: x.buyers, wanted: tally(x.wanted), tools: tally(x.tools) })).sort((a, b) => b.likely_usd - a.likely_usd || b.likely_sales - a.likely_sales || b.likely_signups - a.likely_signups);
  const accById = new Map<string, { likely_signups: number; likely_sales: number; likely_usd: number }>();
  const vAcc = new Map(input.videos.map((v) => [v.id, v.account_id]));
  for (const v of videos) { const a = vAcc.get(v.id); if (!a) continue; const x = accById.get(a) ?? { likely_signups: 0, likely_sales: 0, likely_usd: 0 }; x.likely_signups += v.likely_signups; x.likely_sales += v.likely_sales; x.likely_usd += v.likely_usd; accById.set(a, x); }

  // conversion: sign-ups in the range by where they heard of us and by what they wanted, and how many have paid since
  const paidUsers = new Set(sales.filter((s) => s.user_id).map((s) => s.user_id!));
  const usdByUser = new Map<string, number>();
  for (const s of S) if (s.user_id) usdByUser.set(s.user_id, (usdByUser.get(s.user_id) ?? 0) + paidOf(s));
  const su = input.signups.filter((x) => !x.internal && inRange(x.created_at, since, until));
  const heardMap = new Map<string, { signups: number; buyers: number; usd: number }>();
  for (const x of su) { const k = x.heard ?? "not said"; const h = heardMap.get(k) ?? { signups: 0, buyers: 0, usd: 0 }; h.signups++; if (paidUsers.has(x.user_id)) { h.buyers++; h.usd += usdByUser.get(x.user_id) ?? 0; } heardMap.set(k, h); }
  const by_heard = [...heardMap].map(([heard, h]) => ({ heard, signups: h.signups, buyers: h.buyers, usd: round2(h.usd), conversion: h.signups >= 10 ? h.buyers / h.signups : null })).sort((a, b) => b.buyers - a.buyers || b.signups - a.signups);
  const intentMap = new Map<string, { signups: number; buyers: number }>();
  for (const x of su) for (const k of new Set([...x.goals, ...x.wants])) { const h = intentMap.get(k) ?? { signups: 0, buyers: 0 }; h.signups++; if (paidUsers.has(x.user_id)) h.buyers++; intentMap.set(k, h); }
  const by_intent = [...intentMap].map(([intent, h]) => ({ intent, signups: h.signups, buyers: h.buyers, conversion: h.signups ? h.buyers / h.signups : null, enough: h.signups >= 20 })).filter((x) => x.signups >= 5).sort((a, b) => b.buyers - a.buyers || (b.conversion ?? 0) - (a.conversion ?? 0)).slice(0, 14);
  const toolMap = new Map<string, number>();
  for (const b of buyersOut) for (const [t] of b.tools) toolMap.set(t, (toolMap.get(t) ?? 0) + 1);
  const by_tool = [...toolMap].map(([tool, buyers]) => ({ tool, buyers })).sort((a, b) => b.buyers - a.buyers).slice(0, 10);

  return {
    ready: input.sales != null, error: input.error ?? null,
    gross_usd: round2(gross), refunds_usd: round2(refunds), fees_usd: round2(fees), net_usd: round2(netKept), count: S.length, gross_prev: input.sales ? round2(keptPrev) : null,
    kinds: SALE_KINDS.map(([kind, label]) => { const xs = S.filter((s) => s.kind === kind); return { kind, label, count: xs.length, usd: round2(xs.reduce((a, s) => a + paidOf(s), 0)) }; }).filter((k) => k.count > 0),
    new_customers: newSales.length, new_customers_prev: input.sales ? newPrev.length : null, new_usd: round2(newUsd),
    rpm_usd: rpm, rpm_prev: rpmPrev, new_rpm_usd: input.views > 0 ? (newUsd / input.views) * 1000 : null, views_per_new: newSales.length ? input.views / newSales.length : null, aov_usd: S.length ? kept / S.length : null,
    creator_pay: {
      ready: input.creatorPay.ready, usd: payUsd, months, missing, this_month: thisMonth, this_month_usd: payBy.has(thisMonth) ? payBy.get(thisMonth)! : null,
      profit_usd: payUsd != null ? round2(netKept - payUsd) : null, return_x: payUsd ? kept / payUsd : null,
      cost_cpm_usd: payUsd != null && input.views > 0 ? (payUsd / input.views) * 1000 : null, cost_per_new_usd: payUsd != null && newSales.length ? payUsd / newSales.length : null,
    },
    daily, buyers: input.full ? buyersOut : buyersOut.slice(0, 80), videos: input.full ? videos : videos.slice(0, 40),
    ...(input.full ? { signups: su.map((x) => { const m = input.match.get(x.user_id), vs = m?.videos ?? []; return { at: x.created_at, heard: x.heard, came_for: x.came_for ?? null, want: x.want ?? null, tracked: vs.reduce((a, v) => a + v.share, 0), fit: m?.fit ?? 0, basis: m?.basis ?? "none" as MatchBasis, videos: vs, places: m?.places ?? [] }; }),
      payments: S.map((s): Payment => { const b = s.user_id ? input.buyers.get(s.user_id) : undefined; return { at: s.at, usd: round2(paidOf(s)), first: isFirst(s), renewal: !notRenewal(s), tracked: ((s.user_id ? input.match.get(s.user_id)?.videos : null) ?? []).reduce((a, v) => a + v.share, 0), videos: (s.user_id ? input.match.get(s.user_id)?.videos : null) ?? [], heard: b?.heard ?? null, came_for: b?.came_for ?? null, pressed: b?.pressed ?? null, opened: b?.opened ?? [], first_tools: b?.first_tools ?? [], places: (s.user_id ? input.match.get(s.user_id)?.places : null) ?? [] }; }) } : {}),
    accounts: [...accById].map(([id, x]) => ({ id, likely_signups: Math.round(x.likely_signups * 100) / 100, likely_sales: Math.round(x.likely_sales * 100) / 100, likely_usd: round2(x.likely_usd) })),
    by_heard, by_intent, by_tool, attributed_share: newSales.length ? attributed / newSales.length : null, attributed_usd: round2(attributedUsd), apple_note: input.apple_paid ?? 0,
  };
}

/** What the owner may enter for a month's creator pay. */
export function sanitizeCreatorPay(b: any): CreatorPayRow | { error: string } {
  const month = String(b?.month ?? "");
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return { error: "invalid_month" };
  const usd = Number(b?.usd);
  if (b?.usd === null || b?.usd === "" || !Number.isFinite(usd) || usd < 0 || usd > 10_000_000) return { error: "invalid_amount" };
  const note = b?.note == null ? null : String(b.note).slice(0, 200) || null;
  return { month, usd: round2(usd), note };
}
