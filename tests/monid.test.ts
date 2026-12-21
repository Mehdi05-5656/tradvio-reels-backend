import test from "node:test";
import assert from "node:assert/strict";
import { monidRun, parseMonidReels, monidInstagramReels, MonidError, providerWords } from "../src/monid.js";
import { readVideos, igSource, compareMonid, agreement, compareRoutes, resetGoneReels, resetMonidReads, type ReadNote } from "../src/studio-content-perf.js";
import { resetAlertsForTests } from "../src/vendor-alerts.js";

const reel = (code: string, views: number, extra: Record<string, any> = {}) => ({ id: "1", shortcode: code, caption: `c ${code}`, views, likes: 10, comments: 2, createdUtc: 1797115339, durationSeconds: 30.5, reshares: 4, productType: "clips", media: [{ type: "video", url: `https://img/${code}.jpg`, videoUrl: "https://v" }], ...extra });
const done = (reels: any[], nextCursor: string | null = null) => ({ runId: "r1", status: "COMPLETED", providerResponse: { httpStatus: 200 }, price: { amount: { value: 0.00055 } }, output: { data: { reels, nextCursor } } });
const json = (x: any, status = 200) => new Response(JSON.stringify(x), { status, headers: { "content-type": "application/json" } });
const ENV = { MONID_API_KEY: "monid_test_key" };
const noSleep = async () => {};

test("Monid reels parse into our posts: Unix seconds, the first media url as the picture, hidden counts as no likes", () => {
  const [a, b] = parseMonidReels({ data: { reels: [reel("Dgnnq1TAZxq", 88202, { saves: 2957 }), reel("Dg9cw7ug3X8", 173, { countsHidden: true }), { shortcode: "x" }] } });
  assert.equal(a.platform_post_id, "Dgnnq1TAZxq"); assert.equal(a.url, "https://www.instagram.com/reel/Dgnnq1TAZxq/");
  assert.equal(a.published_at, new Date(1797115339 * 1000).toISOString()); assert.equal(a.thumb_url, "https://img/Dgnnq1TAZxq.jpg");
  assert.equal(a.views, 88202); assert.equal(a.shares, 4); assert.equal(a.saves, 2957); assert.equal(a.duration_s, 30.5);
  assert.equal(b.likes, null, "counts hidden"); assert.equal(b.saves, null);
});

test("a run that answers 202 is read back until it completes; a missing account is account_not_found; no key, no call", async () => {
  const calls: string[] = [];
  const f: any = async (url: string, init: any) => {
    calls.push(`${init?.method ?? "GET"} ${url}`);
    assert.equal(init.headers.Authorization, "Bearer monid_test_key");
    if (url.endsWith("/v1/run")) return json({ runId: "r9", status: "RUNNING" }, 202);
    return calls.length < 3 ? json({ runId: "r9", status: "RUNNING" }) : json(done([reel("Dgnnq1TAZxq", 5)]));
  };
  const out = await monidRun({ env: ENV, fetch: f, sleep: noSleep }, "anyapi", "/instagram.user_reels", { handle: "berghustles" });
  assert.equal(out.data.reels.length, 1);
  assert.deepEqual(calls, ["POST https://api.monid.ai/v1/run", "GET https://api.monid.ai/v1/runs/r9", "GET https://api.monid.ai/v1/runs/r9"]);
  const gone: any = async () => json({ runId: "r2", status: "COMPLETED", providerResponse: { httpStatus: 404 }, output: null });
  await assert.rejects(monidRun({ env: ENV, fetch: gone, sleep: noSleep }, "anyapi", "/instagram.user_reels", { handle: "x" }), (e: any) => e instanceof MonidError && e.code === "account_not_found");
  let called = false;
  await assert.rejects(monidRun({ env: {}, fetch: (async () => { called = true; return json({}); }) as any }, "anyapi", "/x", {}), (e: any) => e.code === "monid_unconfigured");
  assert.equal(called, false);
});

test("a Monid walk follows the cursor, stops when a page adds nothing, asks an empty page once more", async () => {
  const bodies: any[] = [];
  const pages = [done([reel("AAAAA1", 1), reel("AAAAA2", 2)], "c1"), done([], null), done([reel("AAAAA3", 3)], "c2"), done([reel("AAAAA3", 3)], "c3")];
  const f: any = async (_url: string, init: any) => { bodies.push(JSON.parse(init.body)); return json(pages.shift()); };
  const got = await monidInstagramReels({ env: ENV, fetch: f, sleep: noSleep }, "@berghustles", 25);
  assert.deepEqual(got.map((p) => p.platform_post_id), ["AAAAA1", "AAAAA2", "AAAAA3"]);
  assert.equal(bodies.length, 4, "page 1, page 2 (empty), page 2 again, page 3 (adds nothing: stop)");
  assert.equal(bodies[0].input.body.handle, "berghustles"); assert.equal(bodies[0].input.body.max_cost_usd, 0.0013);
  assert.equal(bodies[1].input.body.cursor, "c1"); assert.equal(bodies[2].input.body.cursor, "c1");
  assert.equal(bodies[0].input.body.route, undefined, "no route unless CONTENT_MONID_ROUTE is set");
});

