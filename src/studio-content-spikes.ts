// Suspicious view spikes on tracked videos (Content page, owner only).
//
// Why (Dec 20 2026): @berghustles' Dec 6 reel gained 89,463 views between 8 am and noon PT with 123 likes and 2 comments
// (1 like per 727 views; the same reel's real growth ran 1 like per 22), then fell back to ~250 views an hour at once.
// Those views were 71 % of every view counted that day and cut revenue per 1,000 views to under a third. Views bought from
// a panel, or a boost that delivers views without people, look like this: views jump far above the video's own pace while
// likes and comments keep their old pace. Real reach brings likes and comments with it in proportion.
//
// How a window is judged (every pair of readings 45 min to 6 h 15 min apart, no read gap over 4 h 30 in between: quiet
// accounts are read every 4 hours; a longer gap is a catch-up whose views can't be placed in time):
//   expected likes = views gained x the like rate the video had before (its own counts once it has 2,000 views and is a
//   day old; else its account's median rate). A Poisson z-score (observed - expected) / sqrt(expected) says how unlikely the
//   shortfall is; the ratio observed / expected says how big it is. Speed is views an hour over the video's own pace across
//   the 24 hours before (needs 6 hours of readings, floored at 25 an hour).
//   high:   10,000+ views, likes at or under 25 % of expected, z <= -8, and 10x its own pace (or likes under 15 % when it has
//           no pace yet: a new video)
//   medium:  2,500+ views, likes at or under 40 % of expected, z <= -5, and 4x its own pace (or likes under 30 % with no pace)
//   slow (18 to 26 hours, for views fed in over a day): medium only, 5,000+ views, likes at or under 30 %, z <= -6, 3x pace
// An event is trimmed to its fast readings (10 % or more of its fastest step's pace). A video going viral for real is not flagged: its likes rise with its views. Flagged windows that touch merge into one event.
// The views counted as suspect are the views beyond what the window's likes and the video's own pace account for:
// excess = views - max(own pace x hours, likes / (like rate / 1.5)); the / 1.5 allows for reach to non-followers liking less.
// Method, research and how it scored on our history: tradvio-ops docs/content-performance/SPIKE_FLAGS.md.
//
// What is left out of the page's view totals (and so of revenue per 1,000 views): high flags until the owner marks them
// real, and any flag the owner marks suspicious. Medium flags count until the owner marks them suspicious.
import type { SupabaseClient } from "@supabase/supabase-js";

const HOUR = 3600_000;
export const SPIKE = {
  MIN_SPAN_H: 0.75, MAX_SPAN_H: 6.25, MAX_STEP_H: 4.5, LONG_SPAN_H: 26, BASE_H: 24, BASE_MIN_H: 6, FLOOR_PER_H: 25, OWN_RATE_MIN_VIEWS: 2000, NEW_AGE_H: 24,
  PRIOR_VIEWS: 5000, MIN_EXPECTED_LIKES: 20, FLOOR_DIV: 1.5, OLD_AGE_H: 72,
  HIGH: { views: 10_000, ratio: 0.25, z: -8, speed: 10, ratioNoPace: 0.15 },
  MEDIUM: { views: 2_500, ratio: 0.4, z: -5, speed: 4, ratioNoPace: 0.3 },
  // a day-long window, for views fed in slowly: medium only, and stricter
  SLOW: { views: 5_000, ratio: 0.3, z: -6, speed: 3, ratioNoPace: 0 },
  MERGE_GAP_H: 1,
} as const;

export type SpikeLevel = "medium" | "high";
export type SpikeStatus = "open" | "suspicious" | "real";
export type Reading = { t: number; views: number; likes: number; comments: number };
export type SpikeEvent = {
  video_id: string; account_id: string; level: SpikeLevel; start_at: string; end_at: string; hours: number;
  views: number; likes: number; comments: number; baseline_per_hour: number | null; speed_x: number | null;
  like_rate: number; expected_likes: number; like_ratio: number; z: number; comment_rate: number | null; expected_comments: number | null; comment_ratio: number | null;
  excess_views: number; age_hours: number | null; stopped: boolean | null; reasons: string[]; series: Array<[number, number, number, number]>;
};
/** A stored flag (content_spike_flags). */
export type SpikeFlagRow = Omit<SpikeEvent, "series" | "reasons"> & { id: string; status: SpikeStatus; reasons: string[] | null; series: any; seen_at: string | null; reviewed_at: string | null; note: string | null; created_at: string; updated_at: string };

