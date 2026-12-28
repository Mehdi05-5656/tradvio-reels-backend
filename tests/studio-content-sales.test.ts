import test from "node:test";
import assert from "node:assert/strict";
import { wantOf, classifyCharge, refineSubscriptionKinds, loadCharges, loadSales, themeOfVideo, themesOfBuyer, accountThemes, summarizeSales, sanitizeCreatorPay, type BuyerInfo, type SaleRow } from "../src/studio-content-sales.js";
import type { Match } from "../src/studio-content-attribution.js";
import { stepsOfPerson, summarize, HOUR, DAY, type AccountRow, type VideoRow, type SnapshotRow, type SignupRow } from "../src/studio-content-perf.js";

const T0 = Date.UTC(2026, 11, 10, 8); // Dec 10 2026 00:00 PT
const iso = (t: number) => new Date(t).toISOString();
const range = { since: T0, until: T0 + DAY, tz_offset_min: -480 };
const sale = (over: Partial<SaleRow>): SaleRow => ({ id: Math.random().toString(36).slice(2), at: iso(T0 + 10 * HOUR), usd: 29, refunded_usd: 0, kind: "new", customer: null, user_id: null, country: "US", ...over });
const buyer = (over: Partial<BuyerInfo>): BuyerInfo => ({ user_id: "u", signed_up_at: iso(T0 + 9 * HOUR), heard: "instagram", heard_account: null, heard_video: null, utm_source: null, goals: [], wants: [], role: null, country: "US", plan: "starter", tools: [], internal: false, ...over });

test("a charge is named from Stripe's description and our metadata", () => {
  assert.equal(classifyCharge({ description: "Subscription creation" }), "new");
  assert.equal(classifyCharge({ description: "Subscription update" }), "upgrade");
  assert.equal(classifyCharge({ description: "Subscription cycle" }), "renewal");
  assert.equal(classifyCharge({ description: null, metadata: { topup: "true", user_id: "x" } }), "topup");
  assert.equal(classifyCharge({ description: "Clone8 auto top-up: 250 credits", metadata: { topup: "true" } }), "auto_topup");
  assert.equal(classifyCharge({ description: "something else" }), "other");
});

test("Stripe's charges are read page by page; failed and test charges are left out; the user comes from metadata or the customer", async () => {
  const pages = [
    { has_more: true, data: [
      { id: "ch_1", status: "succeeded", paid: true, livemode: true, amount: 2900, amount_refunded: 0, created: T0 / 1000 + 3600, customer: "cus_A", description: "Subscription creation", billing_details: { address: { country: "US" } } },
      { id: "ch_2", status: "failed", paid: false, livemode: true, amount: 2900, created: T0 / 1000 + 3700, customer: "cus_B", description: "Subscription creation" },
    ] },
    { has_more: false, data: [
      { id: "ch_3", status: "succeeded", paid: true, livemode: true, amount: 500, amount_refunded: 500, created: T0 / 1000 + 3800, customer: "cus_C", metadata: { topup: "true", user_id: "11111111-2222-3333-4444-555555555555" } },
      { id: "ch_4", status: "succeeded", paid: true, livemode: false, amount: 100, created: T0 / 1000 + 3900, customer: "cus_D" },
    ] },
  ];
  const urls: string[] = [];
  const f = (async (u: string) => { urls.push(u); return { ok: true, json: async () => pages[urls.length - 1] }; }) as any;
  const rows = await loadSales({ env: { STRIPE_SECRET_KEY: "sk_test_x" }, fetch: f, now: () => Date.UTC(2026, 9, 31) }, (c) => (c === "cus_A" ? "user-a" : null));
  assert.equal(urls.length, 2);
  assert.match(urls[1], /starting_after=ch_2/);
  assert.deepEqual(rows.map((r) => [r.id, r.kind, r.usd, r.refunded_usd, r.user_id]), [["ch_1", "new", 29, 0, "user-a"], ["ch_3", "topup", 5, 5, "11111111-2222-3333-4444-555555555555"]]);
  await assert.rejects(loadSales({ env: {}, fetch: f }, () => null), /stripe_unconfigured/);
});