test("the switch: off without a key; 'monid' reads Instagram through Monid and falls back to ScrapeCreators; TikTok never moves", async () => {
  assert.equal(igSource({ CONTENT_IG_SOURCE: "monid" }), "scrapecreators", "no key: unchanged");
  assert.equal(igSource({ CONTENT_IG_SOURCE: "monid", MONID_API_KEY: "k" }), "monid");
  assert.equal(igSource({ CONTENT_IG_SOURCE: "compare", MONID_API_KEY: "k" }), "compare");
  assert.equal(igSource({}), "scrapecreators");
  const env = { ...ENV, CONTENT_IG_SOURCE: "monid", SCRAPECREATORS_API_KEY: "sc" };
  const used: string[] = [];
  const ok: any = async (url: string) => { used.push(new URL(url).host); return url.includes("monid") ? json(done([reel("MONID1", 9)])) : json({ items: [] }); };
  const got = await readVideos({ env, fetch: ok }, "instagram", "berghustles", 2, { retryMs: 0 });
  assert.deepEqual(got.map((p) => p.platform_post_id), ["MONID1"]); assert.ok(used.every((h) => h === "api.monid.ai"));
  const lines: string[] = []; used.length = 0;
  const down: any = async (url: string) => { used.push(new URL(url).host); return url.includes("monid") ? json({ message: "down" }, 503) : json({ items: [{ media: { code: "SCREEL1", product_type: "clips", play_count: 7 } }] }); };
  const fb = await readVideos({ env, fetch: down, log: (l: string) => lines.push(l) }, "instagram", "berghustles", 1, { retryMs: 0 });
  assert.deepEqual(fb.map((p) => p.platform_post_id), ["SCREEL1"]);
  assert.ok(lines.some((l) => /monid failed \(monid_http_503: down\); read from scrapecreators/.test(l)), lines.join(' | '));
  used.length = 0;
  await readVideos({ env, fetch: (async (url: string) => { used.push(new URL(url).host); return json({ aweme_list: [] }); }) as any }, "tiktok", "bt.y232", 1);
  assert.deepEqual(used, ["api.scrapecreators.com"]);
});

test("compare: logs what each reader found, stores nothing from Monid, and says so when Monid fails", async () => {
  const sc = parseMonidReels({ data: { reels: [reel("SHARED1", 1000), reel("SHARED2", 500), reel("SCONLY1", 10)] } });
  const f: any = async () => json(done([reel("SHARED1", 1010), reel("SHARED2", 900), reel("MNONLY1", 5), reel("MNONLY2", 6)]));
  const lines: string[] = [];
  const line = await compareMonid({ env: ENV, fetch: f, retryMs: 0 } as any, "berghustles", sc, (l) => lines.push(l));
  assert.match(line!, /^\[content\] compare instagram @berghustles: scrapecreators 3, monid 4 \(monid only 2, scrapecreators only 1\); views within 5% on 1 of 2; likes 2, comments 2, caption 2, posted 2, length 2 of 2/);
  const bad = await compareMonid({ env: ENV, fetch: (async () => json({ message: "x" }, 500)) as any, retryMs: 0 } as any, "x", sc, () => {});
  assert.match(bad!, /monid failed \(monid_http_500: x\)/);
});

