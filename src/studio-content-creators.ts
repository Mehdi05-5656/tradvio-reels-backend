// Contract creators on the Content page (owner, Dec 16 2026): creators are paid a flat retainer for 45 videos a monthly
// cycle (plus CPM on some deals, not tracked here). The page shows, per creator, whether they are posting, whether they
// will earn the retainer, and whether they stopped, so the owner can reach out.
//
// The rules the owner set:
// - A cycle is a calendar month in the owner's time zone (Pacific). January 2027 is everyone's first full cycle.
// - The first cycle starts on the creator's official start date (their first Clone8 video, set per creator) and its
//   target is prorated: 45 × the days left in that month ÷ the days in the month, rounded.
// - One video posted on Instagram and TikTok counts once. A video on only one platform also counts once. Pairs are found
//   by the video's length (the same file is within 0.15 s on both; measured Dec 16 on Raycrado, JClips and Seb: real
//   cross-posts are 0-2 hours apart and 0.00-0.13 s apart) within 24 hours, or by the same caption when a length is missing.
//   TikTok sometimes gives whole seconds (40, 41, 42): such a length matches within half a second, and only within 3 hours.
// - Green: at or over the pace for the cycle (or the target met). Orange: posting, but behind pace. Red: no post for
//   3 days or more (stopped), or a past cycle that missed the target.
// - Posts over the target are counted apart, with how many went on both platforms and on one only (CPM deals reward
//   posting more).
import type { SupabaseClient } from "@supabase/supabase-js";
import { readAll } from "./read-all.js";
import { DAY, HOUR } from "./studio-content-perf.js";

export const POSTS_PER_CYCLE = 45;
export const STOPPED_MS = 3 * DAY;
export const PAIR_MS = 24 * HOUR, PAIR_DURATION_S = 0.15, PAIR_COARSE_MS = 3 * HOUR, PAIR_COARSE_S = 0.55;
export const CONTRACT_TZ = "America/Los_Angeles";

export type CreatorRow = { id: string; name: string; start_date: string | null; posts_per_cycle: number; on_retainer: boolean; contact: string | null; note: string | null; created_at?: string; updated_at?: string };
export type CreatorAccountRow = { id: string; platform: string; handle: string; display_name: string | null; avatar_key: string | null; owner_kind: string; enabled: boolean; url: string | null; latest_posted_at: string | null; creator_id: string | null };
export type CreatorVideoRow = { id: string; account_id: string; platform: string; url: string; caption: string | null; posted_at: string | null; duration_s: number | string | null; views: number | null; thumb_key: string | null };

// ---------------------------------------------------------------------------------------------------
// Time: local days in the contract's zone (Pacific, with its daylight-saving change)
// ---------------------------------------------------------------------------------------------------

const fmtCache = new Map<string, Intl.DateTimeFormat>();
/** Minutes east of UTC in `tz` at `t`. */
export function zoneOffsetMin(t: number, tz = CONTRACT_TZ): number {
  let f = fmtCache.get(tz);
  if (!f) { f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }); fmtCache.set(tz, f); }
  const p = Object.fromEntries(f.formatToParts(new Date(t)).map((x) => [x.type, x.value]));
  const asUtc = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour) % 24, Number(p.minute), Number(p.second));
  return Math.round((asUtc - Math.floor(t / 1000) * 1000) / 60_000);
}
/** The instant a local day (year, month 1-12, day) begins in `tz`. */
export function localMidnight(y: number, m: number, d: number, tz = CONTRACT_TZ): number {
  const guess = Date.UTC(y, m - 1, d);
  const first = guess - zoneOffsetMin(guess, tz) * 60_000;
  return guess - zoneOffsetMin(first, tz) * 60_000;
}
/** The local date (YYYY-MM-DD) of an instant in `tz`. */
export function localDate(t: number, tz = CONTRACT_TZ): string {
  return new Date(t + zoneOffsetMin(t, tz) * 60_000).toISOString().slice(0, 10);
}
export const monthOf = (t: number, tz = CONTRACT_TZ) => localDate(t, tz).slice(0, 7);
const ymd = (s: string) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s); return m ? [Number(m[1]), Number(m[2]), Number(m[3])] as const : null; };
const ym = (s: string) => { const m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(s); return m ? [Number(m[1]), Number(m[2])] as const : null; };
export const isMonth = (s: unknown): s is string => typeof s === "string" && !!ym(s);
export const addMonths = (month: string, n: number) => { const [y, m] = ym(month)!; const i = y * 12 + (m - 1) + n; return `${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, "0")}`; };