test("themes: a video's tag, then its caption; a buyer's goals and wants", () => {
  assert.equal(themeOfVideo("clips", "story time"), "clips");
  assert.equal(themeOfVideo(null, "Comment “CLIP” FOR THE LINK #sidehustle"), "clips");
  assert.equal(themeOfVideo(null, "This faceless story channel"), "stories");
  assert.equal(themeOfVideo(null, "Deleting in 12 hours"), null);
  assert.equal(themeOfVideo(null, "clip this story"), null); // both: no call
  assert.deepEqual([...themesOfBuyer({ goals: ["clips", "earn"], wants: ["long_videos"], role: null })], ["clips"]);
  assert.deepEqual([...themesOfBuyer({ goals: ["stories"], wants: [], role: "clipper" })].sort(), ["clips", "stories"]);
  const t = accountThemes([{ account_id: "a", feature: null, caption: "#clipping" }, { account_id: "a", feature: null, caption: "comment clip" }, { account_id: "a", feature: null, caption: "sidehustle" }, { account_id: "a", feature: null, caption: "Deleting" }, { account_id: "b", feature: null, caption: "#clipping" }]);
  assert.equal(t.get("a"), "clips");
  assert.equal(t.get("b"), null); // one themed video is not enough
});

test("revenue, refunds, new customers, RPM and the kinds of sale over the range", () => {
  const sales: SaleRow[] = [
    sale({ id: "a", user_id: "u1", usd: 29 }),
    sale({ id: "b", user_id: "u2", usd: 288, at: iso(T0 + 2 * HOUR) }),
    sale({ id: "c", user_id: "u3", usd: 25, kind: "topup", refunded_usd: 25 }),
    sale({ id: "d", user_id: "u4", usd: 29, kind: "renewal", at: iso(T0 + 3 * HOUR) }),
    sale({ id: "d0", user_id: "u4", usd: 29, kind: "new", at: iso(T0 - 30 * DAY) }), // u4's first payment was last month
    sale({ id: "e", user_id: "owner", usd: 500 }), // internal: left out
    sale({ id: "f", user_id: "u5", usd: 29, at: iso(T0 - 2 * HOUR) }), // the day before
  ];
  const buyers = new Map<string, BuyerInfo>([["owner", buyer({ user_id: "owner", internal: true })]]);
  const s = summarizeSales({ sales, creatorPay: { rows: [], ready: true }, buyers, signups: [], range, views: 100_000, views_prev: 50_000, videos: [], match: new Map() });
  assert.equal(s.gross_usd, 29 + 288 + 25 + 29);
  assert.equal(s.refunds_usd, 25);
  assert.equal(s.count, 4);
  assert.equal(s.new_customers, 3); // u1, u2, u3 (u4 renewed)
  assert.equal(s.new_usd, 29 + 288 + 0);
  assert.ok(Math.abs(s.rpm_usd! - ((29 + 288) / 100_000) * 1000) < 1e-9); // u4's renewal is not money the range's views brought
  assert.ok(Math.abs(s.rpm_prev! - (29 / 50_000) * 1000) < 1e-9);
  assert.equal(s.new_customers_prev, 1);
  assert.deepEqual(s.kinds.map((k) => [k.kind, k.count, k.usd]), [["new", 2, 317], ["renewal", 1, 29], ["topup", 1, 0]]);
  assert.equal(s.daily.length, 1);
  assert.equal(s.daily[0].usd, 346);
  assert.ok(s.net_usd < 346 && s.net_usd > 320);
});

test("creator pay is shared over the days of the month the range covers; missing months leave it blank", () => {
  const pay = { rows: [{ month: "2026-12", usd: 3100, note: null }], ready: true };
  const s = summarizeSales({ sales: [sale({ user_id: "u1", usd: 290 })], creatorPay: pay, buyers: new Map(), signups: [], range, views: 200_000, views_prev: null, videos: [], match: new Map() });
  assert.equal(s.creator_pay.usd, 100); // one day of 31
  assert.equal(s.creator_pay.this_month, "2026-12");
  assert.equal(s.creator_pay.this_month_usd, 3100);
  assert.ok(Math.abs(s.creator_pay.return_x! - 2.9) < 1e-9);
  assert.equal(s.creator_pay.cost_cpm_usd, 0.5);
  assert.ok(s.creator_pay.profit_usd! > 170 && s.creator_pay.profit_usd! < 190);
  // a range reaching into November without a November figure: no total
  const wide = summarizeSales({ sales: [], creatorPay: pay, buyers: new Map(), signups: [], range: { since: T0 - 15 * DAY, until: T0 + DAY, tz_offset_min: -480 }, views: 1, views_prev: null, videos: [], match: new Map() });
  assert.deepEqual(wide.creator_pay.missing, ["2026-11"]);
  assert.equal(wide.creator_pay.usd, null);
});

