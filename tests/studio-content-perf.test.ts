import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { readVideos, isDue, pullContent, pullMovers, resetLastRead, resetPicked, dayGains, parseSingle, summarize, pace1h, rangeFor, rangeBetween, sanitizeAccountInput, parseProfileLink, median, thinSnapshots, HOUR, DAY, type AccountRow, type VideoRow, type SnapshotRow, type SignupRow } from "../src/studio-content-perf.js";
import { registerContentPerf } from "../src/studio-content-perf-routes.js";
import { sanitizeAnswers } from "../src/studio-onboarding.js";
import { clearAdminCacheForTests } from "../src/studio-admin-auth.js";

const NOW = Date.parse("2026-11-19T20:00:00Z"); // noon PT
const PT = -480;
const A1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", A2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const iso = (t: number) => new Date(t).toISOString();

function account(over: Partial<AccountRow> = {}): AccountRow {
  return { id: A1, platform: "tiktok", handle: "bty.clips", url: null, display_name: null, owner_kind: "creator", cost_usd_per_video: null, cost_usd_per_month: null, default_feature: null, enabled: true,
    tracking_since: iso(NOW - 5 * DAY), followers: 1000, avatar_key: null, latest_posted_at: null, last_pulled_at: null, last_profile_at: null, last_status: null, last_error: null, ...over };
}
function video(id: string, over: Partial<VideoRow> = {}): VideoRow {
  return { id, account_id: A1, platform: "tiktok", platform_post_id: id, url: `https://www.tiktok.com/@bty.clips/video/${id}`, caption: `video ${id}`, posted_at: iso(NOW - 2 * DAY), duration_s: 25, thumb_key: null,
    first_seen_at: iso(NOW - 2 * DAY), pre_tracking: false, base_views: 100, base_likes: 10, base_comments: 1, base_shares: 1, base_saves: 1, views: 100, likes: 10, comments: 1, shares: 1, saves: 1, latest_at: iso(NOW - 2 * DAY),
    tags: {}, tag_source: null, cost_usd: null, variant_of: null, hidden: false, ...over };
}
const snap = (video_id: string, at: number, views: number, likes = 10): SnapshotRow => ({ video_id, captured_at: iso(at), views, likes, comments: 1, shares: 1, saves: 1 });
function signup(i: number, over: Partial<SignupRow> = {}): SignupRow {
  return { user_id: `u${i}`, created_at: iso(NOW - 3 * HOUR), heard: "tiktok", heard_account: null, heard_video: null, utm_source: null, country: "US", paid: false, paid_at: null, net_usd: 0, internal: false, ...over };
}

test("cadence: never pulled is due; hourly with a video under 48 h, every 4 hours otherwise; disabled never", () => {
  assert.equal(isDue(account(), NOW), true);
  assert.equal(isDue(account({ enabled: false }), NOW), false);
  const hot = account({ latest_posted_at: iso(NOW - 10 * HOUR), last_pulled_at: iso(NOW - 61 * 60_000) });
  assert.equal(isDue(hot, NOW), true);
  assert.equal(isDue({ ...hot, last_pulled_at: iso(NOW - 30 * 60_000) }, NOW), false);
  const quiet = account({ latest_posted_at: iso(NOW - 3 * DAY), last_pulled_at: iso(NOW - 2 * HOUR) });
  assert.equal(isDue(quiet, NOW), false, "two hours is not enough for a quiet account");
  assert.equal(isDue({ ...quiet, last_pulled_at: iso(NOW - 5 * HOUR) }, NOW), true);
});

test("summarize: gains are latest minus the baseline (never lifetime); pre-tracking videos are out unless asked; a downward revision is clamped and noted", () => {
  const v1 = video("1", { views: 5000, likes: 400 }), v2 = video("2", { views: 300 }), pre = video("3", { pre_tracking: true, posted_at: iso(NOW - 30 * DAY), base_views: 900000, views: 950000 });
  const snapshots = [snap("1", NOW - 2 * DAY, 100), snap("1", NOW - DAY, 1500, 120), snap("1", NOW - 2 * HOUR, 4200, 300), snap("1", NOW - 30 * 60_000, 5000, 400), snap("2", NOW - 2 * DAY, 100), snap("2", NOW - DAY, 400), snap("2", NOW - HOUR, 300), snap("3", NOW - DAY, 950000)];
  const base = { accounts: [account()], videos: [v1, v2, pre], snapshots, account_snapshots: [], signups: [] as SignupRow[] };
  const s = summarize({ ...base, range: rangeFor(7, PT, NOW), hide_pre: true });
  assert.equal(s.kpis.views, 4900 + 300, "v1 gained 4,900 since its first reading; v2 reached 400 from a baseline of 100, its later 300 is read as the 400 it had (a count never falls)");
  const o1 = s.videos.find((v) => v.id === "1")!;
  assert.equal(o1.gain.views, 4900); assert.equal(o1.velocity_1h, 800, "the last hour: 4,200 to 5,000"); assert.equal(o1.velocity_24h, 3500);
  assert.equal(o1.engagement, (390 + 0 + 0 + 0) / 4900);
  const o2 = s.videos.find((v) => v.id === "2")!;
  assert.equal(o2.gain.views, 300); assert.equal(o2.gain.revised, true); assert.equal(o2.latest.views, 400);
  assert.ok(s.notes.some((n) => /revised a count downward/.test(n)));
  assert.equal(s.videos.length, 2, "hide_pre leaves the video posted before tracking out");
  assert.equal(s.accounts[0].videos_pre, 1);
  const withPre = summarize({ ...base, range: rangeFor(7, PT, NOW) });
  assert.equal(withPre.videos.length, 3, "by default every video counts, the ones posted before tracking too");
  assert.equal(withPre.videos.find((v) => v.id === "3")!.gain.views, 50000, "only the gain since its first reading counts, never the 950,000");
  assert.equal(withPre.kpis.views, 5200 + 50000);
  assert.equal(s.now[0].id, "1", "pulling views now: the biggest 24-hour gain first");
  assert.equal(s.daily.length, 7);
  assert.ok(s.daily.reduce((a, d) => a + d.views, 0) >= s.kpis.views, "the days add up to at least the total (a day never goes below zero, so a revision can make them add up to more)");
  assert.equal(s.daily.at(-1)!.day, "2026-11-19");
});

test("summarize: sign-ups named at sign-up count as stated, a link's utm_source as link, the rest as unknown; paid inherits; words match one video", () => {
  const v1 = video("1", { caption: "I used Clone8 Clips to cut this podcast", views: 2000 }), v2 = video("2", { caption: "my morning routine", views: 500 });
  const signups = [
    signup(1, { heard_account: A1, paid: true, net_usd: 27.86, heard_video: "the podcast one" }),
    signup(2, { heard_account: `tiktok:@bty.clips` }),
    signup(3, { utm_source: "bty.clips" }),
    signup(4), signup(5, { heard: "instagram", heard_account: "unsure" }),
    signup(6, { heard_account: A1, internal: true }),
    signup(7, { heard_account: A1, created_at: iso(NOW - 10 * DAY) }),
  ];
  const s = summarize({ accounts: [account({ cost_usd_per_video: 20 })], videos: [v1, v2], snapshots: [snap("1", NOW - HOUR, 2000), snap("2", NOW - HOUR, 500)], account_snapshots: [{ account_id: A1, day: "2026-11-12", followers: 900 }, { account_id: A1, day: "2026-11-19", followers: 1100 }], signups, range: rangeFor(7, PT, NOW) });
  assert.equal(s.kpis.signups, 5, "internal and out-of-range sign-ups are left out");
  assert.equal(s.kpis.signups_stated, 2); assert.equal(s.kpis.signups_link, 1); assert.equal(s.kpis.signups_unknown, 2);
  assert.equal(s.kpis.paid, 1); assert.equal(s.kpis.paid_attributed, 1); assert.equal(s.kpis.net_usd, 27.86);
  assert.equal(s.kpis.conversion_attributed, null, "a rate needs 10 attributed sign-ups");
  const a = s.accounts[0];
  assert.equal(a.signups_stated, 2); assert.equal(a.signups_link, 1); assert.equal(a.paid, 1);
  assert.equal(a.followers_delta, 200);
  assert.equal(a.cost_usd, 40, "two videos posted in the range at $20");
  assert.equal(a.cpm_usd, (40 / 2300) * 1000); assert.equal(a.cost_per_signup, 40 / 3); assert.equal(a.cost_per_paid, 40);
  assert.equal(s.kpis.cost_per_paid, 40);
  const o1 = s.videos.find((v) => v.id === "1")!;
  assert.equal(o1.signups_stated, 1, "'the podcast one' matches the clips caption and no other"); assert.equal(o1.paid, 1);
  assert.equal(s.stated.length, 2); assert.equal(s.stated[0].handle, "bty.clips");
  assert.equal(s.by_feature.length, 1); assert.equal(s.by_feature[0].feature, "none"); assert.equal(s.by_feature[0].enough, false, "two videos say nothing");
  assert.ok(s.notes.every((n) => !/No account has a cost/.test(n)));
});

