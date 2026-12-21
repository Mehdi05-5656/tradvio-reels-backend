import test from "node:test";
import assert from "node:assert/strict";
import { accountRates, detectVideo, discountReadings, isExcluded, readingsOf, type Reading } from "../src/studio-content-spikes.js";
import { creatorStat, type CreatorAccountRow, type CreatorRow, type CreatorVideoRow } from "../src/studio-content-creators.js";

const H = 3600_000, M = 60_000;
const T0 = Date.UTC(2026, 11, 18, 8); // Dec 18 00:00 PT
const video = { id: "v1", account_id: "a1", posted_at: new Date(T0 - 12 * 24 * H).toISOString() }; // 12 days old
const acct = { like: 1 / 40, comment: 1 / 200 };

/** Readings every 15 minutes from T0 for `hours`, views growing by perHour(t) with likes at likeRate of the views gained. */
function series(hours: number, step: (h: number) => { views: number; likeRate: number; commentRate?: number }, start = { views: 100_000, likes: 4_000, comments: 500 }): Reading[] {
  const rs: Reading[] = [];
  let v = start.views, l = start.likes, c = start.comments, lf = 0, cf = 0;
  for (let q = 0; q <= hours * 4; q++) {
    const h = q / 4;
    if (q > 0) {
      const s = step(h);
      const dv = s.views / 4;
      v += dv; lf += dv * s.likeRate; cf += dv * (s.commentRate ?? s.likeRate / 8);
      const dl = Math.floor(lf); lf -= dl; l += dl;
      const dc = Math.floor(cf); cf -= dc; c += dc;
    }
    rs.push({ t: T0 + q * 15 * M, views: Math.round(v), likes: l, comments: c });
  }
  return rs;
}

test("the Dec 20 case: 89k views in 3 hours with almost no likes, on an old reel, is high and trimmed to the burst", () => {
  // 48 h at 150 views an hour (1 like per 25), then 3 h at ~30k an hour with 1 like per 800, then back to 150 an hour
  const rs = series(60, (h) => (h > 48 && h <= 51 ? { views: 29_800, likeRate: 1 / 800, commentRate: 1 / 40_000 } : { views: 150, likeRate: 1 / 25 }));
  const ev = detectVideo(video, rs, acct);
  assert.equal(ev.length, 1);
  const e = ev[0];
  assert.equal(e.level, "high");
  assert.ok(Math.abs(Date.parse(e.start_at) - (T0 + 48 * H)) <= 15 * M, `start ${e.start_at}`);
  assert.ok(Math.abs(Date.parse(e.end_at) - (T0 + 51 * H)) <= 15 * M, `end ${e.end_at}`);
  assert.ok(e.views > 85_000 && e.views < 92_000);
  assert.ok(e.like_ratio < 0.1);
  assert.ok(e.excess_views > 80_000 && e.excess_views < e.views, `excess ${e.excess_views}`);
  assert.ok(e.reasons.includes("stopped_at_once") && e.reasons.includes("old_video") && e.reasons.includes("far_above_own_pace"));
  assert.ok(e.series.length > 10);
});

test("real viral growth is never flagged, however fast: likes rise with the views", () => {
  const rs = series(60, (h) => (h > 48 && h <= 52 ? { views: 25_000, likeRate: 1 / 35 } : { views: 150, likeRate: 1 / 25 }));
  assert.deepEqual(detectVideo(video, rs, acct), []);
});

test("reach to non-followers liking somewhat less (half the usual rate) is not flagged", () => {
  const rs = series(60, (h) => (h > 48 && h <= 52 ? { views: 8_000, likeRate: 1 / 55 } : { views: 150, likeRate: 1 / 25 }));
  assert.deepEqual(detectVideo(video, rs, acct), []);
});

test("a medium spike: 4,000 views in 2 hours at a third of the usual like rate", () => {
  const rs = series(60, (h) => (h > 48 && h <= 50 ? { views: 2_000, likeRate: 1 / 90 } : { views: 100, likeRate: 1 / 25 }));
  const ev = detectVideo(video, rs, acct);
  assert.equal(ev.length, 1);
  assert.equal(ev[0].level, "medium");
});

test("views fed in slowly over a day with no likes are a medium (the day window)", () => {
  const rs = series(80, (h) => (h > 48 && h <= 72 ? { views: 450, likeRate: 0 } : { views: 100, likeRate: 1 / 25 }));
  const ev = detectVideo(video, rs, acct);
  assert.equal(ev.length, 1);
  assert.equal(ev[0].level, "medium");
});