test("a new buyer carries their sign-up's match: each video its share of the sale and of every later payment", () => {
  const videos = [{ id: "a", account_id: "a1" }, { id: "b", account_id: "a2" }];
  const match = new Map<string, Match>([["u1", { basis: "matched", videos: [{ id: "a", share: 0.5 }, { id: "b", share: 0.5 }], fit: 0.8 }], ["u2", { basis: "elsewhere", videos: [], fit: 1 }], ["u3", { basis: "matched", videos: [{ id: "b", share: 1 }], fit: 0.1 }]]);
  const buyers = new Map([["u1", buyer({ user_id: "u1", heard: "instagram", tools: [["clips", 4]] })], ["u2", buyer({ user_id: "u2", heard: "youtube" })]]);
  const signups = ["u1", "u2", "u3"].map((user_id) => ({ user_id, created_at: iso(T0 + HOUR), heard: "instagram", goals: [], wants: [], internal: false }));
  const s = summarizeSales({ sales: [sale({ id: "c1", user_id: "u1", usd: 40 }), sale({ id: "c2", user_id: "u2", usd: 40 })], creatorPay: { rows: [], ready: true }, buyers, signups, range, views: 1000, views_prev: null, videos, match, full: true });
  const by = new Map(s.buyers.map((b) => [b.heard, b]));
  assert.equal(by.get("instagram")!.confidence, "likely"); assert.equal(by.get("instagram")!.tracked, 1); assert.equal(by.get("instagram")!.fit, 0.8);
  assert.equal(by.get("youtube")!.confidence, "none"); assert.equal(by.get("youtube")!.tracked, 0);
  const v = new Map(s.videos.map((x) => [x.id, x]));
  assert.deepEqual([v.get("a")!.likely_sales, v.get("a")!.likely_usd, v.get("a")!.likely_signups], [0.5, 20, 0.5]);
  // b also has part of u3, who signed up and did not buy
  assert.deepEqual([v.get("b")!.likely_sales, v.get("b")!.likely_usd, v.get("b")!.likely_signups], [0.5, 20, 1.5]);
  assert.deepEqual(v.get("a")!.tools, [["clips", 1]]);
  // every payment, not only the first plan of each buyer (Dec 24 2026: SEKAI's top-ups were missing from what it sold)
  const more = summarizeSales({ sales: [sale({ id: "c1", user_id: "u1", usd: 40, at: iso(T0 + 2 * HOUR) }), sale({ id: "c2", user_id: "u1", usd: 96, kind: "topup", at: iso(T0 + 5 * HOUR) })], creatorPay: { rows: [], ready: true }, buyers, signups, range, views: 1000, views_prev: null, videos, match, full: true });
  assert.equal(more.buyers.length, 1); assert.deepEqual(more.payments!.map((p) => [p.usd, p.first]).sort(), [[40, true], [96, false]]);
  // the top-up goes to the videos that brought the person; a renewal too, but it is told apart (left out of money per 1,000 views)
  assert.deepEqual(more.videos.map((x) => [x.likely_usd, x.likely_sales]), [[68, 0.5], [68, 0.5]]); assert.equal(more.attributed_usd, 136);
  const renew = summarizeSales({ sales: [sale({ id: "c1", user_id: "u1", usd: 40, at: iso(T0 - 20 * DAY) }), sale({ id: "c2", user_id: "u1", usd: 40, kind: "renewal", at: iso(T0 + 5 * HOUR) })], creatorPay: { rows: [], ready: true }, buyers, signups, range, views: 1000, views_prev: null, videos, match, full: true });
  assert.deepEqual(renew.videos.filter((x) => x.likely_usd).map((x) => [x.likely_usd, x.renewal_usd, x.likely_sales]), [[20, 20, 0], [20, 20, 0]]);
  assert.equal(s.attributed_share, 0.5, "a partner's buyer is the partner's"); assert.equal(s.attributed_usd, 40);
  assert.equal(s.signups!.length, 3); assert.equal(s.accounts.find((a) => a.id === "a1")!.likely_sales, 0.5);
});