/** Readings as the highest count so far, oldest first, with no gaps in views (likes and comments carry forward). */
export function readingsOf(snaps: Array<{ captured_at: string; views: number | null; likes: number | null; comments: number | null }>): Reading[] {
  let v = 0, l = 0, c = 0;
  const out: Reading[] = [];
  for (const s of [...snaps].sort((a, b) => Date.parse(a.captured_at) - Date.parse(b.captured_at))) {
    if (s.views == null) continue;
    v = Math.max(v, Number(s.views)); l = Math.max(l, Number(s.likes ?? 0)); c = Math.max(c, Number(s.comments ?? 0));
    out.push({ t: Date.parse(s.captured_at), views: v, likes: l, comments: c });
  }
  return out;
}

const median = (xs: number[]): number | null => { const a = xs.filter(Number.isFinite).sort((p, q) => p - q); if (!a.length) return null; const m = Math.floor(a.length / 2); return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2; };
/** Each account's usual like and comment rate: the median over its videos with 1,000+ views (null with fewer than 3). */
export function accountRates(videos: Array<{ account_id: string; views: number | null; likes: number | null; comments: number | null }>): Map<string, { like: number | null; comment: number | null }> {
  const by = new Map<string, { l: number[]; c: number[] }>();
  for (const v of videos) {
    const views = Number(v.views ?? 0);
    if (views < 1000) continue;
    const e = by.get(v.account_id) ?? { l: [], c: [] };
    if (v.likes != null) e.l.push(Number(v.likes) / views);
    if (v.comments != null) e.c.push(Number(v.comments) / views);
    by.set(v.account_id, e);
  }
  const out = new Map<string, { like: number | null; comment: number | null }>();
  for (const [id, e] of by) out.set(id, { like: e.l.length >= 3 ? median(e.l) : null, comment: e.c.length >= 3 ? median(e.c) : null });
  return out;
}

type Win = { j: number; i: number; level: SpikeLevel };
const rank = (l: SpikeLevel | null) => (l === "high" ? 2 : l === "medium" ? 1 : 0);

/** The numbers of the window from reading j to reading i. */
function measure(rs: Reading[], j: number, i: number, posted: number | null, acct: { like: number | null; comment: number | null } | undefined) {
  const a = rs[j], b = rs[i], hours = (b.t - a.t) / HOUR;
  const views = b.views - a.views, likes = b.likes - a.likes, comments = b.comments - a.comments;
  const age = posted != null ? (a.t - posted) / HOUR : null;
  // own pace over the 24 hours before the window
  let k = j;
  while (k > 0 && a.t - rs[k - 1].t <= SPIKE.BASE_H * HOUR) k--;
  const covered = (a.t - rs[k].t) / HOUR;
  const base = covered >= SPIKE.BASE_MIN_H ? (a.views - rs[k].views) / covered : null;
  // the video's own rate once it has views and a day behind it, blended toward its account's (5,000 views of prior)
  const ownRate = a.views >= SPIKE.OWN_RATE_MIN_VIEWS && (age == null || age >= SPIKE.NEW_AGE_H);
  const blend = (own: number, acc: number | null | undefined) => (acc == null ? own / a.views : (own + SPIKE.PRIOR_VIEWS * acc) / (a.views + SPIKE.PRIOR_VIEWS));
  const likeRate = ownRate ? blend(a.likes, acct?.like) : acct?.like ?? null;
  const commentRate = ownRate ? blend(a.comments, acct?.comment) : acct?.comment ?? null;
  const speed = base != null ? views / hours / Math.max(base, SPIKE.FLOOR_PER_H) : null;
  const expected = likeRate != null ? likeRate * views : null;
  const ratio = expected ? likes / expected : null;
  const z = expected ? (likes - expected) / Math.sqrt(Math.max(1, expected)) : null;
  const expC = commentRate != null ? commentRate * views : null;
  return { hours, views, likes, comments, age, base, likeRate, commentRate, speed, expected, ratio, z, expC, cratio: expC ? comments / expC : null };
}
function levelOf(m: ReturnType<typeof measure>, slow = false): SpikeLevel | null {
  // too few likes expected for a shortfall to mean anything (a video whose likes are hidden reads 0: no expected rate)
  if (m.ratio == null || m.z == null || m.expected == null || m.expected < SPIKE.MIN_EXPECTED_LIKES) return null;
  const pass = (t: { views: number; ratio: number; z: number; speed: number; ratioNoPace: number }) => m.views >= t.views && m.ratio! <= t.ratio && m.z! <= t.z && (m.speed != null ? m.speed >= t.speed : m.ratio! <= t.ratioNoPace);
  if (slow) return pass(SPIKE.SLOW) ? "medium" : null;
  return pass(SPIKE.HIGH) ? "high" : pass(SPIKE.MEDIUM) ? "medium" : null;
}