test("version 6 sign-up: a tracked handle typed in \"Which account or video?\" counts as stated; other words do not", () => {
  const signups = [signup(1, { heard_video: "@bty.clips" }), signup(2, { heard_video: "your video about clipping bty.clips." }), signup(3, { heard_video: "the SEKAI dragon video" }), signup(4, { heard_video: "bt" })];
  const s = summarize({ accounts: [account({})], videos: [], snapshots: [], account_snapshots: [], signups, range: rangeFor(7, PT, NOW) } as any);
  assert.equal(s.kpis.signups_stated, 2, "@bty.clips and bty.clips in a sentence"); assert.equal(s.kpis.signups_unknown, 2);
});
test("rangeFor: whole local days back from now; 'all' starts at tracking", () => {
  const r = rangeFor(7, PT, NOW);
  assert.equal(new Date(r.since).toISOString(), "2026-11-13T08:00:00.000Z", "7 days back to midnight PT");
  assert.equal(rangeFor(null, PT, NOW, "2026-11-18T19:00:00Z").since, Date.parse("2026-11-18T08:00:00Z"), "'all' starts at the local midnight of the tracking start, so the chart shows whole days");
  assert.equal(rangeFor(null, PT, NOW, "2026-11-18T19:00:00Z", "2026-11-03T15:00:00Z").since, Date.parse("2026-11-03T08:00:00Z"), "or at the oldest post of an account that counts its history");
  assert.equal(median([3, 1, 2]), 2); assert.equal(median([]), null);
});

test("account input: a handle or a pasted link, costs to the cent, features from the list; junk refused", () => {
  assert.deepEqual(parseProfileLink("https://www.instagram.com/bty.clips/reels/"), { platform: "instagram", handle: "bty.clips" });
  assert.deepEqual(parseProfileLink("https://www.tiktok.com/@bty.clips?_r=1"), { platform: "tiktok", handle: "bty.clips" });
  assert.equal(parseProfileLink("https://x.com/bty"), null);
  const ok = sanitizeAccountInput({ platform: "tiktok", handle: "@bty.clips", cost_usd_per_video: "12.345", default_feature: "clips", owner_kind: "ours", enabled: 1 });
  assert.deepEqual(ok, { platform: "tiktok", handle: "bty.clips", cost_usd_per_video: 12.35, default_feature: "clips", owner_kind: "ours", enabled: true });
  assert.deepEqual(sanitizeAccountInput({ handle: "bad handle" }), { error: "invalid_handle" });
  assert.deepEqual(sanitizeAccountInput({ default_feature: "nope" }), { error: "invalid_feature" });
  assert.deepEqual(sanitizeAccountInput({ cost_usd_per_month: -1 }), { error: "invalid_cost_usd_per_month" });
  assert.deepEqual(sanitizeAccountInput({ cost_usd_per_month: "" }), { cost_usd_per_month: null });
});

test("sign-up answers keep the account they saw and a few words about the video", () => {
  const a = sanitizeAnswers({ role: "clipper", heard: "tiktok", heard_account: A1, heard_video: "the one with the podcast clip", version: 3 });
  assert.equal(a.heard_account, A1); assert.equal(a.heard_video, "the one with the podcast clip"); assert.equal(a.heard, "tiktok");
  assert.equal(sanitizeAnswers({ heard_account: "unsure" }).heard_account, "unsure");
  assert.equal(sanitizeAnswers({ heard_account: "<script>" }).heard_account, "script", "only word characters survive");
});

// ---------------------------------------------------------------------------------------------------
/** Ids shaped like the real ones (the routes refuse anything that is not a uuid). */
const fakeId = (table: string, n: number) => `00000000-0000-4000-8000-${String(Math.abs([...table].reduce((h, c) => h * 31 + c.charCodeAt(0), 7)) % 1e6).padStart(6, "0")}${String(n).padStart(6, "0")}`;
function fakeSb(tables: Record<string, any[]>) {
  const uploads: string[] = [];
  const keyOf: Record<string, string[]> = { content_accounts: ["platform", "handle"], content_account_snapshots: ["account_id", "day"] };
  const sb: any = {
    tables, uploads,
    storage: { from: () => ({
      upload: async (k: string) => { uploads.push(k); return { data: { path: k }, error: null }; },
      createSignedUrls: async (ks: string[]) => ({ data: ks.map((k) => ({ path: k, signedUrl: `https://signed/${k}` })), error: null }),
    }) },
    auth: { admin: { getUserById: async (id: string) => ({ data: { user: { id, email: "support@clone8.io", email_confirmed_at: "2026-01-01T00:00:00Z" } } }), listUsers: async () => ({ data: { users: [] } }) } },
    from(table: string) {
      const filters: ((r: any) => boolean)[] = [];
      let op: any = null, single = false, maybe = false;
      const q: any = {
        select() { return q; }, order() { return q; }, limit() { return q; }, range() { return q; },
        eq(k: string, v: any) { filters.push((r) => r[k] === v); return q; }, in(k: string, v: any[]) { filters.push((r) => v.includes(r[k])); return q; },
        gte(k: string, v: any) { filters.push((r) => r[k] != null && r[k] >= v); return q; },
        maybeSingle() { maybe = true; return q; }, single() { single = true; return q; },
        insert(v: any) { op = { kind: "insert", v }; return q; }, update(v: any) { op = { kind: "update", v }; return q; }, upsert(v: any) { op = { kind: "upsert", v }; return q; },
        then(res: any, rej: any) {
          const t = (tables[table] ??= []);
          let out: any[] = [];
          if (op?.kind === "insert") { for (const v of [].concat(op.v)) { const row = { id: fakeId(table, t.length + 1), created_at: new Date().toISOString(), ...v }; t.push(row); out.push(row); } }
          else if (op?.kind === "upsert") { for (const v of [].concat(op.v)) { const ks = keyOf[table] ?? ["id"]; const hit = t.find((r) => ks.every((k) => r[k] === (v as any)[k])); if (hit) { Object.assign(hit, v); out.push(hit); } else { const row = { id: fakeId(table, t.length + 1), ...(v as any) }; t.push(row); out.push(row); } } }
          else if (op?.kind === "update") { out = t.filter((r) => filters.every((f) => f(r))); for (const r of out) Object.assign(r, op.v); }
          else out = t.filter((r) => filters.every((f) => f(r)));
          return Promise.resolve({ data: single || maybe ? out[0] ?? null : out, error: single && !out.length ? { message: "no rows" } : null }).then(res, rej);
        },
      };
      return q;
    },
  };
  return sb;
}
function fakeNet(views: Record<string, number>, opts: { notFound?: string[] } = {}) {
  const calls: string[] = [];
  const f: any = async (url: string) => {
    calls.push(url);
    const handle = new URL(url).searchParams.get("handle") ?? "";
    if (opts.notFound?.includes(handle)) return new Response("{}", { status: 404 });
    if (url.includes("/v3/tiktok/profile/videos")) return new Response(JSON.stringify({ aweme_list: Object.entries(views).map(([id, v], i) => ({ aweme_id: id, desc: `clip ${id}`, create_time: Math.floor((NOW - (i + 1) * 6 * HOUR) / 1000), statistics: { play_count: v, digg_count: 5, comment_count: 1, share_count: 2, collect_count: 1 }, video: { duration: 20, cover: { url_list: ["https://img/c.jpg"] } } })) }));
    if (url.includes("/v1/tiktok/profile")) return new Response(JSON.stringify({ user: { nickname: "BTY", avatarMedium: "https://img/a.jpg" }, stats: { followerCount: 1234 } }));
    if (url.includes("/v1/instagram/user/reels")) return new Response(JSON.stringify({ items: [{ media: { code: "IGCODE1", taken_at: Math.floor((NOW - DAY) / 1000), product_type: "clips", play_count: views.IGCODE1 ?? 10, like_count: 1, comment_count: 0, video_duration: 12 } }] }));
    if (url.includes("/v1/instagram/profile")) return new Response(JSON.stringify({ data: { user: { edge_followed_by: { count: 50 }, full_name: "Ray", profile_pic_url: "https://img/r.jpg" } } }));
    if (url.startsWith("https://img/")) return new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "image/jpeg" } });
    return new Response("{}", { status: 404 });
  };
  return { f, calls };
}
const ENV = { SCRAPECREATORS_API_KEY: "sc", STUDIO_CONTENT_PERF_ENABLED: "true" } as Record<string, string>;