test("conversion by where people heard of us and by what they wanted, from the range's sign-ups", () => {
  const signups = Array.from({ length: 12 }, (_, i) => ({ user_id: `s${i}`, created_at: iso(T0 + HOUR), heard: i < 10 ? "instagram" : "tiktok", goals: i < 6 ? ["clips"] : ["stories"], wants: [], internal: false }));
  const sales = [sale({ user_id: "s0", usd: 29 }), sale({ user_id: "s1", usd: 29 }), sale({ user_id: "s11", usd: 29 })];
  const s = summarizeSales({ sales, creatorPay: { rows: [], ready: true }, buyers: new Map(), signups, range, views: 1, views_prev: null, videos: [], match: new Map() });
  const ig = s.by_heard.find((h) => h.heard === "instagram")!;
  assert.deepEqual([ig.signups, ig.buyers, ig.usd, ig.conversion], [10, 2, 58, 0.2]);
  assert.equal(s.by_heard.find((h) => h.heard === "tiktok")!.conversion, null); // under 10 sign-ups
  const clips = s.by_intent.find((x) => x.intent === "clips")!;
  assert.deepEqual([clips.signups, clips.buyers], [6, 2]);
});

test("creator pay input: a month and an amount", () => {
  assert.deepEqual(sanitizeCreatorPay({ month: "2026-12", usd: "1234.567", note: "Dec creators" }), { month: "2026-12", usd: 1234.57, note: "Dec creators" });
  assert.deepEqual(sanitizeCreatorPay({ month: "2026-13", usd: 5 }), { error: "invalid_month" });
  assert.deepEqual(sanitizeCreatorPay({ month: "2026-12", usd: -1 }), { error: "invalid_amount" });
  assert.deepEqual(sanitizeCreatorPay({ month: "2026-12", usd: "" }), { error: "invalid_amount" });
});

test("summarize carries the sales: each video and account gets its likely sales, each day its money", () => {
  const acc: AccountRow = { id: "a1", platform: "instagram", handle: "one", url: null, display_name: null, owner_kind: "creator", cost_usd_per_video: null, cost_usd_per_month: null, default_feature: null, enabled: true, tracking_since: iso(T0 - 5 * DAY), followers: 10, avatar_key: null, latest_posted_at: null, last_pulled_at: iso(T0), last_profile_at: null, last_status: "ok", last_error: null };
  const v: VideoRow = { id: "v1", account_id: "a1", platform: "instagram", platform_post_id: "p1", url: "https://x", caption: "#clipping", posted_at: iso(T0 - 2 * DAY), duration_s: 20, thumb_key: null, first_seen_at: iso(T0 - 2 * DAY), pre_tracking: false, base_views: 0, base_likes: 0, base_comments: 0, base_shares: 0, base_saves: 0, views: 5000, likes: 0, comments: 0, shares: 0, saves: 0, latest_at: iso(T0 + 12 * HOUR), tags: {}, tag_source: null, cost_usd: null, variant_of: null, hidden: false };
  const snaps: SnapshotRow[] = [{ video_id: "v1", captured_at: iso(T0 - 2 * DAY), views: 0, likes: 0, comments: 0, shares: 0, saves: 0 }, { video_id: "v1", captured_at: iso(T0 + 8 * HOUR), views: 3000, likes: 0, comments: 0, shares: 0, saves: 0 }, { video_id: "v1", captured_at: iso(T0 + 12 * HOUR), views: 5000, likes: 0, comments: 0, shares: 0, saves: 0 }];
  const su: SignupRow = { user_id: "u1", created_at: iso(T0 + 9 * HOUR), heard: "instagram", heard_account: "instagram:one", heard_video: null, utm_source: null, country: "US", paid: true, paid_at: iso(T0 + 10 * HOUR), net_usd: 27, internal: false, goals: ["clips"], wants: [], role: "clipper", plan: "starter", stripe_customer_id: "cus_1" };
  const out = summarize({ accounts: [acc], videos: [v], snapshots: snaps, account_snapshots: [], signups: [su], range: { days: 1, since: T0, until: T0 + DAY, tz_offset_min: -480 }, sales: { rows: [sale({ user_id: "u1", usd: 29 })], creatorPay: { rows: [], ready: false }, tools: new Map([["u1", [["clips", 3]]]]) } });
  assert.ok(out.sales);
  assert.equal(out.sales!.gross_usd, 29);
  assert.equal(out.videos[0].likely_sales, 1); // they named the account, and it has one video
  assert.equal(out.videos[0].likely_signups, 1); assert.equal(out.accounts[0].likely_signups, 1);
  assert.equal(out.videos[0].likely_usd, 29);
  assert.equal(out.accounts[0].likely_usd, 29);
  assert.equal(out.daily[0].revenue_usd, 29);
  // 0 at T0-2d, 3,000 at T0+8h: a 56-hour gap, so its gain is spread over the gap and 48/56 of it falls before the day
  assert.equal(out.kpis.views, 5000 - Math.round(3000 * 48 / 56));
  assert.equal(out.sales!.rpm_usd, (29 / out.kpis.views) * 1000);
  assert.deepEqual(out.sales!.buyers[0].tools, [["clips", 3]]);
  assert.equal(out.sales!.creator_pay.ready, false);
  // without sales the summary says so
  assert.equal(summarize({ accounts: [acc], videos: [v], snapshots: snaps, account_snapshots: [], signups: [su], range: { days: 1, since: T0, until: T0 + DAY, tz_offset_min: -480 } }).sales, null);
});