// ---------------------------------------------------------------------------------------------------
// The cycle and its target
// ---------------------------------------------------------------------------------------------------

export type Cycle = { month: string; start: number; end: number; month_days: number; days: number; target: number; prorated: boolean };

/** The creator's cycle in `month`: the calendar month, or from the start date when they started that month. Null when they
 *  had not started by the month's end (or have no start date). */
export function cycleFor(c: Pick<CreatorRow, "start_date" | "posts_per_cycle">, month: string, tz = CONTRACT_TZ): Cycle | null {
  const mm = ym(month); if (!mm) return null;
  const [y, m] = mm;
  const monthStart = localMidnight(y, m, 1, tz), monthEnd = localMidnight(m === 12 ? y + 1 : y, m === 12 ? 1 : m + 1, 1, tz);
  const sd = c.start_date ? ymd(c.start_date) : null;
  if (!sd) return null;
  const startAt = localMidnight(sd[0], sd[1], sd[2], tz);
  if (startAt >= monthEnd) return null;
  const start = Math.max(monthStart, startAt);
  const month_days = Math.round((monthEnd - monthStart) / DAY), days = Math.round((monthEnd - start) / DAY);
  const per = Math.max(1, Math.round(c.posts_per_cycle || POSTS_PER_CYCLE));
  const prorated = start > monthStart;
  return { month, start, end: monthEnd, month_days, days, target: prorated ? Math.max(1, Math.round((per * days) / month_days)) : per, prorated };
}

// ---------------------------------------------------------------------------------------------------
// One post = one video, however many platforms it went on
// ---------------------------------------------------------------------------------------------------

export type Post = { at: number; videos: CreatorVideoRow[]; platforms: string[] };