test("a video whose likes are hidden (0 throughout, no account rate) is never flagged", () => {
  const rs = series(60, (h) => (h > 48 && h <= 51 ? { views: 29_800, likeRate: 0 } : { views: 150, likeRate: 0 }), { views: 100_000, likes: 0, comments: 0 });
  assert.deepEqual(detectVideo(video, rs, { like: null, comment: null }), []);
});

test("a catch-up read days later is not a spike: the views can't be placed in time", () => {
  const rs: Reading[] = [
    { t: T0, views: 55_000, likes: 2_000, comments: 300 },
    { t: T0 + 72 * H, views: 88_000, likes: 2_100, comments: 310 },
    { t: T0 + 73 * H, views: 88_200, likes: 2_108, comments: 311 },
  ];
  assert.deepEqual(detectVideo(video, rs, acct), []);
});

test("a new video with no pace yet is judged on its account's like rate, more strictly", () => {
  const fresh = { ...video, posted_at: new Date(T0).toISOString() };
  const good = series(6, () => ({ views: 3_000, likeRate: 1 / 40 }), { views: 0, likes: 0, comments: 0 });
  assert.deepEqual(detectVideo(fresh, good, acct), []);
  const bad = series(6, (h) => (h <= 3 ? { views: 3_000, likeRate: 1 / 300 } : { views: 50, likeRate: 1 / 40 }), { views: 0, likes: 0, comments: 0 });
  const ev = detectVideo(fresh, bad, acct);
  assert.equal(ev.length, 1);
  assert.equal(ev[0].level, "medium");
  assert.equal(ev[0].baseline_per_hour, null);
});

test("readingsOf keeps the highest count so far and skips readings without views", () => {
  const rs = readingsOf([
    { captured_at: new Date(T0 + 2 * H).toISOString(), views: 900, likes: 40, comments: 2 },
    { captured_at: new Date(T0).toISOString(), views: 1000, likes: 50, comments: 3 },
    { captured_at: new Date(T0 + H).toISOString(), views: null, likes: 60, comments: 3 },
  ]);
  assert.deepEqual(rs.map((r) => r.views), [1000, 1000]);
  assert.deepEqual(rs.map((r) => r.likes), [50, 50]);
});

test("accountRates: the median over videos with 1,000+ views, null under 3", () => {
  const r = accountRates([
    { account_id: "a", views: 1000, likes: 50, comments: 5 }, { account_id: "a", views: 2000, likes: 40, comments: 4 }, { account_id: "a", views: 4000, likes: 100, comments: 8 },
    { account_id: "a", views: 500, likes: 400, comments: 4 }, { account_id: "b", views: 5000, likes: 100, comments: 1 },
  ]);
  assert.equal(r.get("a")!.like, 0.025);
  assert.equal(r.get("b")!.like, null);
});

test("isExcluded: high flags until marked real, mediums only when marked suspicious", () => {
  assert.equal(isExcluded({ status: "open", level: "high" }), true);
  assert.equal(isExcluded({ status: "open", level: "medium" }), false);
  assert.equal(isExcluded({ status: "suspicious", level: "medium" }), true);
  assert.equal(isExcluded({ status: "real", level: "high" }), false);
});

test("discountReadings takes the excess out: in proportion inside the event, in full after it", () => {
  const at = (h: number) => new Date(T0 + h * H).toISOString();
  const snaps = [{ captured_at: at(0), views: 100_000 }, { captured_at: at(1), views: 100_150 }, { captured_at: at(2), views: 145_000 }, { captured_at: at(3), views: 190_150 }, { captured_at: at(4), views: 190_300 }];
  const out = discountReadings(snaps, [{ start_at: at(1), end_at: at(3), excess_views: 89_700 }]);
  assert.deepEqual(out.map((s) => s.views), [100_000, 100_150, 100_300, 100_450, 100_600]);
  assert.deepEqual(discountReadings(snaps, []), snaps);
});