/** Every suspicious spike in one video's readings. */
export function detectVideo(video: { id: string; account_id: string; posted_at: string | null }, rs: Reading[], acct?: { like: number | null; comment: number | null }): SpikeEvent[] {
  const posted = video.posted_at ? Date.parse(video.posted_at) : null;
  const wins: Win[] = [];
  for (let i = 1; i < rs.length; i++) {
    let best: Win | null = null, bestViews = 0;
    for (let j = i - 1; j >= 0; j--) {
      const span = (rs[i].t - rs[j].t) / HOUR;
      if (span > SPIKE.LONG_SPAN_H) break;
      if ((rs[j + 1].t - rs[j].t) / HOUR > SPIKE.MAX_STEP_H) break; // a catch-up read: the views can't be placed in time
      if (span < SPIKE.MIN_SPAN_H) continue;
      const slow = span > SPIKE.MAX_SPAN_H;
      if (slow && span < 18) continue; // the day window is 18 to 26 hours
      const m = measure(rs, j, i, posted, acct), lv = levelOf(m, slow);
      if (lv && (rank(lv) > rank(best?.level ?? null) || (lv === best?.level && m.views > bestViews))) { best = { j, i, level: lv }; bestViews = m.views; }
    }
    if (best) wins.push(best);
  }
  if (!wins.length) return [];
  // windows that overlap or touch become one event
  wins.sort((x, y) => x.j - y.j);
  const groups: Win[] = [];
  for (const w of wins) {
    const g = groups[groups.length - 1];
    if (g && rs[w.j].t <= rs[g.i].t + SPIKE.MERGE_GAP_H * HOUR) { g.i = Math.max(g.i, w.i); g.level = rank(w.level) > rank(g.level) ? w.level : g.level; }
    else groups.push({ ...w });
  }
  return groups.map((g0) => {
    // trim the event to its fast readings: the windows reach up to 6 hours either side of the burst, so the event runs
    // from the first step at 10 % or more of the fastest step's pace (and 4x the video's own pace) to the last such step
    const g = { ...g0 };
    const m0 = measure(rs, g.j, g.i, posted, acct);
    const pace = (k: number) => (rs[k + 1].views - rs[k].views) / Math.max(1 / 60, (rs[k + 1].t - rs[k].t) / HOUR);
    let top = 0;
    for (let k = g.j; k < g.i; k++) top = Math.max(top, pace(k));
    const fast = Math.max(0.1 * top, SPIKE.MEDIUM.speed * Math.max(m0.base ?? 0, SPIKE.FLOOR_PER_H));
    let a = g.j, b = g.i;
    while (a < b - 1 && pace(a) < fast) a++;
    while (b > a + 1 && pace(b - 1) < fast) b--;
    if (a !== g.j || b !== g.i) {
      const mt = measure(rs, a, b, posted, acct);
      // the trimmed burst keeps the event's level when it still clears the bar on its own (its pace is the event's pace)
      if (mt.ratio != null && mt.ratio <= (g.level === "high" ? SPIKE.HIGH.ratio : SPIKE.MEDIUM.ratio) && mt.views >= SPIKE.MEDIUM.views) { g.j = a; g.i = b; }
    }
    const m = measure(rs, g.j, g.i, posted, acct);
    // views the window's likes can explain, at a generous floor rate (the usual rate / 1.5: reach to non-followers likes less)
    const fromLikes = m.likeRate ? m.likes / (m.likeRate / SPIKE.FLOOR_DIV) : 0;
    const organic = Math.min(m.views, Math.max((m.base ?? 0) * m.hours, fromLikes));
    // did it stop at once? the hour after the event against the event's own pace
    const end = rs[g.i];
    let n = g.i;
    while (n + 1 < rs.length && rs[n + 1].t - end.t <= 1.5 * HOUR) n++;
    const afterH = (rs[n].t - end.t) / HOUR;
    const stopped = afterH >= 0.5 ? (rs[n].views - end.views) / afterH < (m.views / m.hours) * 0.1 : null;
    const reasons = ["likes_low"];
    if (m.cratio != null && m.expC != null && m.expC >= 5 && m.cratio <= 0.3) reasons.push("comments_low");
    if (m.speed != null && m.speed >= SPIKE.MEDIUM.speed) reasons.push("far_above_own_pace");
    if (stopped) reasons.push("stopped_at_once");
    if (m.age != null && m.age >= SPIKE.OLD_AGE_H) reasons.push("old_video");
    // a medium that also stopped at once on an old video, with likes at a quarter or less of expected: high
    let level = g.level;
    if (level === "medium" && stopped && m.age != null && m.age >= SPIKE.OLD_AGE_H && m.ratio! <= SPIKE.HIGH.ratio && m.views >= SPIKE.HIGH.views) level = "high";
    const from = rs[g.j].t - 6 * HOUR, to = end.t + 3 * HOUR;
    const pts = rs.filter((r) => r.t >= from && r.t <= to);
    const step = Math.max(1, Math.ceil(pts.length / 80));
    const series = pts.filter((_, x) => x % step === 0 || x === pts.length - 1).map((r) => [r.t, r.views, r.likes, r.comments] as [number, number, number, number]);
    const r2 = (x: number) => Math.round(x * 100) / 100;
    return {
      video_id: video.id, account_id: video.account_id, level, start_at: new Date(rs[g.j].t).toISOString(), end_at: new Date(end.t).toISOString(), hours: r2(m.hours),
      views: m.views, likes: m.likes, comments: m.comments, baseline_per_hour: m.base == null ? null : Math.round(m.base), speed_x: m.speed == null ? null : r2(m.speed),
      like_rate: m.likeRate!, expected_likes: Math.round(m.expected!), like_ratio: Math.round(m.ratio! * 1000) / 1000, z: Math.round(m.z! * 10) / 10,
      comment_rate: m.commentRate, expected_comments: m.expC == null ? null : Math.round(m.expC), comment_ratio: m.cratio == null ? null : Math.round(m.cratio * 1000) / 1000,
      excess_views: Math.max(0, Math.round(m.views - organic)), age_hours: m.age == null ? null : Math.round(m.age), stopped, reasons, series,
    };
  });
}