test("TikTok side by side: off without CONTENT_TT_COMPARE; each source's list read from its own shape; missing counted within its window", async () => {
  const { ttSources, tiktokItems } = await import("../src/monid.js");
  const { compareTikTok } = await import("../src/studio-content-perf.js");
  assert.deepEqual(ttSources({ MONID_API_KEY: "k" }), []);
  assert.deepEqual(ttSources({ CONTENT_TT_COMPARE: "anyapi, litescrape, nope" }), [], "no key: nothing");
  assert.deepEqual(ttSources({ MONID_API_KEY: "k", CONTENT_TT_COMPARE: "anyapi, litescrape, nope" }), ["anyapi", "litescrape"]);
  assert.deepEqual(tiktokItems({ data: { videos: [{ id: "7718551542839708958", views: 113 }] } }), [{ id: "7718551542839708958", views: 113 }]);
  assert.deepEqual(tiktokItems({ itemList: [{ id: "7715164204805672222", stats: { playCount: 641 } }], hasMore: false }), [{ id: "7715164204805672222", views: 641 }]);
  const sc = ["7718999986372873503", "7718551542839708958", "7717531955738283277", "7715164204805672222", "7700000000000000001"].map((id, i) => ({ platform: "tiktok" as const, platform_post_id: id, url: "", caption: null, published_at: null, duration_s: null, thumb_url: null, views: 100 * (i + 1), likes: null, comments: null, shares: null, saves: null }));
  const f: any = async (_u: string, init: any) => {
    const b = JSON.parse(init.body);
    const items = b.provider === "anyapi" ? { data: { videos: [{ id: "7718551542839708958", views: 200 }, { id: "7715164204805672222", views: 400 }], nextCursor: null } }
      : { itemList: [{ id: "7718999986372873503", stats: { playCount: 100 } }, { id: "7718551542839708958", stats: { playCount: 205 } }, { id: "7717531955738283277", stats: { playCount: 300 } }, { id: "7715164204805672222", stats: { playCount: 400 } }], hasMore: false };
    return new Response(JSON.stringify({ runId: "r", status: "COMPLETED", providerResponse: { httpStatus: 200 }, output: items }));
  };
  const lines = await compareTikTok({ env: { MONID_API_KEY: "k", CONTENT_TT_COMPARE: "anyapi,litescrape" }, fetch: f, retryMs: 0 } as any, "@justine.tryz", sc, () => {});
  assert.deepEqual(lines, [
    "[content] compare tiktok @justine.tryz anyapi: 2 videos, scrapecreators has 4 as new (anyapi missing 2, only in anyapi 0); views within 5% on 2 of 2",
    "[content] compare tiktok @justine.tryz litescrape: 4 videos, scrapecreators has 4 as new (litescrape missing 0, only in litescrape 0); views within 5% on 4 of 4",
  ]);
});

test("agreement: field by field, with examples of what disagreed", () => {
  const sc = parseMonidReels({ data: { reels: [reel("AAAAA1", 1000), reel("AAAAA2", 500, { durationSeconds: 12.34 }), reel("AAAAA3", 10)] } }).map((p) => ({ ...p, shares: null, saves: null }));
  const m = parseMonidReels({ data: { reels: [reel("AAAAA1", 1010, { saves: 9 }), reel("AAAAA2", 500, { durationSeconds: 12, caption: "other" }), reel("AAAAA4", 5)] } });
  const g = agreement(sc, m);
  assert.deepEqual([g.sc, g.monid, g.both, g.monid_only, g.sc_only], [3, 3, 2, 1, 1]);
  assert.deepEqual([g.views, g.likes, g.comments, g.caption, g.posted, g.duration, g.duration_monid_whole], [2, 2, 2, 1, 2, 1, 1]);
  assert.deepEqual([g.saves_monid, g.saves_sc, g.shares_monid, g.shares_sc, g.thumb_sc, g.thumb_monid], [1, 0, 2, 0, 2, 2]);
  assert.deepEqual(g.examples.map((e) => e.field), ["caption", "duration"]);
});

test("compare on several routes writes one note per route, failures with the provider's words", async () => {
  assert.deepEqual(compareRoutes({}), [null]);
  assert.deepEqual(compareRoutes({ CONTENT_MONID_COMPARE_ROUTES: "default, kiwi,kiwi,bad route" }), [null, "kiwi"]);
  const bodies: any[] = [];
  const f: any = async (_u: string, init: any) => { const b = JSON.parse(init.body); bodies.push(b); return b.input.body.route === "kiwi" ? json({ runId: "r", status: "FAILED", providerResponse: { httpStatus: 400, body: { message: "Media not available: restricted reel" } } }) : json(done([reel("SHARED1", 1000)])); };
  const notes: ReadNote[] = [], lines: string[] = [];
  await compareMonid({ env: { ...ENV, CONTENT_MONID_COMPARE_ROUTES: "default,kiwi" }, fetch: f, retryMs: 0 } as any, "berghustles", parseMonidReels({ data: { reels: [reel("SHARED1", 1000)] } }), (l) => lines.push(l), (n) => notes.push(n));
  assert.deepEqual(notes.map((n) => [n.kind, n.route, n.ok]), [["compare", "default", true], ["compare", "kiwi", false]]);
  assert.equal(notes[1].error, "monid_provider_400"); assert.equal(notes[1].detail, "Media not available: restricted reel");
  assert.ok(lines[1].includes("(kiwi): monid failed (monid_provider_400: Media not available"));
  assert.equal(bodies[0].input.body.route, undefined); assert.equal(bodies[1].input.body.route, "kiwi");
  assert.equal(providerWords({ providerResponse: { body: { error: { message: "x  y" } } } }), "x y");
});