test("pull: the first reading sets the baseline and tracking_since; a changed count writes one snapshot; unchanged writes nothing; followers once a day", async () => {
  const tables: Record<string, any[]> = { content_accounts: [{ ...account({ tracking_since: null, followers: null }), id: A1 }] };
  const sb = fakeSb(tables); const net = fakeNet({ "7000000000000000001": 1000, "7000000000000000002": 50 });
  const r1 = await pullContent(sb, { env: ENV, fetch: net.f, log: () => {}, now: () => NOW });
  assert.deepEqual([r1.accounts, r1.videos_new, r1.snapshots, r1.errors], [1, 2, 2, []]);
  const a = tables.content_accounts[0];
  assert.equal(a.tracking_since, iso(NOW)); assert.equal(a.followers, 1234); assert.equal(a.display_name, "BTY"); assert.equal(a.avatar_key, "content/avatars/tiktok-bty.clips.jpg");
  const v = tables.content_videos.find((x) => x.platform_post_id === "7000000000000000001");
  assert.equal(v.base_views, 1000); assert.equal(v.views, 1000); assert.equal(v.pre_tracking, true, "posted before this first reading: pre-tracking (still counted from here on)");
  assert.equal(a.last_deep_at, iso(NOW)); assert.match(a.last_status, /every page/);
  assert.equal(v.thumb_key, "content/tiktok/7000000000000000001.jpg");
  assert.equal(tables.content_account_snapshots.length, 1);
  assert.equal(net.calls.filter((c) => c.includes("scrapecreators")).length, 2, "one page of videos (the fake has no more) and one profile");
  // an hour later: one video moved
  const net2 = fakeNet({ "7000000000000000001": 1400, "7000000000000000002": 50 });
  const r2 = await pullContent(sb, { env: ENV, fetch: net2.f, log: () => {}, now: () => NOW + HOUR }, { force: true });
  assert.deepEqual([r2.videos_new, r2.snapshots], [0, 1]);
  assert.equal(tables.content_snapshots.length, 3);
  assert.equal(v.views, 1400); assert.equal(v.base_views, 1000, "the baseline never moves");
  assert.equal(net2.calls.filter((c) => c.includes("/v1/tiktok/profile?")).length, 0, "the profile is read once a day");
  assert.equal(tables.content_accounts[0].last_deep_at, iso(NOW), "the deep read is once a day too");
  assert.equal(tables.content_accounts[0].last_status, "ok: 2 videos read");
});

test("pull: an account that answers 404 is marked and retried in 15 minutes; the others still read", async () => {
  const tables: Record<string, any[]> = { content_accounts: [{ ...account(), id: A1, handle: "gone" }, { ...account({ platform: "instagram", handle: "raycrado" }), id: A2 }] };
  const sb = fakeSb(tables); const net = fakeNet({ IGCODE1: 77 }, { notFound: ["gone"] });
  const r = await pullContent(sb, { env: ENV, fetch: net.f, log: () => {}, now: () => NOW });
  assert.equal(r.accounts, 1); assert.deepEqual(r.errors, ["tiktok:gone: account_not_found"]);
  assert.equal(tables.content_accounts[0].last_status, "error"); assert.equal(tables.content_accounts[0].last_error, "account_not_found");
  assert.equal(NOW - Date.parse(tables.content_accounts[0].last_pulled_at), 45 * 60_000, "due again in 15 minutes");
  assert.equal(tables.content_videos.length, 1); assert.equal(tables.content_videos[0].platform, "instagram");
  // every read is in content_reads, the failed one too (Dec 21 2026)
  await new Promise((r) => setTimeout(r, 5));
  const reads = (tables.content_reads ?? []).map((x: any) => [x.handle, x.kind, x.source, x.ok, x.error ?? null]);
  assert.deepEqual(reads.sort(), [["gone", "read", "scrapecreators", false, "account_not_found"], ["raycrado", "read", "scrapecreators", true, null]]);
});

test("routes: the owner's account only; the page's numbers come signed; an account can be added by link; the sign-up list is open to any signed-in person", async () => {
  clearAdminCacheForTests();
  const tables: Record<string, any[]> = { content_accounts: [], content_videos: [], content_snapshots: [], content_account_snapshots: [], studio_customers: [], studio_stripe_events: [] };
  const sb = fakeSb(tables); const net = fakeNet({ "7000000000000000001": 10 });
  const app = express(); app.use(express.json());
  const ME = "cccccccc-cccc-4ccc-8ccc-cccccccccccc", OTHER = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
  app.use((req: any, _res, next) => { const who = req.headers["x-who"]; req.auth = who === "me" ? { user_id: ME, email: "support@clone8.io" } : who === "other" ? { user_id: OTHER, email: "ann@example.com" } : undefined; next(); });
  registerContentPerf(app, () => sb, { env: ENV, fetch: net.f, log: () => {}, now: () => NOW });
  const srv = app.listen(0); const port = (srv.address() as any).port; const base = `http://127.0.0.1:${port}`;
  try {
    assert.equal((await fetch(`${base}/api/studio/admin/content`, { headers: { "x-who": "other" } })).status, 404, "not the owner: as if the page did not exist");
    assert.equal((await fetch(`${base}/api/studio/admin/content`)).status, 404);
    const add = await fetch(`${base}/api/studio/admin/content/accounts`, { method: "POST", headers: { "content-type": "application/json", "x-who": "me" }, body: JSON.stringify({ link: "https://www.tiktok.com/@bty.clips?_r=1", owner_kind: "creator", cost_usd_per_video: 15 }) });
    const addBody = await add.json();
    assert.equal(add.status, 200, JSON.stringify(addBody));
    const added = addBody.account;
    assert.equal(added.handle, "bty.clips"); assert.equal(added.platform, "tiktok"); assert.equal(added.url, "https://www.tiktok.com/@bty.clips");
    await new Promise((r) => setTimeout(r, 50)); // the new account is read in the background
    assert.equal(tables.content_videos.length, 1);
    const bad = await fetch(`${base}/api/studio/admin/content/accounts`, { method: "POST", headers: { "content-type": "application/json", "x-who": "me" }, body: JSON.stringify({ link: "https://x.com/nope" }) });
    assert.equal(bad.status, 400);
    const page = await fetch(`${base}/api/studio/admin/content?days=7&tz=-480`, { headers: { "x-who": "me" } });
    assert.equal(page.status, 200);
    const body = await page.json();
    assert.equal(body.accounts.length, 1); assert.equal(body.accounts[0].avatar_url, "https://signed/content/avatars/tiktok-bty.clips.jpg");
    assert.equal(body.videos.length, 1); assert.equal(body.videos[0].thumb_url, "https://signed/content/tiktok/7000000000000000001.jpg");
    assert.equal(body.kpis.views, 0, "the first reading is the baseline: nothing gained yet");
    assert.ok(Array.isArray(body.features));
    const tag = await fetch(`${base}/api/studio/admin/content/videos/${body.videos[0].id}`, { method: "POST", headers: { "content-type": "application/json", "x-who": "me" }, body: JSON.stringify({ feature: "clips" }) });
    assert.equal(tag.status, 200); assert.deepEqual((await tag.json()).video.tags, { feature: "clips" });
    assert.equal((await fetch(`${base}/api/studio/admin/content/videos/${body.videos[0].id}`, { method: "POST", headers: { "content-type": "application/json", "x-who": "me" }, body: JSON.stringify({ feature: "nope" }) })).status, 400);
    const list = await fetch(`${base}/api/studio/content/accounts`, { headers: { "x-who": "other" } });
    assert.equal(list.status, 200);
    const l = await list.json();
    assert.deepEqual(Object.keys(l.accounts[0]).sort(), ["avatar_url", "display_name", "handle", "id", "platform"], "nothing about costs or readings leaves the admin");
    assert.equal((await fetch(`${base}/api/studio/content/accounts`)).status, 401);
    const pull = await fetch(`${base}/api/studio/admin/content/pull`, { method: "POST", headers: { "content-type": "application/json", "x-who": "me" }, body: "{}" });
    assert.equal(pull.status, 200);
    assert.equal((await fetch(`${base}/api/studio/admin/content/pull`, { method: "POST", headers: { "content-type": "application/json", "x-who": "me" }, body: "{}" })).status, 429, "once every 10 minutes by hand");
  } finally { srv.close(); }
});