/** Does this flag's excess come out of the view totals? */
export function isExcluded(f: Pick<SpikeFlagRow, "status" | "level">): boolean {
  return f.status === "suspicious" || (f.status === "open" && f.level === "high");
}

/** Readings with the excluded flags' extra views taken out: inside a flag in proportion to how far the views had come, after
 *  it in full, so every total, day, pace and sale built on the readings leaves them out alike. Likes and comments stay. */
export function discountReadings<S extends { captured_at: string; views: number | null }>(snaps: S[], flags: Array<Pick<SpikeFlagRow, "start_at" | "end_at" | "excess_views">>): S[] {
  if (!flags.length || !snaps.length) return snaps;
  const at = (t: number) => { let x: S | null = null; for (const s of snaps) { if (Date.parse(s.captured_at) <= t && s.views != null) x = s; else if (Date.parse(s.captured_at) > t) break; } return x?.views ?? null; };
  const cuts = flags.map((f) => { const a = Date.parse(f.start_at), b = Date.parse(f.end_at); const va = at(a), vb = at(b); return { a, b, va, span: va != null && vb != null ? vb - va : null, excess: Number(f.excess_views) || 0 }; }).filter((c) => c.excess > 0);
  if (!cuts.length) return snaps;
  return snaps.map((s) => {
    if (s.views == null) return s;
    const t = Date.parse(s.captured_at);
    let cut = 0;
    for (const c of cuts) {
      if (t <= c.a) continue;
      if (t >= c.b || !c.span || c.va == null) cut += c.excess;
      else cut += c.excess * Math.max(0, Math.min(1, (s.views - c.va) / c.span));
    }
    return cut ? { ...s, views: Math.max(0, Math.round(s.views - cut)) } : s;
  });
}

// ---------------------------------------------------------------------------------------------------
// The scan: run after each read, keep the flags
// ---------------------------------------------------------------------------------------------------
export const SPIKE_SCAN_LOOKBACK_H = 8, SPIKE_SCAN_HISTORY_H = 72;
/** Scan the videos read in the last lookback hours (their last 3 days of readings), store new events and update ongoing
 *  ones. A flag that is new, or that rises from medium to high, is unseen (the bell's red dot). */