/** A caption's words without hashtags, mentions or punctuation; "" when too short to compare. */
export function captionKey(s: string | null | undefined): string {
  const k = String(s ?? "").toLowerCase().replace(/[#@][\p{L}\p{N}_.]+/gu, " ").replace(/[^\p{L}\p{N}]+/gu, " ").trim().replace(/\s+/g, " ");
  return k.length >= 8 ? k.slice(0, 80) : "";
}
const dur = (v: CreatorVideoRow) => { const n = Number(v.duration_s); return v.duration_s != null && Number.isFinite(n) && n > 0 ? n : null; };

/** Groups the creator's videos into posts: the same video on another account (another platform) joins one post. Each
 *  post holds at most one video per account. Closest in time pairs first. Within 48 hours by caption alone the old rule
 *  over-matched: creators reuse captions and lengths cluster (JClips posts many 40-42 s videos a day). */
export function pairPosts(videos: CreatorVideoRow[]): Post[] {
  const vs = videos.filter((v) => v.posted_at && Number.isFinite(Date.parse(v.posted_at))).map((v) => ({ v, t: Date.parse(v.posted_at!), d: dur(v), k: captionKey(v.caption) }));
  const cands: Array<{ i: number; j: number; score: number }> = [];
  for (let i = 0; i < vs.length; i++) for (let j = i + 1; j < vs.length; j++) {
    const a = vs[i], b = vs[j];
    if (a.v.account_id === b.v.account_id) continue;
    const dt = Math.abs(a.t - b.t);
    if (dt > PAIR_MS) continue;
    const coarse = (a.d != null && Number.isInteger(a.d)) || (b.d != null && Number.isInteger(b.d));
    const sameLength = a.d != null && b.d != null && (coarse ? Math.abs(a.d - b.d) <= PAIR_COARSE_S && dt <= PAIR_COARSE_MS : Math.abs(a.d - b.d) <= PAIR_DURATION_S);
    const lengthsDiffer = a.d != null && b.d != null && !sameLength;
    const sameCaption = !!a.k && a.k === b.k;
    // the length decides when both are known (a re-cut with the same caption is a new video); the caption otherwise
    if (sameLength || (sameCaption && !lengthsDiffer)) cands.push({ i, j, score: dt + (sameLength ? 0 : HOUR) });
  }
  cands.sort((x, y) => x.score - y.score);
  const group = vs.map((_, i) => i);
  const find = (i: number): number => (group[i] === i ? i : (group[i] = find(group[i])));
  const accountsOf = new Map<number, Set<string>>(vs.map((x, i) => [i, new Set([x.v.account_id])]));
  for (const c of cands) {
    const a = find(c.i), b = find(c.j);
    if (a === b) continue;
    const A = accountsOf.get(a)!, B = accountsOf.get(b)!;
    if ([...B].some((x) => A.has(x))) continue; // one video per account in a post
    group[b] = a; for (const x of B) A.add(x); accountsOf.delete(b);
  }
  const posts = new Map<number, Post>();
  vs.forEach((x, i) => {
    const g = find(i);
    const p = posts.get(g) ?? { at: x.t, videos: [], platforms: [] };
    p.videos.push(x.v); p.at = Math.min(p.at, x.t);
    if (!p.platforms.includes(x.v.platform)) p.platforms.push(x.v.platform);
    posts.set(g, p);
  });
  return [...posts.values()].sort((a, b) => a.at - b.at);
}

// ---------------------------------------------------------------------------------------------------
// A creator's standing in a cycle
// ---------------------------------------------------------------------------------------------------

export type Status = "met" | "on_track" | "behind" | "stopped" | "not_started" | "missed" | "no_start" | "upcoming" | "off";
export type CreatorStat = {
  id: string; name: string; start_date: string | null; posts_per_cycle: number; on_retainer: boolean; contact: string | null; note: string | null;
  accounts: Array<{ id: string; platform: string; handle: string; display_name: string | null; url: string | null; avatar_key: string | null; avatar_url?: string | null; last_posted_at: string | null; posts: number }>;
  cycle: (Cycle & { elapsed: number; days_left: number; ended: boolean }) | null;
  status: Status; tone: "green" | "orange" | "red" | "grey";
  posts: number; target: number | null; expected_now: number | null; remaining: number | null; over: number;
  /** posts on two or more platforms; posts on one platform only, by platform; videos by platform */
  both: number; only: Record<string, number>; videos_by_platform: Record<string, number>;
  /** posts over the target, split the same way */
  over_both: number; over_only: Record<string, number>;
  last_post_at: string | null; days_since_post: number | null; rate_7d: number; needs_per_day: number | null; projected: number | null;
  views: number; daily: number[];
  /** suspicious view spikes on this creator's videos in the last 30 days that the owner has not marked real
   *  (studio-content-spikes.ts): how many, the worst level, how many are new to the owner, and the views left out of views */
  spikes: { flags: number; level: "medium" | "high" | null; unseen: number; views_excluded: number; latest_at: string | null };
  items: Array<{ at: string; platforms: string[]; videos: Array<{ id: string; platform: string; url: string; caption: string | null; views: number | null; thumb_key: string | null; thumb_url?: string | null; posted_at: string | null }> }>;
};

export const TONE: Record<Status, CreatorStat["tone"]> = { met: "green", on_track: "green", behind: "orange", stopped: "red", missed: "red", not_started: "grey", no_start: "grey", upcoming: "grey", off: "grey" };

export type CreatorSpikeRow = { video_id: string; account_id: string; level: "medium" | "high"; status: "open" | "suspicious" | "real"; end_at: string; excess_views: number; seen_at: string | null };
export function creatorStat(c: CreatorRow, accounts: CreatorAccountRow[], videos: CreatorVideoRow[], month: string, now: number, tz = CONTRACT_TZ, spikes: CreatorSpikeRow[] = []): CreatorStat {
  const mine = accounts.filter((a) => a.creator_id === c.id);
  const ids = new Set(mine.map((a) => a.id));
  const posts = pairPosts(videos.filter((v) => ids.has(v.account_id)));
  const cyc = cycleFor(c, month, tz);
  const sd = c.start_date ? ymd(c.start_date) : null;
  const startAt = sd ? localMidnight(sd[0], sd[1], sd[2], tz) : null;
  // the last post since the start date (any month), from the videos read and the accounts' latest post
  const since = (t: number) => startAt == null || t >= startAt;
  const latest = [...posts.map((p) => p.at), ...mine.map((a) => (a.latest_posted_at ? Date.parse(a.latest_posted_at) : NaN))].filter((t) => Number.isFinite(t) && since(t) && t <= now);
  const lastPost = latest.length ? Math.max(...latest) : null;
  const inCycle = cyc ? posts.filter((p) => p.at >= cyc.start && p.at < cyc.end) : [];
  const count = inCycle.length;
  const both = inCycle.filter((p) => p.platforms.length > 1).length;
  const only: Record<string, number> = {}, byPlat: Record<string, number> = {};
  for (const p of inCycle) { if (p.platforms.length === 1) only[p.platforms[0]] = (only[p.platforms[0]] ?? 0) + 1; for (const v of p.videos) byPlat[v.platform] = (byPlat[v.platform] ?? 0) + 1; }
  const overPosts = cyc && count > cyc.target ? inCycle.slice(cyc.target) : [];
  const overOnly: Record<string, number> = {};
  for (const p of overPosts) if (p.platforms.length === 1) overOnly[p.platforms[0]] = (overOnly[p.platforms[0]] ?? 0) + 1;
  // pace: where the cycle stands now (a past cycle is over; a future one has not begun)
  const ended = !!cyc && now >= cyc.end;
  const elapsed = cyc ? Math.min(1, Math.max(0, (now - cyc.start) / (cyc.end - cyc.start))) : 0;
  const daysLeft = cyc ? Math.max(0, (cyc.end - Math.max(now, cyc.start)) / DAY) : 0;
  const expected = cyc ? Math.floor(cyc.target * elapsed) : null;
  const ref = cyc ? Math.min(now, cyc.end) : now;
  const rate7 = posts.filter((p) => p.at > ref - 7 * DAY && p.at <= ref && since(p.at)).length / 7;
  const remaining = cyc ? Math.max(0, cyc.target - count) : null;
  let status: Status;
  if (!c.on_retainer) status = "off";
  else if (!c.start_date) status = "no_start";
  else if (!cyc) status = "upcoming";
  else if (count >= cyc.target) status = "met";
  else if (ended) status = "missed";
  else if (now < cyc.start) status = "upcoming";
  else if (lastPost == null) status = now - Math.max(startAt ?? cyc.start, cyc.start) > STOPPED_MS ? "stopped" : "not_started";
  else if (now - lastPost >= STOPPED_MS) status = "stopped";
  else if (count >= (expected ?? 0)) status = "on_track";
  else status = "behind";
  const daily = cyc ? Array.from({ length: cyc.days }, () => 0) : [];
  if (cyc) for (const p of inCycle) { const i = Math.floor((p.at - cyc.start) / DAY); if (i >= 0 && i < daily.length) daily[i]++; }
  // a high flag still open, or any flag marked suspicious, takes its extra views out (as on the Content page)
  const mineSpikes = spikes.filter((f) => ids.has(f.account_id));
  const out = (f: CreatorSpikeRow) => f.status === "suspicious" || (f.status === "open" && f.level === "high");
  const cycleVideoIds = new Set(inCycle.flatMap((p) => p.videos.map((v) => v.id)));
  const views_excluded = mineSpikes.filter((f) => out(f) && cycleVideoIds.has(f.video_id)).reduce((s, f) => s + (Number(f.excess_views) || 0), 0);
  const views = Math.max(0, inCycle.reduce((s, p) => s + p.videos.reduce((x, v) => x + (Number(v.views) || 0), 0), 0) - views_excluded);
  const recentSpikes = mineSpikes.filter((f) => f.status !== "real" && Date.parse(f.end_at) >= now - 30 * DAY);
  return {
    id: c.id, name: c.name, start_date: c.start_date, posts_per_cycle: c.posts_per_cycle, on_retainer: c.on_retainer, contact: c.contact, note: c.note,
    accounts: mine.map((a) => ({ id: a.id, platform: a.platform, handle: a.handle, display_name: a.display_name, url: a.url, avatar_key: a.avatar_key, last_posted_at: a.latest_posted_at, posts: byPlatAccount(inCycle, a.id) })),
    cycle: cyc ? { ...cyc, elapsed, days_left: daysLeft, ended } : null,
    status, tone: TONE[status],
    posts: count, target: cyc?.target ?? null, expected_now: ended ? cyc!.target : expected, remaining, over: cyc ? Math.max(0, count - cyc.target) : 0,
    both, only, videos_by_platform: byPlat, over_both: overPosts.filter((p) => p.platforms.length > 1).length, over_only: overOnly,
    last_post_at: lastPost != null ? new Date(lastPost).toISOString() : null, days_since_post: lastPost != null ? Math.floor((now - lastPost) / DAY) : null,
    rate_7d: Math.round(rate7 * 10) / 10, needs_per_day: cyc && !ended && remaining ? Math.round((remaining / Math.max(daysLeft, 1 / 24)) * 10) / 10 : null,
    projected: cyc ? (ended ? count : Math.round(count + rate7 * daysLeft)) : null,
    views, daily,
    spikes: { flags: recentSpikes.length, level: recentSpikes.some((f) => f.level === "high") ? "high" : recentSpikes.length ? "medium" : null, unseen: recentSpikes.filter((f) => !f.seen_at && f.status === "open").length, views_excluded, latest_at: recentSpikes.map((f) => f.end_at).sort().at(-1) ?? null },
    items: inCycle.slice().reverse().map((p) => ({ at: new Date(p.at).toISOString(), platforms: p.platforms, videos: p.videos.map((v) => ({ id: v.id, platform: v.platform, url: v.url, caption: v.caption, views: v.views, thumb_key: v.thumb_key, posted_at: v.posted_at })) })),
  };
}
const byPlatAccount = (posts: Post[], accountId: string) => posts.reduce((s, p) => s + p.videos.filter((v) => v.account_id === accountId).length, 0);

const ORDER: Status[] = ["stopped", "behind", "not_started", "no_start", "missed", "on_track", "met", "upcoming", "off"];
/** Who needs a look first: stopped, then behind, then the rest; within a status, furthest behind first. */
export function sortCreators(xs: CreatorStat[]): CreatorStat[] {
  return [...xs].sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status) || ((b.expected_now ?? 0) - b.posts) - ((a.expected_now ?? 0) - a.posts) || a.name.localeCompare(b.name));
}