test("routes: with the gate off every route answers as if absent, and the sign-up list is empty", async () => {
  clearAdminCacheForTests();
  const sb = fakeSb({ content_accounts: [] });
  const app = express(); app.use(express.json());
  app.use((req: any, _res, next) => { req.auth = { user_id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", email: "support@clone8.io" }; next(); });
  registerContentPerf(app, () => sb, { env: { SCRAPECREATORS_API_KEY: "sc" }, fetch: fakeNet({}).f, now: () => NOW });
  const srv = app.listen(0); const base = `http://127.0.0.1:${(srv.address() as any).port}`;
  try {
    assert.equal((await fetch(`${base}/api/studio/admin/content`)).status, 404);
    assert.deepEqual(await (await fetch(`${base}/api/studio/content/accounts`)).json(), { accounts: [] });
  } finally { srv.close(); }
});

test("the account's usual day: what one of its new videos gains a day over its first 3 days, the same whatever the range; readings in any order", () => {
  const vids = [
    video("1", { posted_at: iso(NOW - 4 * DAY), first_seen_at: iso(NOW - 4 * DAY), base_views: 0, views: 4000 }),
    video("2", { posted_at: iso(NOW - 2 * DAY), first_seen_at: iso(NOW - 2 * DAY), base_views: 0, views: 200 }),
    video("3", { posted_at: iso(NOW - 2 * DAY), first_seen_at: iso(NOW - 2 * DAY), base_views: 0, views: 600 }),
    video("4", { posted_at: iso(NOW - HOUR), first_seen_at: iso(NOW - HOUR), base_views: 0, views: 9000 }),
    video("5", { posted_at: iso(NOW - 20 * DAY), first_seen_at: iso(NOW - 4 * DAY), base_views: 5000, views: 5000 }),
    video("6", { posted_at: iso(NOW - 20 * DAY), first_seen_at: iso(NOW - 4 * DAY), base_views: 7000, views: 7000 }),
  ];
  const snaps = [snap("1", NOW - HOUR, 4000), snap("1", NOW - DAY, 3000), snap("1", NOW - 4 * DAY, 0), snap("2", NOW - 2 * DAY, 0), snap("2", NOW - HOUR, 200), snap("3", NOW - HOUR, 600), snap("3", NOW - 2 * DAY, 0), snap("4", NOW - HOUR, 0), snap("4", NOW - 10 * 60_000, 9000)];
  for (const days of [1, 7, null]) {
    const s = summarize({ accounts: [account()], videos: vids, snapshots: snaps, account_snapshots: [], signups: [], range: rangeFor(days, PT, NOW) });
    assert.equal(s.accounts[0].usual_daily, 300, `days=${days}: videos 1-3 gain 1000 (3,000 in its first 3 days), 100 and 300 a day; the hour-old video and the two read long after posting (which never move) are left out`);
  }
  const few = summarize({ accounts: [account()], videos: vids.slice(0, 2), snapshots: snaps, account_snapshots: [], signups: [], range: rangeFor(7, PT, NOW) });
  assert.equal(few.accounts[0].usual_daily, null, "under 3 videos there is no usual");
  const v1 = few.videos.find((v) => v.id === "1")!;
  assert.equal(v1.gain.views, 4000, "readings given out of order still read right");
});

test("thinning: readings older than a week keep the last one per video per day; the week itself is untouched", async () => {
  const rows: any[] = [];
  const at = (d: number, h: number) => iso(NOW - d * DAY + h * HOUR);
  let id = 1;
  for (const day of [10, 9]) for (const h of [1, 2, 3]) rows.push({ id: id++, video_id: "v1", captured_at: at(day, h), views: h });
  for (const h of [1, 2]) rows.push({ id: id++, video_id: "v2", captured_at: at(9, h), views: h });
  for (const h of [1, 2, 3]) rows.push({ id: id++, video_id: "v1", captured_at: at(2, h), views: h });
  const tables = { content_snapshots: rows };
  const sb: any = fakeSb(tables);
  const deleted: number[] = [];
  const orig = sb.from.bind(sb);
  sb.from = (t: string) => { const q = orig(t); if (t === "content_snapshots") { q.lt = (k: string, v: any) => { q.__lt = v; return q; }; q.delete = () => ({ in: async (_k: string, ids: number[]) => { deleted.push(...ids); tables.content_snapshots = tables.content_snapshots.filter((r) => !ids.includes(r.id)); return { error: null }; } }); const then = q.then; q.then = (res: any, rej: any) => { if (q.__lt) { const out = tables.content_snapshots.filter((r) => r.captured_at < q.__lt); return Promise.resolve({ data: out, error: null }).then(res, rej); } return then(res, rej); }; } return q; };
  const n = await thinSnapshots(sb, NOW);
  assert.equal(n, 5, "two of three readings dropped on each old day of v1, one of two for v2");
  assert.deepEqual(tables.content_snapshots.map((r) => r.id).sort((a, b) => a - b), [3, 6, 8, 9, 10, 11], "the last reading of each old day stays; this week's three stay");
});

test("an account that counts its history: a video's earlier views sit on its posting day, the readings after; the all-time range reaches that day; the usual day ignores them", () => {
  const posted = NOW - 20 * DAY, seen = NOW - 2 * DAY;
  const v = video("h1", { posted_at: iso(posted), first_seen_at: iso(seen), base_views: 90000, views: 90500 });
  const snaps = [snap("h1", seen, 90000), snap("h1", NOW - HOUR, 90500)];
  const hist = account({ count_history: true }), plain = account();
  const all = summarize({ accounts: [hist], videos: [v], snapshots: snaps, account_snapshots: [], signups: [], range: rangeFor(null, PT, NOW, hist.tracking_since, iso(posted)) });
  assert.equal(all.kpis.views, 90500, "all time: the 90,000 from before tracking plus the 500 since");
  const postDay = all.daily.find((d) => d.day === new Date(posted + PT * 60_000).toISOString().slice(0, 10))!;
  assert.equal(postDay.views, 90000, "the earlier views are shown on the posting day");
  assert.equal(all.daily.reduce((a, d) => a + d.views, 0), 90500);
  assert.ok(Date.parse(all.range.since) <= posted, "the all-time range starts at that post");
  const week = summarize({ accounts: [hist], videos: [v], snapshots: snaps, account_snapshots: [], signups: [], range: rangeFor(7, PT, NOW) });
  assert.equal(week.kpis.views, 500, "the last 7 days hold only what the readings saw");
  assert.equal(week.videos[0].total_gain.views, 90500, "the video's own total is all time");
  assert.equal(week.accounts[0].count_history, true);
  const off = summarize({ accounts: [plain], videos: [v], snapshots: snaps, account_snapshots: [], signups: [], range: rangeFor(null, PT, NOW, plain.tracking_since) });
  assert.equal(off.kpis.views, 500, "the same account without the switch counts from the first reading only");
  assert.deepEqual(sanitizeAccountInput({ count_history: 1 }), { count_history: true });
});

test("a custom range: whole local days, a single day or a span, never past now, junk refused", () => {
  const r = rangeBetween("2026-11-12", "2026-11-18", PT, NOW)!;
  assert.equal(new Date(r.since).toISOString(), "2026-11-12T08:00:00.000Z"); assert.equal(new Date(r.until).toISOString(), "2026-11-19T08:00:00.000Z"); assert.equal(r.days, 7);
  const one = rangeBetween("2026-11-18", "2026-11-18", PT, NOW)!;
  assert.equal(one.days, 1); assert.equal(one.until - one.since, DAY);
  const today = rangeBetween("2026-11-19", "2026-11-19", PT, NOW)!;
  assert.equal(today.until, NOW, "today ends now, not at midnight");
  assert.equal(rangeBetween("2026-11-18", "2026-11-12", PT, NOW), null, "from after to");
  assert.equal(rangeBetween("2026-11-20", "2026-11-21", PT, NOW), null, "entirely in the future");
  assert.equal(rangeBetween("nope", "2026-11-18", PT, NOW), null);
  const s = summarize({ accounts: [account({ followers: 1200 }), account({ id: A2, handle: "other", followers: 300 })], videos: [], snapshots: [], account_snapshots: [{ account_id: A1, day: "2026-11-10", followers: 1000 }, { account_id: A1, day: "2026-11-19", followers: 1200 }], signups: [], range: r });
  assert.equal(s.kpis.followers, 1500); assert.equal(s.kpis.followers_delta, 200);
  assert.equal(s.daily.length, 7); assert.equal(s.daily[0].day, "2026-11-12");
});

test("routes: page reads that arrive together share one load (Dec 10 2026: three reads each loaded every sign-up while the server was held)", async () => {
  clearAdminCacheForTests();
  const tables: Record<string, any[]> = { content_accounts: [], content_videos: [], content_snapshots: [], content_account_snapshots: [], studio_customers: [], studio_stripe_events: [] };
  const sb = fakeSb(tables);
  const app = express(); app.use(express.json());
  app.use((req: any, _res, next) => { req.auth = { user_id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc", email: "support@clone8.io" }; next(); });
  let loads = 0; const lines: string[] = [];
  const empty = { accounts: [], videos: [], snapshots: [], account_snapshots: [], signups: [], pulls: [] };
  registerContentPerf(app, () => sb, { env: ENV, log: (l) => lines.push(l), now: () => NOW, load: async () => { loads++; await new Promise((r) => setTimeout(r, 150)); return empty as any; } });
  const srv = app.listen(0); const base = `http://127.0.0.1:${(srv.address() as any).port}`;
  try {
    const got = await Promise.all(["days=1", "days=30", "days=7"].map((q) => fetch(`${base}/api/studio/admin/content?tz=-480&${q}`)));
    assert.deepEqual(got.map((r) => r.status), [200, 200, 200]);
    assert.equal(loads, 1, "one load for three reads at once");
    assert.equal((await fetch(`${base}/api/studio/admin/content?tz=-480&days=1`)).status, 200);
    assert.equal(loads, 1, "and the next read within a minute uses it");
    assert.ok(lines.some((l) => /^\[content\] read \d+\.\d s \(load \d+\.\d s\)$/.test(l)), lines.join(" / "));
  } finally { srv.close(); }
});

test("TikTok video lists are asked as from the US (the reader drops most videos otherwise); profile import too", async () => {
  const urls: string[] = [];
  const f = (async (u: any) => { urls.push(String(u)); return new Response(JSON.stringify({ aweme_list: [{ aweme_id: "7718551542839708958", create_time: 1797115339, statistics: { play_count: 113 }, video: {} }], has_more: true, max_cursor: 99 })); }) as typeof fetch;
  const posts = await readVideos({ env: { SCRAPECREATORS_API_KEY: "k" }, fetch: f }, "tiktok", "@justine.tryz", 2);
  assert.equal(posts.length, 2);
  assert.equal(urls.length, 2);
  assert.ok(urls.every((u) => u.includes("/v3/tiktok/profile/videos?handle=justine.tryz&region=US")), urls.join(" "));
  assert.ok(urls[1].endsWith("&max_cursor=99"));
  const { tiktokVideosPath } = await import("../src/studio-performance.js");
  assert.equal(tiktokVideosPath("x", null, "&sort_by=popular"), "/v3/tiktok/profile/videos?handle=x&region=US&sort_by=popular");
});

test("an empty first page is asked once more for an account that has videos, never for one that has none", async () => {
  const reel = { media: { code: "DgbefhYvrjj", product_type: "clips", taken_at: 1797115339, play_count: 50 } };
  let calls = 0;
  const flaky = (async () => { calls++; return new Response(JSON.stringify(calls === 1 ? { items: [] } : { items: [reel] })); }) as typeof fetch;
  const env = { SCRAPECREATORS_API_KEY: "k" };
  const got = await readVideos({ env, fetch: flaky }, "instagram", "justinetryz", 2, { retryEmpty: true, retryMs: 0 });
  assert.equal(calls, 2);
  assert.deepEqual(got.map((p) => p.platform_post_id), ["DgbefhYvrjj"]);
  calls = 0;
  const empty = (async () => { calls++; return new Response(JSON.stringify({ items: [] })); }) as typeof fetch;
  assert.equal((await readVideos({ env, fetch: empty }, "instagram", "nanoc1ips", 2, { retryEmpty: false })).length, 0);
  assert.equal(calls, 1, "no videos yet: one call an hour, not two");
  calls = 0;
  assert.equal((await readVideos({ env, fetch: empty }, "instagram", "alexwilltry_", 2, { retryEmpty: true, retryMs: 0 })).length, 0);
  assert.equal(calls, 2, "still empty after the second ask: counted as empty, no third");
});

test("a bad low reading is never a gain: Instagram at a third for two hours, a TikTok read of 0 (Dec 13 and 15 2026)", () => {
  const v = video("9", { platform: "instagram", base_views: 4_000_000, views: 4_246_600, likes: 158_114 });
  const z = video("8", { base_views: 1600, views: 1693 });
  const snapshots = [
    snap("9", NOW - 30 * HOUR, 4_246_600, 158_115), snap("9", NOW - 20 * HOUR, 1_080_341, 158_114), snap("9", NOW - 10 * HOUR, 4_246_600, 158_114),
    snap("8", NOW - 2 * HOUR, 1675, 94), snap("8", NOW - 61 * 60_000, 0, 0), snap("8", NOW - 10 * 60_000, 1693, 96),
  ];
  const s = summarize({ accounts: [account()], videos: [v, z], snapshots, account_snapshots: [], signups: [], range: rangeFor(1, PT, NOW) });
  const o = s.videos.find((x) => x.id === "9")!, p = s.videos.find((x) => x.id === "8")!;
  assert.equal(o.velocity_24h, 0, "back to 4,246,600 after the bad read: nothing gained, not 3.2M");
  assert.equal(o.total_gain.views, 246_600);
  assert.equal(p.velocity_24h, 93, "1,600 to 1,693: the 0 in between counts for nothing");
  assert.equal(p.velocity_1h, 18, "the hour starts on the bad 0 reading: 1,675 to 1,693, not 0 to 1,693");
  assert.ok(!s.now.some((x) => x.id === "9"), "and it is not 'moving now'");
  assert.equal(s.kpis.views, p.gain.views + o.gain.views);
  assert.equal(o.gain.views, 0); assert.equal(p.gain.views, 93);
});

test("Instagram reels are asked untrimmed (Dec 15 2026: the trimmed answer has no date, caption or picture); a later read fills what the first one lacked", async () => {
  const { instagramReelsPath } = await import("../src/studio-performance.js");
  assert.equal(instagramReelsPath("alic1ips", null), "/v1/instagram/user/reels?handle=alic1ips&trim=false");
  assert.equal(instagramReelsPath("x", "QVFE+/="), "/v1/instagram/user/reels?handle=x&trim=false&max_id=QVFE%2B%2F%3D");
  const tables: Record<string, any[]> = {
    content_accounts: [{ ...account({ platform: "instagram", handle: "raycrado", last_deep_at: iso(NOW), last_profile_at: iso(NOW) }), id: A2 }],
    content_videos: [{ ...video("v1", { platform: "instagram", platform_post_id: "IGCODE1", posted_at: null, caption: null, duration_s: null, thumb_key: null, views: 10, base_views: 10 }), account_id: A2 }],
  };
  const sb = fakeSb(tables); const net = fakeNet({ IGCODE1: 10 });
  await pullContent(sb, { env: ENV, fetch: net.f, log: () => {}, now: () => NOW }, { force: true });
  assert.ok(net.calls.some((c) => c.includes("/v1/instagram/user/reels?handle=raycrado&trim=false")), net.calls.join(" "));
  const v = tables.content_videos[0];
  assert.equal(v.posted_at, iso(NOW - DAY)); assert.equal(v.duration_s, 12);
});

test("a video without a post date never puts its earlier views on the day it was first read, even for an all-time account", () => {
  const v = video("n", { platform: "instagram", posted_at: null, first_seen_at: iso(NOW - 6 * HOUR), base_views: 1327, views: 1335 });
  const s = summarize({ accounts: [account({ count_history: true } as any)], videos: [v], snapshots: [snap("n", NOW - 6 * HOUR, 1327), snap("n", NOW - HOUR, 1335)], account_snapshots: [], signups: [], range: rangeFor(1, PT, NOW) });
  const o = s.videos[0];
  assert.equal(o.velocity_24h, 8, "1,327 to 1,335, not 1,335");
  assert.equal(o.gain.views, 8);
});

test("a full read that stops early is asked again next hour; an empty page mid-way is asked once more (Dec 15 2026)", async () => {
  const many = Array.from({ length: 40 }, (_, i) => ({ ...video(`s${i}`, { platform: "instagram", platform_post_id: `OLD${String(i).padStart(3, "0")}` }), account_id: A2 }));
  const tables: Record<string, any[]> = { content_accounts: [{ ...account({ platform: "instagram", handle: "berghustles", last_deep_at: iso(NOW - 7 * HOUR), last_profile_at: iso(NOW), latest_posted_at: iso(NOW - HOUR) }), id: A2 }], content_videos: many };
  const sb = fakeSb(tables);
  let n = 0;
  const reel = (code: string) => ({ media: { code, taken_at: Math.floor((NOW - DAY) / 1000), product_type: "clips", play_count: 50, like_count: 1, comment_count: 0 } });
  const f: any = async (url: string) => {
    if (!url.includes("/user/reels")) return new Response(new Uint8Array([1]), { headers: { "content-type": "image/jpeg" } });
    n++;
    if (!url.includes("max_id")) return new Response(JSON.stringify({ items: [reel("NEWREEL1")], paging_info: { more_available: true, max_id: "P2" } }));
    return new Response(JSON.stringify({ items: [], paging_info: { more_available: false } })); // the second page always empty
  };
  const lines: string[] = [];
  await pullContent(sb, { env: ENV, fetch: f, log: (l) => lines.push(l), now: () => NOW, retryMs: 0 } as any, { force: true });
  assert.equal(n, 3, "page 1, page 2, page 2 again");
  const a = tables.content_accounts[0];
  assert.equal(a.last_deep_at, iso(NOW - 7 * HOUR), "1 of 40 videos: not counted as a full read");
  assert.match(a.last_status, /full read stopped at 1 of 40/);
  assert.ok(lines.some((l) => /full read stopped early: 1 of 40/.test(l)));
});

test("a catch-up after a missed day is spread over the gap, not put on the last 24 hours (@berghustles' 88K reel)", () => {
  const v = video("b", { platform: "instagram", posted_at: iso(NOW - 9 * DAY), first_seen_at: iso(NOW - 3 * DAY), base_views: 55_466, views: 88_156 });
  const s = summarize({ accounts: [account()], videos: [v], snapshots: [snap("b", NOW - 3 * DAY, 55_466), snap("b", NOW - HOUR, 88_156)], account_snapshots: [], signups: [], range: rangeFor(7, PT, NOW) });
  const o = s.videos[0];
  assert.equal(o.gain.views, 32_690, "all of it counts in the week");
  const per = 32_690 / (3 * DAY - HOUR);
  assert.equal(o.velocity_24h, 88_156 - Math.round(55_466 + per * (2 * DAY)), "about a third in the last day, not all 32,690");
});

test("trending windows: the last hour is views an hour at the latest reading; 7 days is the week's gain; each list has its own order", () => {
  const pulled = NOW - 20 * 60_000;
  const a = account({ last_pulled_at: iso(pulled), last_deep_at: iso(NOW - 3 * HOUR) });
  // h: pumping now (read hourly, +3,000 at the latest read); w: big all week, slow today; q: a 4-hour gap; s: stale (no change at the latest reads)
  const vids = [video("h", { first_seen_at: iso(NOW - 3 * HOUR), posted_at: iso(NOW - 3 * HOUR) }), video("w", { first_seen_at: iso(NOW - 6 * DAY), posted_at: iso(NOW - 6 * DAY) }), video("q"), video("s")];
  const snapshots = [
    snap("h", NOW - 3 * HOUR, 100), snap("h", NOW - 2 * HOUR - 20 * 60_000, 900), snap("h", NOW - HOUR - 20 * 60_000, 2000), snap("h", pulled, 5000),
    snap("w", NOW - 6 * DAY, 100), snap("w", NOW - 5 * DAY, 80_100), snap("w", NOW - 2 * DAY, 90_100), snap("w", pulled, 90_400),
    snap("q", NOW - 2 * DAY, 100), snap("q", pulled - 4 * HOUR, 1100), snap("q", pulled, 5100),
    snap("s", NOW - 2 * DAY, 100), snap("s", NOW - 5 * HOUR, 200), snap("s", NOW - 4 * HOUR, 9200),
  ];
  const s = summarize({ accounts: [a], videos: vids, snapshots, account_snapshots: [], signups: [], range: rangeFor(1, PT, NOW) });
  const by = (id: string) => s.videos.find((v) => v.id === id)!;
  assert.equal(by("h").pace_1h, 3000, "2,000 to 5,000 in the hour between the last two reads");
  assert.equal(by("h").pace_at, iso(pulled));
  assert.equal(by("q").pace_1h, 1000, "4,000 over a 4-hour gap is 1,000 an hour, not 4,000");
  assert.equal(by("s").pace_1h, 0, "its latest reading is older than the account's latest read and latest full read: not moving now");
  assert.equal(by("w").pace_1h, 0, "a gain after a gap of days is a catch-up, not a pace now (the 88K reel: 3 days read as 5.5K an hour)");
  assert.equal(by("w").velocity_7d, 90_300);
  assert.deepEqual(s.now_1h.map((v) => v.id), ["h", "q"]);
  assert.deepEqual(s.now_7d.map((v) => v.id), ["w", "s", "q", "h"].filter((id) => by(id).velocity_7d > 0).sort((x, y) => by(y).velocity_7d - by(x).velocity_7d));
  assert.equal(s.now_7d[0].id, "w", "the week's biggest gain leads the 7-day list");
  assert.equal(s.now[0].id, "s", "the 24-hour list is unchanged: s gained 9,000 in the day");
});

test("pace1h: a single reading has no pace; a reading between the full read and the latest read is stale; a past moment takes readings within 2 hours of it", () => {
  const a = { last_pulled_at: iso(NOW - 10 * 60_000), last_deep_at: iso(NOW - 2 * HOUR) };
  assert.deepEqual(pace1h([snap("x", NOW - 10 * 60_000, 500)], NOW, a), { views: 0, at: null });
  assert.equal(pace1h([snap("x", NOW - 3 * HOUR, 100), snap("x", NOW - 2 * HOUR, 700)], NOW, a).views, 600, "written at the latest full read: an older video, read every 6 hours");
  assert.equal(pace1h([snap("x", NOW - 2 * HOUR, 100), snap("x", NOW - HOUR, 700)], NOW, a).views, 0, "read at a later hourly pull, unchanged at the latest one: not moving now");
  assert.equal(pace1h([snap("x", NOW - 8 * HOUR, 100), snap("x", NOW - 2 * HOUR, 700)], NOW, a).views, 100, "a 6-hour gap: 600 over 6 hours");
  assert.equal(pace1h([snap("x", NOW - 74 * HOUR, 55_466), snap("x", NOW - 2 * HOUR, 88_391)], NOW, a).views, 0, "3 days between readings: no pace now");
  const past = NOW - DAY;
  assert.equal(pace1h([snap("x", past - 2 * HOUR, 100), snap("x", past - HOUR, 700), snap("x", NOW - 10 * 60_000, 900)], past, a).views, 600, "a range ending a day ago: its own last readings");
  assert.equal(pace1h([snap("x", past - 5 * HOUR, 100), snap("x", past - 4 * HOUR, 700)], past, a).views, 0);
});

test("movers: the 10 biggest 24-hour gains are read on their own every 15 minutes; an account read in that time counts; Instagram keeps its stored shares and saves", async () => {
  resetLastRead(); resetPicked();
  const vids = Array.from({ length: 12 }, (_, i) => ({ ...video(`m${i}`), id: `m${i}`, platform: i === 0 ? "instagram" : "tiktok", url: i === 0 ? "https://www.instagram.com/reel/IGM0/" : `https://www.tiktok.com/@bty.clips/video/70000000000000000${10 + i}`, views: 1000 + i * 100, shares: 7, saves: 3 }));
  const hidden = { ...video("hid"), id: "hid", hidden: true, views: 99_999 };
  const tables: Record<string, any[]> = {
    content_accounts: [{ ...account(), id: A1 }],
    content_videos: [...vids, hidden],
    // gains of the last day: m11 most (1,100), m0 least among the movers... hidden has the biggest but is left out
    content_snapshots: [...vids.flatMap((v, i) => [snap(v.id, NOW - 20 * HOUR, 0), snap(v.id, NOW - HOUR, v.views)]), snap("hid", NOW - 2 * HOUR, 0), snap("hid", NOW - HOUR, 99_999), snap("m0", NOW - 2 * DAY, 0)],
  };
  // m0 is the Instagram one; make it a mover by a big gain
  tables.content_snapshots.push(snap("m0", NOW - 30 * 60_000, 50_000)); vids[0].views = 50_000;
  const calls: string[] = [];
  const f: any = async (url: string) => {
    calls.push(url);
    if (url.includes("/v1/instagram/post")) return new Response(JSON.stringify({ success: true, xdt_shortcode_media: { video_play_count: 51_200, edge_media_preview_like: { count: 40 }, edge_media_to_comment: { count: 4 } } }));
    if (url.includes("/v2/tiktok/video")) { const id = decodeURIComponent(url).match(/video\/(\d+)/)![1]; return new Response(JSON.stringify({ aweme_detail: { statistics: { play_count: 5000 + Number(id.slice(-2)), digg_count: 9, comment_count: 2, share_count: 8, collect_count: 4 } } })); }
    return new Response("{}", { status: 404 });
  };
  const sb = fakeSb(tables), logs: string[] = [];
  const r1 = await pullMovers(sb, { env: ENV, fetch: f, log: (l) => logs.push(l), now: () => NOW });
  assert.equal(r1.read, 10, "the top 10 by gain");
  assert.ok(!calls.some((c) => c.includes("hid")), "a hidden video is never read");
  assert.equal(calls.filter((c) => c.includes("/v2/tiktok/video")).length, 9);
  const m0 = tables.content_videos.find((v) => v.id === "m0");
  assert.deepEqual([m0.views, m0.likes, m0.comments, m0.shares, m0.saves], [51_200, 40, 4, 7, 3], "Instagram's own page gives views, likes, comments; shares and saves stay as stored");
  assert.equal(r1.snapshots, 10);
  assert.match(logs[0], /movers: read 10 of 10/);
  // 10 minutes later: nothing is due; 15 minutes after the first: all again
  calls.length = 0;
  const r2 = await pullMovers(sb, { env: ENV, fetch: f, log: () => {}, now: () => NOW + 10 * 60_000 });
  assert.deepEqual([r2.read, r2.skipped, calls.length], [0, 10, 0]);
  const r3 = await pullMovers(sb, { env: ENV, fetch: f, log: () => {}, now: () => NOW + 15 * 60_000 });
  assert.equal(r3.read, 10); assert.equal(r3.snapshots, 0, "unchanged counts write nothing");
  // off with CONTENT_MOVERS=0
  calls.length = 0;
  const r4 = await pullMovers(sb, { env: { ...ENV, CONTENT_MOVERS: "0" }, fetch: f, log: () => {}, now: () => NOW + HOUR });
  assert.deepEqual([r4.read, calls.length], [0, 0]);
});

test("movers: an account read marks its videos as read, so they are not read again on their own", async () => {
  resetLastRead(); resetPicked();
  const tables: Record<string, any[]> = { content_accounts: [{ ...account({ last_deep_at: iso(NOW) }), id: A1 }] };
  const sb = fakeSb(tables);
  const net = fakeNet({ "7000000000000000001": 1000 });
  await pullContent(sb, { env: ENV, fetch: net.f, log: () => {}, now: () => NOW }, { force: true });
  const v = tables.content_videos[0];
  tables.content_snapshots.push(snap(v.id, NOW - 5 * HOUR, 10));
  net.calls.length = 0;
  const r = await pullMovers(sb, { env: ENV, fetch: net.f, log: () => {}, now: () => NOW + 5 * 60_000 });
  assert.deepEqual([r.read, r.skipped], [0, 1]);
});

test("parseSingle: TikTok and Instagram answers; a missing count is null, not 0", () => {
  assert.deepEqual(parseSingle("tiktok", { aweme_detail: { statistics: { play_count: 7075, digg_count: 72, comment_count: 2, share_count: 6, collect_count: 58 } } }), { views: 7075, likes: 72, comments: 2, shares: 6, saves: 58 });
  assert.deepEqual(parseSingle("instagram", { xdt_shortcode_media: { video_play_count: 89_900, edge_media_preview_like: { count: 3000 }, edge_media_to_parent_comment: { count: 12 } } }), { views: 89_900, likes: 3000, comments: 12 });
  assert.equal(parseSingle("instagram", { xdt_shortcode_media: {} }), null);
  assert.equal(parseSingle("tiktok", {}), null);
});

test("last hour with movers: the gain from the reading about an hour back, not just the last 15 minutes", () => {
  const a = { last_pulled_at: iso(NOW - 40 * 60_000), last_deep_at: iso(NOW - 3 * HOUR) };
  const s = [snap("x", NOW - 80 * 60_000, 1000), snap("x", NOW - 65 * 60_000, 1300), snap("x", NOW - 50 * 60_000, 1500), snap("x", NOW - 35 * 60_000, 1800), snap("x", NOW - 20 * 60_000, 2000), snap("x", NOW - 5 * 60_000, 2400)];
  assert.equal(pace1h(s, NOW, a).views, 1100, "1,300 an hour before (65 min ago) to 2,400 now");
  assert.equal(pace1h(s, NOW, a).at, iso(NOW - 5 * 60_000));
  assert.equal(pace1h([snap("x", NOW - 30 * 60_000, 100), snap("x", NOW - 10 * 60_000, 400)], NOW, a).views, 900, "read for 20 minutes: its pace so far");
});

test("dayGains: a catch-up after days counts its share of the day; a video first read today counts from its first reading; readings only before the day are out", () => {
  const since = NOW - DAY, r = (id: string, t: number, v: number) => ({ video_id: id, captured_at: iso(t), views: v });
  const g = dayGains([
    r("reel", NOW - 72 * HOUR, 55_466), r("reel", NOW - 4 * HOUR, 88_391), // 32,925 over 68 hours: the day holds 20 of them
    r("new", NOW - 5 * HOUR, 100), r("new", NOW - HOUR, 900),
    r("hourly", NOW - 25 * HOUR, 1000), r("hourly", NOW - 23 * HOUR, 1200), r("hourly", NOW - HOUR, 3000),
    r("old", NOW - 3 * DAY, 10), r("old", NOW - 2 * DAY, 20),
  ], since);
  assert.equal(g.get("reel"), Math.round(88_391 - (55_466 + 32_925 * (48 / 68))));
  assert.equal(g.get("new"), 800);
  assert.equal(g.get("hourly"), 2000, "from 1,000 at the start of the day (the gap of 2 hours is not spread) to 3,000");
  assert.equal(g.has("old"), false);
});

test("summarize: a suspicious spike's extra views come out of the views, the days and the account (an open high flag); marked real, they count", () => {
  const v = video("9", { views: 190_300, base_views: 100_000, first_seen_at: iso(NOW - 3 * DAY) });
  const snaps = [snap("9", NOW - 2 * DAY, 100_000), snap("9", NOW - 5 * HOUR, 100_150), snap("9", NOW - 4 * HOUR, 145_000), snap("9", NOW - 3 * HOUR, 190_150), snap("9", NOW - 2 * HOUR, 190_300)];
  const flag = { id: "f1", video_id: "9", account_id: A1, level: "high", status: "open", start_at: iso(NOW - 5 * HOUR), end_at: iso(NOW - 3 * HOUR), views: 90_000, likes: 100, comments: 2, excess_views: 89_700, seen_at: null } as any;
  const input = { accounts: [account()], videos: [v], snapshots: snaps, account_snapshots: [], signups: [], range: rangeFor(7, PT, NOW) };
  const out = summarize({ ...input, spike_flags: [flag] });
  assert.equal(out.kpis.views, 600);
  assert.equal(out.kpis.views_excluded, 89_700);
  assert.equal(out.accounts[0].views_excluded, 89_700);
  assert.equal(out.accounts[0].spike_level, "high");
  assert.equal(out.videos[0].spikes?.[0].excluded, true);
  assert.equal(out.daily.reduce((s, d) => s + d.views, 0), 600);
  assert.deepEqual(out.spikes, { unseen: 1, open: 1, high_open: 1 });
  assert.ok(out.notes.some((n) => /89,700 views were left out/.test(n)));
  const real = summarize({ ...input, spike_flags: [{ ...flag, status: "real", seen_at: iso(NOW) }] });
  assert.equal(real.kpis.views, 90_300);
  assert.equal(real.kpis.views_excluded, 0);
  assert.equal(real.accounts[0].spike_flags, 0);
  assert.equal(summarize(input).spikes, null, "no flags read: no bell numbers");
});

test("banned or under review: three not-found reads in a row mark it, then it is read every 3 hours and the owner hears when it is back", async () => {
  const { resetAlertsForTests } = await import("../src/vendor-alerts.js");
  const { MISSING_AFTER, MISSING_INTERVAL_MS } = await import("../src/studio-content-perf.js");
  resetAlertsForTests();
  const tables: Record<string, any[]> = { content_accounts: [{ ...account({ last_pulled_at: iso(NOW - 5 * HOUR), last_deep_at: iso(NOW - HOUR), last_profile_at: iso(NOW - HOUR) } as any) }] };
  const sb = fakeSb(tables), a = tables.content_accounts[0], gone = fakeNet({}, { notFound: ["bty.clips"] });
  let t = NOW;
  const logs: string[] = [];
  for (let i = 1; i <= MISSING_AFTER; i++) {
    const r = await pullContent(sb, { env: ENV, fetch: gone.f, log: (l) => logs.push(l), now: () => t }, { force: true });
    assert.equal(r.errors.length, 1);
    assert.equal(a.missing_reads, i);
    assert.equal(a.missing_since, iso(NOW), "since the first not-found read");
    assert.deepEqual(r.missing ?? [], i === MISSING_AFTER ? ["bty.clips"] : [], "announced once, on the read that marks it");
    if (i < MISSING_AFTER) { assert.equal(a.last_pulled_at, iso(t - HOUR + 15 * 60_000), "before it is marked: tried again in 15 minutes"); t += 15 * 60_000; }
  }
  assert.equal(a.last_pulled_at, iso(t), "marked: the next read is 3 hours from now");
  assert.equal(isDue(a, t + MISSING_INTERVAL_MS - 60_000), false);
  assert.equal(isDue(a, t + MISSING_INTERVAL_MS), true);
  // still gone 3 hours later: counted, not announced again
  t += MISSING_INTERVAL_MS;
  const r4 = await pullContent(sb, { env: ENV, fetch: gone.f, log: () => {}, now: () => t });
  assert.deepEqual([a.missing_reads, r4.missing ?? []], [MISSING_AFTER + 1, []]);
  // the summary shows it as banned or under review
  const s = summarize({ accounts: [a], videos: [], snapshots: [], account_snapshots: [], signups: [], range: rangeFor(7, PT, NOW) });
  assert.equal(s.accounts[0].missing, true); assert.equal(s.accounts[0].missing_since, iso(NOW));
  // back: read fine, cleared, back_at set, one email to the owner
  t += MISSING_INTERVAL_MS;
  const r5 = await pullContent(sb, { env: ENV, fetch: fakeNet({ "7000000000000000001": 900 }).f, log: (l) => logs.push(l), now: () => t });
  assert.deepEqual([r5.accounts, r5.back], [1, ["bty.clips"]]);
  assert.deepEqual([a.missing_reads, a.missing_since, a.back_at], [0, null, iso(t)]); assert.match(a.last_status, /^ok: 1 videos read/);
  await new Promise((r) => setTimeout(r, 0));
  assert.ok(logs.some((l) => /\[alert\] @bty\.clips is back on TikTok/.test(l)), logs.join("\n"));
  assert.equal(isDue(a, t + 30 * 60_000), false, "back to the usual cadence");
});

test("banned or under review: one not-found read between good ones is forgotten; other errors never count", async () => {
  const tables: Record<string, any[]> = { content_accounts: [{ ...account({ last_pulled_at: iso(NOW - 5 * HOUR), last_deep_at: iso(NOW - HOUR), last_profile_at: iso(NOW - HOUR) } as any) }] };
  const sb = fakeSb(tables), a = tables.content_accounts[0];
  await pullContent(sb, { env: ENV, fetch: fakeNet({}, { notFound: ["bty.clips"] }).f, log: () => {}, now: () => NOW });
  assert.equal(a.missing_reads, 1);
  const err: any = async () => new Response("{}", { status: 500 });
  await pullContent(sb, { env: ENV, fetch: err, log: () => {}, now: () => NOW + HOUR }, { force: true });
  assert.equal(a.missing_reads, 1, "a server error is not a not-found");
  const r = await pullContent(sb, { env: ENV, fetch: fakeNet({ "7000000000000000001": 900 }).f, log: () => {}, now: () => NOW + 2 * HOUR }, { force: true });
  assert.deepEqual([a.missing_reads, a.missing_since, a.back_at ?? null, r.back ?? null], [0, null, null, null], "never marked, so not 'back'");
});

test("banned or under review: its videos are never read one by one as movers", async () => {
  resetLastRead(); resetPicked();
  const v = { ...video("g1"), id: "g1", views: 5000 };
  const tables: Record<string, any[]> = { content_accounts: [{ ...account(), id: A1, missing_reads: 3, missing_since: iso(NOW - DAY) }], content_videos: [v], content_snapshots: [snap("g1", NOW - 20 * HOUR, 0), snap("g1", NOW - HOUR, 5000)] };
  const calls: string[] = [];
  const r = await pullMovers(fakeSb(tables), { env: ENV, fetch: (async (u: string) => { calls.push(u); return new Response("{}"); }) as any, log: () => {}, now: () => NOW });
  assert.deepEqual([r.read, calls.length], [0, 0]);
  resetPicked();
});