export async function scanSpikes(sb: SupabaseClient, now = Date.now(), opts: { lookbackH?: number; log?: (s: string) => void } = {}): Promise<{ videos: number; events: number; created: number; updated: number }> {
  const log = opts.log ?? console.log, lookH = opts.lookbackH ?? SPIKE_SCAN_LOOKBACK_H;
  // the videos read in the window, paged: the database answers at most 1,000 rows a request (Dec 21 2026: the first live
  // scan asked once for a week of readings, about 15,000 rows, saw 1,000 of them and missed the Dec 20 reel)
  const idSet = new Set<string>();
  for (let from = 0; from < 200_000; from += 1000) {
    const r = await sb.from("content_snapshots").select("video_id").gte("captured_at", new Date(now - lookH * HOUR).toISOString()).order("id").range(from, from + 999);
    if (r.error) throw r.error;
    for (const x of (r.data ?? []) as any[]) idSet.add(x.video_id as string);
    if ((r.data ?? []).length < 1000) break;
  }
  const ids = [...idSet];
  if (!ids.length) return { videos: 0, events: 0, created: 0, updated: 0 };
  const since = new Date(now - (lookH + SPIKE_SCAN_HISTORY_H) * HOUR).toISOString();
  const snaps: any[] = [];
  for (let i = 0; i < ids.length; i += 150) {
    for (let from = 0; from < 100_000; from += 1000) {
      const r = await sb.from("content_snapshots").select("video_id,captured_at,views,likes,comments").in("video_id", ids.slice(i, i + 150)).gte("captured_at", since).order("captured_at").order("id").range(from, from + 999);
      if (r.error) throw r.error;
      snaps.push(...(r.data ?? []));
      if ((r.data ?? []).length < 1000) break;
    }
  }
  const vids: any[] = [];
  for (let i = 0; i < ids.length; i += 150) {
    const r = await sb.from("content_videos").select("id,account_id,posted_at,hidden").in("id", ids.slice(i, i + 150)).range(0, 999);
    if (r.error) throw r.error;
    vids.push(...(r.data ?? []));
  }
  const accIds = [...new Set(vids.map((v) => v.account_id))];
  const acctVids: any[] = [];
  for (let from = 0; from < 50_000; from += 1000) {
    const r = await sb.from("content_videos").select("account_id,views,likes,comments").in("account_id", accIds).gte("views", 1000).order("id").range(from, from + 999);
    if (r.error) throw r.error;
    acctVids.push(...(r.data ?? []));
    if ((r.data ?? []).length < 1000) break;
  }
  const rates = accountRates(acctVids);
  const by = new Map<string, any[]>();
  for (const s of snaps) { const l = by.get(s.video_id) ?? []; l.push(s); by.set(s.video_id, l); }
  const events: SpikeEvent[] = [];
  for (const v of vids) if (!v.hidden) events.push(...detectVideo(v, readingsOf(by.get(v.id) ?? []), rates.get(v.account_id)));
  let created = 0, updated = 0;
  for (const e of events) {
    const near = await sb.from("content_spike_flags").select("id,level,start_at,end_at,status").eq("video_id", e.video_id)
      .lte("start_at", new Date(Date.parse(e.end_at) + 2 * HOUR).toISOString()).gte("end_at", new Date(Date.parse(e.start_at) - 2 * HOUR).toISOString()).limit(1);
    if (near.error) throw near.error;
    const old = (near.data ?? [])[0] as any;
    const row = { ...e, updated_at: new Date(now).toISOString() };
    if (old) {
      // one event keeps its earliest start; a later scan sees only the last 3 days, so it never shortens a stored event
      const start = Date.parse(old.start_at) < Date.parse(e.start_at) ? old.start_at : e.start_at;
      const same = start === e.start_at && Date.parse(old.end_at) === Date.parse(e.end_at) && old.level === e.level;
      if (same) continue;
      if (start !== e.start_at) continue; // the stored event began earlier than this scan can see: keep its numbers
      const up: any = { ...row, level: rank(e.level) >= rank(old.level) ? e.level : old.level };
      if (rank(e.level) > rank(old.level) && old.status === "open") up.seen_at = null; // it got worse: new activity
      const r = await sb.from("content_spike_flags").update(up).eq("id", old.id);
      if (r.error) throw r.error;
      updated++;
    } else {
      const r = await sb.from("content_spike_flags").insert({ ...row, status: "open", created_at: new Date(now).toISOString() });
      if (r.error) throw r.error;
      created++;
    }
  }
  if (created || updated) log(`[content] spikes: ${created} new, ${updated} updated (${ids.length} videos scanned)`);
  return { videos: ids.length, events: events.length, created, updated };
}