// ---------------------------------------------------------------------------------------------------
// Reading and saving
// ---------------------------------------------------------------------------------------------------

export type CreatorsPage = { month: string; this_month: string; months: string[]; tz: string; creators: CreatorStat[]; unlinked: Array<Pick<CreatorAccountRow, "id" | "platform" | "handle" | "display_name" | "avatar_key" | "latest_posted_at" | "owner_kind"> & { avatar_url?: string | null }>;
  counts: Record<"green" | "orange" | "red" | "grey", number> };

export async function loadCreatorsPage(sb: SupabaseClient, month: string, now: number, tz = CONTRACT_TZ): Promise<CreatorsPage> {
  const [cr, ac] = await Promise.all([
    sb.from("content_creators").select("id,name,start_date,posts_per_cycle,on_retainer,contact,note,created_at,updated_at").order("name"),
    sb.from("content_accounts").select("id,platform,handle,display_name,avatar_key,owner_kind,enabled,url,latest_posted_at,creator_id").order("handle"),
  ]);
  if (cr.error) throw cr.error;
  if (ac.error) throw ac.error;
  const creators = (cr.data ?? []) as CreatorRow[];
  const accounts = (ac.data ?? []) as CreatorAccountRow[];
  const linked = accounts.filter((a) => a.creator_id);
  const [y, m] = ym(month)!;
  // the month, two days either side (a pair across midnight on the 1st), and the 7 days before now (the posting rate)
  const from = Math.min(localMidnight(y, m, 1, tz) - 2 * DAY, now - 8 * DAY);
  const to = Math.max(localMidnight(m === 12 ? y + 1 : y, m === 12 ? 1 : m + 1, 1, tz) + 2 * DAY, now + HOUR);
  const ids = linked.map((a) => a.id);
  const videos = ids.length ? await readAll<CreatorVideoRow>((a, b) => sb.from("content_videos").select("id,account_id,platform,url,caption,posted_at,duration_s,views,thumb_key")
    .in("account_id", ids).eq("hidden", false).gte("posted_at", new Date(from).toISOString()).lt("posted_at", new Date(to).toISOString()).order("posted_at").order("id").range(a, b), 20_000) : [];
  // suspicious spike flags (an empty list while the table is missing)
  const sp = await sb.from("content_spike_flags").select("video_id,account_id,level,status,end_at,excess_views,seen_at").in("account_id", ids.length ? ids : ["00000000-0000-0000-0000-000000000000"]).limit(5000);
  const spikes = sp.error ? [] : ((sp.data ?? []) as CreatorSpikeRow[]);
  const stats = sortCreators(creators.map((c) => creatorStat(c, accounts, videos, month, now, tz, spikes)));
  const counts = { green: 0, orange: 0, red: 0, grey: 0 };
  for (const s of stats) if (s.on_retainer) counts[s.tone]++;
  // months to pick: from the earliest start date to this month
  const thisMonth = monthOf(now, tz);
  const starts = creators.map((c) => c.start_date?.slice(0, 7)).filter(isMonth).sort();
  const months: string[] = [];
  for (let x = starts[0] && starts[0] < thisMonth ? starts[0] : thisMonth; x <= thisMonth && months.length < 60; x = addMonths(x, 1)) months.push(x);
  return {
    month, this_month: thisMonth, months, tz, creators: stats, counts,
    unlinked: accounts.filter((a) => !a.creator_id && a.owner_kind === "creator").map((a) => ({ id: a.id, platform: a.platform, handle: a.handle, display_name: a.display_name, avatar_key: a.avatar_key, latest_posted_at: a.latest_posted_at, owner_kind: a.owner_kind })),
  };
}