test("Monid mode is never short: a read missing the newest tracked reels is read by ScrapeCreators; reels gone from both stop being asked", async () => {
  resetGoneReels(); resetMonidReads(); resetAlertsForTests();
  const env = { ...ENV, CONTENT_IG_SOURCE: "monid", SCRAPECREATORS_API_KEY: "sc" };
  const used: string[] = [], notes: ReadNote[] = [], lines: string[] = [];
  // Monid has NEW1 only; ScrapeCreators has NEW1 and NEW2 (NEW3 was deleted: neither has it)
  const f: any = async (url: string) => { used.push(new URL(url).host); return url.includes("monid") ? json(done([reel("NEWR1", 9)])) : json({ items: [{ media: { code: "NEWR1", product_type: "clips", play_count: 9 } }, { media: { code: "NEWR2", product_type: "clips", play_count: 5 } }] }); };
  const got = await readVideos({ env, fetch: f, log: (l: string) => lines.push(l) } as any, "instagram", "berghustles", 2, { retryMs: 0, expect: ["NEWR1", "NEWR2", "NEWR3"], onSource: (n) => notes.push(n) });
  assert.deepEqual(got.map((p) => p.platform_post_id), ["NEWR1", "NEWR2"]);
  assert.equal(notes[0].source, "scrapecreators"); assert.equal(notes[0].fallback, "monid_incomplete"); assert.match(notes[0].detail!, /missing 2 of the 3 newest/);
  // next read: NEW3 is known gone, Monid now has NEW1 and NEW2: Monid's read stands
  const f2: any = async (url: string) => { used.push(new URL(url).host); return json(done([reel("NEWR1", 9), reel("NEWR2", 6)])); };
  notes.length = 0; used.length = 0;
  const got2 = await readVideos({ env, fetch: f2 } as any, "instagram", "berghustles", 2, { retryMs: 0, expect: ["NEWR1", "NEWR2", "NEWR3"], onSource: (n) => notes.push(n) });
  assert.deepEqual(got2.map((p) => p.platform_post_id), ["NEWR1", "NEWR2"]);
  assert.deepEqual(notes.map((n) => [n.source, n.fallback ?? null]), [["monid", null]]);
  assert.ok(used.every((h) => h === "api.monid.ai"));
});

test("Monid's 'not found' is checked with ScrapeCreators; an empty wallet and many fallbacks reach the owner", async () => {
  resetGoneReels(); resetMonidReads(); resetAlertsForTests();
  const env = { ...ENV, CONTENT_IG_SOURCE: "monid", SCRAPECREATORS_API_KEY: "sc" };
  const notes: ReadNote[] = [], lines: string[] = [];
  const nf: any = async (url: string) => url.includes("monid") ? json({ runId: "r", status: "COMPLETED", providerResponse: { httpStatus: 404 } }) : json({ items: [{ media: { code: "SCREEL1", product_type: "clips", play_count: 7 } }] });
  const got = await readVideos({ env, fetch: nf, log: (l: string) => lines.push(l) } as any, "instagram", "berghustles", 1, { retryMs: 0, onSource: (n) => notes.push(n) });
  assert.deepEqual(got.map((p) => p.platform_post_id), ["SCREEL1"], "ScrapeCreators still finds the account");
  assert.equal(notes[0].fallback, "monid_not_found");
  const broke: any = async (url: string) => url.includes("monid") ? json({ message: "Insufficient wallet balance" }, 402) : json({ items: [{ media: { code: "SCREEL1", product_type: "clips", play_count: 7 } }] });
  for (let i = 0; i < 6; i++) await readVideos({ env, fetch: broke, log: (l: string) => lines.push(l) } as any, "instagram", `acct${i}`, 1, { retryMs: 0 });
  await new Promise((r) => setTimeout(r, 10));
  assert.ok(lines.some((l) => /\[alert\] Monid wallet is empty/.test(l)), "wallet alert");
  assert.ok(lines.some((l) => /\[alert\] Monid fell back to ScrapeCreators on 6 of 6/.test(l)), lines.filter((l) => l.includes("alert")).join(" | "));
  assert.equal(lines.filter((l) => /\[alert\] Monid wallet/.test(l)).length, 1, "once per 6 hours");
});