test("routes: creator pay is saved per month (and removed), and the page's answer carries the sales", async () => {
  const express = (await import("express")).default;
  const { registerContentPerf } = await import("../src/studio-content-perf-routes.js");
  const { clearAdminCacheForTests } = await import("../src/studio-admin-auth.js");
  clearAdminCacheForTests();
  const ME = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const pay: any[] = [];
  const sb: any = {
    auth: { admin: { getUserById: async () => ({ data: { user: { email: "support@clone8.io", email_confirmed_at: "2026-01-01" } } }) } },
    from: (t: string) => {
      assert.equal(t, "content_creator_pay");
      return {
        upsert: async (row: any) => { const i = pay.findIndex((r) => r.month === row.month); if (i >= 0) pay[i] = row; else pay.push(row); return { error: null }; },
        delete: () => ({ eq: async (_k: string, m: string) => { const i = pay.findIndex((r) => r.month === m); if (i >= 0) pay.splice(i, 1); return { error: null }; } }),
      };
    },
  };
  const app = express(); app.use(express.json());
  app.use((req: any, _res: any, next: any) => { req.auth = { user_id: ME, email: "support@clone8.io" }; next(); });
  let salesReads = 0;
  const empty = { accounts: [], videos: [], snapshots: [], account_snapshots: [], signups: [], pulls: [] };
  registerContentPerf(app, () => sb, { env: { STUDIO_CONTENT_PERF_ENABLED: "true" }, log: () => {}, now: () => T0 + 12 * HOUR, load: async () => empty as any,
    sales: async () => { salesReads++; return { rows: [sale({ user_id: "u1", usd: 29 })], creatorPay: { rows: pay.map((r) => ({ ...r })), ready: true }, tools: new Map() }; } });
  const srv = app.listen(0); const base = `http://127.0.0.1:${(srv.address() as any).port}`;
  const post = (body: any) => fetch(`${base}/api/studio/admin/content/creator-pay`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  try {
    assert.equal((await post({ month: "2026-12", usd: 3100 })).status, 200);
    assert.equal((await post({ month: "2026-12", usd: 3100.5, note: "x" })).status, 200);
    assert.deepEqual(pay.map((r) => [r.month, r.usd, r.note]), [["2026-12", 3100.5, "x"]], "saving again replaces the month");
    assert.equal((await post({ month: "december", usd: 1 })).status, 400);
    const page = await (await fetch(`${base}/api/studio/admin/content?days=1&tz=-480`)).json();
    assert.equal(page.sales.gross_usd, 29);
    assert.equal(page.sales.creator_pay.this_month_usd, 3100.5);
    await fetch(`${base}/api/studio/admin/content?days=7&tz=-480`);
    assert.equal(salesReads, 1, "Stripe is read at most every 5 minutes");
    assert.equal((await post({ month: "2026-12", usd: null })).status, 200);
    assert.equal(pay.length, 0, "a month can be cleared");
    await fetch(`${base}/api/studio/admin/content?days=1&tz=-480`);
    assert.equal(salesReads, 2, "a change to the pay reads again");
  } finally { srv.close(); }
});

test("readAll reads every page past the database's 1,000-row answer (Dec 11 2026: 1,000 of 1,801 sign-ups)", async () => {
  const { readAll } = await import("../src/studio-content-perf.js");
  const rows = Array.from({ length: 2500 }, (_, i) => ({ i }));
  const asked: Array<[number, number]> = [];
  const got = await readAll<{ i: number }>(async (a, b) => { asked.push([a, b]); return { data: rows.slice(a, Math.min(b + 1, a + 1000)), error: null }; });
  assert.equal(got.length, 2500);
  assert.deepEqual(asked, [[0, 999], [1000, 1999], [2000, 2999]]);
  const exact = await readAll(async (a) => ({ data: a === 0 ? rows.slice(0, 1000) : [], error: null }));
  assert.equal(exact.length, 1000, "a full page is followed by one more read, which comes back empty");
  await assert.rejects(readAll(async () => ({ data: null, error: new Error("boom") })), /boom/);
});

test("top countries: the range's sign-ups by country, their share, who paid, and the money from each", async () => {
  const { topCountries } = await import("../src/studio-content-perf.js");
  const su = (id: string, country: string | null, paid = false, at = T0 + HOUR, internal = false): SignupRow => ({ user_id: id, created_at: iso(at), heard: null, heard_account: null, heard_video: null, utm_source: null, country, paid, paid_at: null, net_usd: 0, internal });
  const inRange = [
    ...Array.from({ length: 12 }, (_, i) => su(`us${i}`, "US", i < 3)), ...Array.from({ length: 4 }, (_, i) => su(`au${i}`, "au", i === 0)),
    su("in0", "IN"), su("in1", "IN"), su("ca0", "CA"), su("ph0", "PH"), su("pk0", "PK"), su("x0", null), su("x1", ""),
  ];
  const prev = [su("p1", "US", false, T0 - HOUR), su("p2", "US", false, T0 - HOUR)];
  const sales: SaleRow[] = [sale({ user_id: "us0", usd: 29 }), sale({ user_id: "us1", usd: 288, refunded_usd: 288 }), sale({ user_id: "au0", usd: 29 }), sale({ user_id: "nobody", usd: 10, country: "GB" }), sale({ user_id: "us2", usd: 29, at: iso(T0 - DAY) })];
  const c = topCountries(inRange, prev, [...inRange, ...prev], sales, range);
  assert.equal(c.total, 23); assert.equal(c.unknown, 2); assert.equal(c.known, 21);
  assert.deepEqual(c.rows.map((r) => r.country), ["US", "AU", "IN", "CA", "GB"].slice(0, 3).concat(c.rows.slice(3).map((r) => r.country)));
  const us = c.rows[0];
  assert.deepEqual([us.signups, us.signups_prev, us.buyers, us.revenue_usd], [12, 2, 3, 29], "the refunded $288 and yesterday's sale are not counted");
  assert.ok(Math.abs(us.share - 12 / 23) < 1e-9);
  assert.equal(us.conversion, 0.25);
  assert.equal(c.rows[1].country, "AU"); assert.equal(c.rows[1].revenue_usd, 29); assert.equal(c.rows[1].conversion, null, "under 10 sign-ups");
  assert.equal(c.rows.length, 5);
  assert.equal(c.other.signups + c.rows.reduce((a, r) => a + r.signups, 0), 21);
  assert.equal(topCountries(inRange, [], inRange, null, range).rows[0].revenue_usd, null, "no sales read: no money shown");
});

test("a renewal is told by the customer's payments, not Stripe's words (Stripe calls a monthly renewal \"Subscription update\")", () => {
  const D = (d: number, h = 0) => iso(Date.UTC(2026, 10, 19) + d * DAY + h * HOUR);
  const rows = refineSubscriptionKinds([
    // the real case, Dec 19 2026: first payment Nov 19 ("creation"), $29 again Dec 19 described as "Subscription update"
    sale({ id: "r2", customer: "cus_A", usd: 29, kind: "upgrade", at: D(30) }),
    sale({ id: "r1", customer: "cus_A", usd: 29, kind: "new", at: D(0) }),
    // a real upgrade: Starter, then Creator three days later (prorated)
    sale({ id: "u1", customer: "cus_B", usd: 29, kind: "new", at: D(1) }),
    sale({ id: "u2", customer: "cus_B", usd: 41.07, kind: "upgrade", at: D(4) }),
    // a yearly renewal described as "Subscription cycle"
    sale({ id: "y1", customer: "cus_C", usd: 288, kind: "renewal", at: D(-2) }),
    sale({ id: "y2", customer: "cus_C", usd: 288, kind: "renewal", at: D(363) }),
    // a subscription payment with no earlier one we know of is a new plan
    sale({ id: "n1", customer: "cus_D", usd: 79, kind: "upgrade", at: D(5) }),
    // top-ups keep their kind and do not move the clock
    sale({ id: "t1", customer: "cus_A", usd: 25, kind: "topup", at: D(20) }),
  ]);
  const kind = (id: string) => rows.find((r) => r.id === id)!.kind;
  assert.deepEqual(["r1", "r2", "u1", "u2", "y1", "y2", "n1", "t1"].map(kind), ["new", "renewal", "new", "upgrade", "new", "renewal", "new", "topup"]);
  assert.equal(rows[0].id, "r2"); // the order given is kept
});

test("what a person wanted: their answer, else what they pressed, else the first tool opened, else the first made with", () => {
  const x = { came_for: "sekai", pressed: "clips", opened: ["town"], made: "swap" };
  assert.deepEqual(wantOf(x), { by: "said", kind: "anime" });
  assert.deepEqual(wantOf({ ...x, came_for: null }), { by: "pressed", kind: "clips" });
  assert.deepEqual(wantOf({ ...x, came_for: null, pressed: "chat" }), { by: "opened", kind: "stories" }); // a chat says nothing
  assert.deepEqual(wantOf({ made: "swap" }), { by: "made", kind: "swap" });
  assert.deepEqual(wantOf({ came_for: "shop" }), { by: "said", kind: "else" }); assert.deepEqual(wantOf({ pressed: "live" }), { by: "pressed", kind: "clips" });
  assert.deepEqual(wantOf({ came_for: "clipping", pressed: "anime", made: "sekai" }), { by: "pressed", kind: "anime" }, "pressed it and made it: more than a tick");
  assert.deepEqual(wantOf({ came_for: "town", pressed: "clips", made: "kage_motion" }), { by: "said", kind: "stories" });
  assert.equal(wantOf({ pressed: "chat", opened: ["library"] }), null); assert.equal(wantOf({}), null);
});

test("presses kept by the app come before the page event, and one that says something wins", () => {
  assert.deepEqual(stepsOfPerson("chat anime clips", { pressed: "clips", opened: ["clips"], made: null }), { pressed: "anime", opened: ["clips"], made: null });
  assert.deepEqual(stepsOfPerson(undefined, { pressed: "chat", opened: [], made: null }).pressed, "chat");
  assert.deepEqual(stepsOfPerson("<b> anime", undefined), { pressed: "anime", opened: [], made: null }); assert.equal(stepsOfPerson(5, undefined).pressed, null);
});

test("charges are read a week at a time side by side: none missed, none twice, newest first, four asks at once at most", async () => {
  const start = Date.UTC(2026, 9, 29) / 1000, now = start + 60 * 86400;
  // one every 3 hours, the first and last second of a week among them, newest first as Stripe lists them
  const all = Array.from({ length: 480 }, (_, i) => ({ id: `ch_${i}`, status: "succeeded", paid: true, livemode: true, amount: 100, created: start + i * 3 * 3600 })).concat([{ id: "ch_edge", status: "succeeded", paid: true, livemode: true, amount: 100, created: start + 7 * 86400 - 1 }]).sort((a, b) => b.created - a.created);
  let at = 0, most = 0;
  const f = (async (u: string) => {
    most = Math.max(most, ++at); await new Promise((r) => setTimeout(r, 1)); at--;
    const q = new URL(u).searchParams, lt = q.get("created[lt]"), after = q.get("starting_after");
    let list = all.filter((c) => c.created >= Number(q.get("created[gte]")) && (!lt || c.created < Number(lt)));
    if (after) list = list.slice(list.findIndex((c) => c.id === after) + 1);
    return { ok: true, json: async () => ({ data: list.slice(0, 20), has_more: list.length > 20 }) };
  }) as any;
  const got = await loadCharges({ env: { STRIPE_SECRET_KEY: "sk_test_x" }, fetch: f, now: () => now * 1000 });
  assert.deepEqual(got.map((c) => c.id), all.map((c) => c.id));
  assert.ok(most > 1 && most <= 4, `${most} at once`);
});