/** What the owner may save for a creator. */
export function sanitizeCreator(b: any): { row: Omit<CreatorRow, "id">; account_ids: string[] | null } | { error: string } {
  const name = typeof b?.name === "string" ? b.name.trim().slice(0, 80) : "";
  if (!name) return { error: "name_required" };
  let start: string | null = null;
  if (b.start_date != null && b.start_date !== "") {
    const d = ymd(String(b.start_date));
    if (!d || d[0] < 2024 || d[0] > 2100 || new Date(Date.UTC(d[0], d[1] - 1, d[2])).toISOString().slice(0, 10) !== String(b.start_date)) return { error: "invalid_start_date" };
    start = String(b.start_date);
  }
  const per = b.posts_per_cycle == null || b.posts_per_cycle === "" ? POSTS_PER_CYCLE : Number(b.posts_per_cycle);
  if (!Number.isInteger(per) || per < 1 || per > 1000) return { error: "invalid_posts_per_cycle" };
  const text = (v: any, n: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, n) : null);
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  let account_ids: string[] | null = null;
  if (b.account_ids != null) {
    if (!Array.isArray(b.account_ids) || b.account_ids.length > 20 || !b.account_ids.every((x: any) => typeof x === "string" && UUID.test(x))) return { error: "invalid_accounts" };
    account_ids = [...new Set<string>(b.account_ids)];
  }
  return { row: { name, start_date: start, posts_per_cycle: per, on_retainer: b.on_retainer == null ? true : !!b.on_retainer, contact: text(b.contact, 300), note: text(b.note, 1000) }, account_ids };
}