test("creatorStat: a creator's open high flag shows on them and its extra views come out of their views", () => {
  const DEC1 = Date.UTC(2026, 11, 1, 8);
  const c: CreatorRow = { id: "c1", name: "K", start_date: "2026-12-01", posts_per_cycle: 45, on_retainer: true, contact: null, note: null } as any;
  const accounts: CreatorAccountRow[] = [{ id: "a1", platform: "instagram", handle: "k", display_name: null, avatar_key: null, owner_kind: "creator", enabled: true, url: null, latest_posted_at: null, creator_id: "c1" }];
  const videos: CreatorVideoRow[] = [{ id: "v1", account_id: "a1", platform: "instagram", url: "u", caption: null, posted_at: new Date(DEC1 + 5 * 24 * H).toISOString(), duration_s: 10, views: 200_000, thumb_key: null }];
  const now = DEC1 + 20 * 24 * H;
  const s = creatorStat(c, accounts, videos, "2026-12", now, undefined, [{ video_id: "v1", account_id: "a1", level: "high", status: "open", end_at: new Date(now - 24 * H).toISOString(), excess_views: 85_000, seen_at: null }]);
  assert.equal(s.views, 115_000);
  assert.deepEqual({ ...s.spikes, latest_at: null }, { flags: 1, level: "high", unseen: 1, views_excluded: 85_000, latest_at: null });
  const r = creatorStat(c, accounts, videos, "2026-12", now, undefined, [{ video_id: "v1", account_id: "a1", level: "high", status: "real", end_at: new Date(now - 24 * H).toISOString(), excess_views: 85_000, seen_at: "x" }]);
  assert.equal(r.views, 200_000);
  assert.equal(r.spikes.flags, 0);
});

test("scanSpikes pages every reading (the database answers 1,000 rows at most) and stores the Dec 20 event once", async () => {
  const { scanSpikes } = await import("../src/studio-content-spikes.js");
  const NOW = T0 + 60 * H;
  // 30 quiet videos read every 15 minutes (7,230 readings) and the spiking one, whose readings come last by id
  const snaps: any[] = [];
  for (let v = 0; v < 30; v++) for (let q = 0; q <= 60 * 4; q++) snaps.push({ id: snaps.length + 1, video_id: `q${v}`, captured_at: new Date(T0 + q * 15 * M).toISOString(), views: 1000 + q * 10, likes: 40 + Math.floor(q / 2), comments: 5 });
  const spike = series(60, (h) => (h > 48 && h <= 51 ? { views: 29_800, likeRate: 1 / 800, commentRate: 1 / 40_000 } : { views: 150, likeRate: 1 / 25 }));
  for (const r of spike) snaps.push({ id: snaps.length + 1, video_id: "v1", captured_at: new Date(r.t).toISOString(), views: r.views, likes: r.likes, comments: r.comments });
  const videos = [{ id: "v1", account_id: "a1", posted_at: video.posted_at, hidden: false, views: 190_000, likes: 4_600, comments: 560 }, ...Array.from({ length: 30 }, (_, v) => ({ id: `q${v}`, account_id: "a1", posted_at: video.posted_at, hidden: false, views: 3_400, likes: 160, comments: 5 }))];
  const flags: any[] = [];
  const CAP = 1000;
  const sb: any = { from(table: string) {
    const f: Array<(r: any) => boolean> = []; let lo = 0, hi = Infinity, op: any = null;
    const q: any = {
      select() { return q; }, order() { return q; }, limit() { return q; },
      gte(k: string, v: any) { f.push((r) => r[k] >= v); return q; }, lte(k: string, v: any) { f.push((r) => r[k] <= v); return q; },
      eq(k: string, v: any) { f.push((r) => r[k] === v); return q; }, in(k: string, v: any[]) { f.push((r) => v.includes(r[k])); return q; },
      range(a: number, b: number) { lo = a; hi = b; return q; },
      insert(v: any) { op = { kind: "insert", v }; return q; }, update(v: any) { op = { kind: "update", v }; return q; },
      then(res: any, rej: any) {
        const rows = table === "content_snapshots" ? snaps : table === "content_videos" ? videos : flags;
        if (op?.kind === "insert") { flags.push({ id: `f${flags.length + 1}`, ...op.v }); return Promise.resolve({ data: null, error: null }).then(res, rej); }
        if (op?.kind === "update") { for (const r of flags.filter((r) => f.every((g) => g(r)))) Object.assign(r, op.v); return Promise.resolve({ data: null, error: null }).then(res, rej); }
        const all = rows.filter((r) => f.every((g) => g(r)));
        const page = all.slice(lo, Math.min(hi + 1, lo + CAP)); // like PostgREST: never more than 1,000 rows
        return Promise.resolve({ data: page, error: null }).then(res, rej);
      },
    };
    return q;
  } };
  const r = await scanSpikes(sb, NOW, { lookbackH: 7 * 24, log: () => {} });
  assert.equal(r.videos, 31, "every video read in the week, not the first 1,000 rows' worth");
  assert.equal(r.created, 1);
  assert.equal(flags[0].level, "high"); assert.equal(flags[0].status, "open"); assert.equal(flags[0].video_id, "v1");
  const again = await scanSpikes(sb, NOW + 15 * M, { lookbackH: 7 * 24, log: () => {} });
  assert.equal(again.created, 0, "the same event is never stored twice");
  assert.equal(flags.length, 1);
});
