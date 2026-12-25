import test from "node:test";
import assert from "node:assert/strict";
import { readCaption, templateTags, plainTranscript, labelOne, fetchTranscript, groupOf, hashtagsOf, type Judgement } from "../src/studio-content-features.js";
import { featureReport, buyerGroups, groupOfVideo } from "../src/studio-content-feature-report.js";
import { themesOfBuyer, themeOfVideo, toolName } from "../src/studio-content-sales.js";

test("caption: one group named plainly labels; template hashtags say nothing; a lean is not a label", () => {
  assert.equal(readCaption("Comment “CLIP” for the link #sidehustle").group, "clips");
  assert.equal(readCaption("Made with Clone8 DM “anime” #sekai").group, "anime");
  assert.equal(readCaption("my blocky town story #inthistown").group, "stories");
  assert.equal(readCaption("face swap yourself into any trend").group, "swap");
  assert.equal(readCaption("Y'all are sleeping on this").group, null);
  const tpl = templateTags(Array.from({ length: 10 }, (_, i) => `post ${i} #clipping #sidehustle`));
  assert.deepEqual([...tpl].sort(), ["#clipping", "#sidehustle"]);
  assert.equal(readCaption("Lock in #clipping #sidehustle", tpl).group, null, "only template hashtags: no label");
  assert.equal(readCaption("Lock in #clipping #sidehustle").group, "clips", "the same caption from an account without the template");
  assert.equal(readCaption("clip this story").group, null);
  assert.equal(readCaption("clip this story").lean, null, "two weak groups: no lean");
  assert.equal(readCaption("best #sidehustle").lean, "clips");
  assert.equal(readCaption("#clipping but also #inthistown").group, null, "two strong groups: no label");
  assert.deepEqual(hashtagsOf("A #Clip and #clip #Money"), ["#clip", "#money"]);
  assert.equal(templateTags(["#a", "#a"]).size, 0, "under 5 posts: no template");
});

test("transcripts: WEBVTT and plain text become words; the reader's answers per platform", async () => {
  assert.equal(plainTranscript("WEBVTT\n\n00:00:00.120 --> 00:00:01.840\nThis is how\n\n00:00:01.840 --> 00:00:03.000\nI clip <b>streams</b>\n"), "This is how I clip streams");
  assert.equal(plainTranscript("  plain   words "), "plain words");
  const calls: string[] = [];
  const f: any = async (url: string) => { calls.push(url); return new Response(JSON.stringify(url.includes("tiktok") ? { success: true, transcript: "WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nmake anime with sekai\n" } : { success: true, transcripts: [{ text: "put yourself in the trend" }] }), { status: 200 }); };
  assert.equal(await fetchTranscript({ env: { SCRAPECREATORS_API_KEY: "k" }, fetch: f }, "tiktok", "https://www.tiktok.com/@a/video/1"), "make anime with sekai");
  assert.equal(await fetchTranscript({ env: { SCRAPECREATORS_API_KEY: "k" }, fetch: f }, "instagram", "https://www.instagram.com/reel/ABCDE/"), "put yourself in the trend");
  assert.match(calls[0], /\/v1\/tiktok\/video\/transcript\?url=.*use_ai_as_fallback=true/);
  assert.match(calls[1], /\/v2\/instagram\/media\/transcript\?url=/);
  assert.equal(await fetchTranscript({ env: { SCRAPECREATORS_API_KEY: "k" }, fetch: (async () => new Response("{}", { status: 404 })) as any }, "tiktok", "u"), "", "no transcript: no speech");
  assert.equal(await fetchTranscript({ env: { SCRAPECREATORS_API_KEY: "k" }, fetch: (async () => new Response("{}", { status: 500 })) as any }, "tiktok", "u"), null, "a failure: try again later");
  assert.equal(await fetchTranscript({ env: {} }, "tiktok", "u"), null);
});

const base = { platform: "tiktok", url: "u", transcript: null, transcript_at: null, thumb_url: null, handle: "a" };
const ctx = (judge: Judgement | null, transcript: string | null = "") => ({ template: new Set<string>(), account_hint: null, examples: [], now: Date.UTC(2026, 11, 21), judge: judge ? (async () => judge) : (async () => { throw new Error("judge should not run"); }), transcript: async () => transcript });

test("labelOne: a plain caption decides without a transcript or judge", async () => {
  const r = await labelOne({}, { ...base, caption: "Comment CLIP for the link" }, ctx(null));
  assert.equal(r.feature, "clips"); assert.equal(r.meta.method, "caption"); assert.equal(r.meta.status, "sure"); assert.equal(r.transcript, undefined);
});

test("labelOne: the transcript naming a group and the judge agreeing is sure; the transcript is kept", async () => {
  const r = await labelOne({}, { ...base, caption: "Y'all are sleeping on this" }, ctx({ feature: "sekai", confidence: 0.7, evidence: "says SEKAI", about_clone8: true }, "make your own ai anime with sekai"));
  assert.equal(r.feature, "sekai"); assert.equal(r.meta.method, "transcript"); assert.equal(r.meta.status, "sure"); assert.equal(r.meta.group, "anime"); assert.equal(r.transcript, "make your own ai anime with sekai");
});

test("labelOne: the judge alone: likely counts, unsure waits for review; 'none' on a video naming Clone8 waits for review", async () => {
  const likely = await labelOne({}, { ...base, caption: "watch this" }, ctx({ feature: "town", confidence: 0.65, evidence: "blocky 3D town", about_clone8: true }));
  assert.equal(likely.feature, "town"); assert.equal(likely.meta.status, "likely"); assert.equal(likely.meta.method, "judge"); assert.equal(likely.meta.group, "stories");
  const unsure = await labelOne({}, { ...base, caption: "watch this" }, ctx({ feature: "clips", confidence: 0.4, evidence: "?", about_clone8: false }));
  assert.equal(unsure.feature, null); assert.equal(unsure.meta.status, "unsure");
  const misread = await labelOne({}, { ...base, caption: "lock in #clone8" }, ctx({ feature: "none", confidence: 0.8, evidence: "a group at a table", about_clone8: false }));
  assert.equal(misread.feature, null); assert.equal(misread.meta.status, "unsure");
  const real = await labelOne({}, { ...base, caption: "my trading week" }, ctx({ feature: "none", confidence: 0.9, evidence: "trading charts", about_clone8: false }));
  assert.equal(real.feature, "none"); assert.equal(real.meta.status, "sure");
  const known = await labelOne({}, { ...base, caption: "watch this", transcript: "", transcript_at: "2026-12-20T00:00:00Z" }, { ...ctx({ feature: "clips", confidence: 0.85, evidence: "x", about_clone8: true }), transcript: async () => { throw new Error("read once"); } });
  assert.equal(known.feature, "clips"); assert.equal(known.transcript, undefined, "a transcript already read is not read again");
});

test("themes and buyers: came_for leads; SEKAI films are named apart from stories; groups map", () => {
  assert.deepEqual([...themesOfBuyer({ goals: [], wants: [], role: null, came_for: "sekai" })], ["anime"]);
  assert.deepEqual([...themesOfBuyer({ goals: ["clips"], wants: ["town"], role: null, came_for: "clipping" })].sort(), ["clips", "stories"]);
  assert.equal(toolName({ tool: "kage_motion", anime: 3 }), "sekai");
  assert.equal(toolName({ tool: "kage_motion", anime: null }), "kage_motion");
  const none = { said: null, pressed: null, opened: null, made: null, own: null };
  assert.deepEqual(buyerGroups({ came_for: null, first_tools: ["post_captions", "sekai"] }), { ...none, made: "clips", own: "clips" });
  assert.deepEqual(buyerGroups({ came_for: "town", first_tools: ["account"] }), { ...none, said: "stories", own: "stories" });
  assert.deepEqual(buyerGroups({ came_for: null, pressed: "sekai", opened: ["clips"], first_tools: ["clips"] }), { said: null, pressed: "anime", opened: "clips", made: "clips", own: "anime" });
  assert.equal(buyerGroups({ came_for: "shop", pressed: "clips" }).own, null, "an answer outside the four is still their answer");
  assert.equal(buyerGroups({ came_for: "clipping", pressed: "anime", opened: ["anime"], first_tools: ["instrument", "sekai"] }).own, "anime", "pressed it and made it: more than a tick");
  assert.equal(buyerGroups({ came_for: "town", pressed: "clips", opened: ["clips"], first_tools: ["kage_motion"] }).own, "stories", "only one of the two disagrees: the answer stands");
  assert.equal(groupOf("town"), "stories"); assert.equal(groupOf("cartoon"), "stories"); assert.equal(groupOf("sekai"), "anime"); assert.equal(groupOf("none"), null);
  assert.equal(themeOfVideo("sekai", null), "anime"); assert.equal(themeOfVideo("none", "comment clip"), null);
  assert.equal(groupOfVideo({ feature: "clips", label: { status: "unsure", method: "judge", confidence: 0.3, evidence: "" } }), "unlabelled");
  assert.equal(groupOfVideo({ feature: "shop", label: null }), "other");
});

test("featureReport: views, likely sales and buyers by feature; coverage", () => {
  const v = (id: string, feature: string | null, views: number, label: any = { status: "sure", method: "caption", confidence: 0.9, evidence: "" }) => ({ id, account_id: "a", platform: "instagram", handle: "kayy", url: "u", caption: null, posted_at: "2026-12-10T00:00:00Z", duration_s: 10, thumb_key: null, first_seen_at: "2026-12-10T00:00:00Z", pre_tracking: false, hidden: false, feature, tag_source: null, tags: {}, gain: { views, likes: 0, comments: 0, shares: 0, saves: 0, revised: false }, total_gain: { views, likes: 0, comments: 0, shares: 0, saves: 0, revised: false }, latest: { views, likes: 0, comments: 0, shares: 0, saves: 0 }, velocity_1h: 0, velocity_6h: 0, velocity_24h: 0, engagement: null, signups_stated: 0, signups_link: 0, paid: 0, net_usd: 0, cost_usd: null, cpm_usd: null, label });
  const summary: any = {
    range: { days: 30, since: "2026-12-01T08:00:00Z", until: "2026-12-21T08:00:00Z", tracking_since: null },
    videos: [v("1", "clips", 9000), v("2", "sekai", 1000), v("3", "town", 500, { status: "likely", method: "judge", confidence: 0.6, evidence: "" }), v("4", null, 500, null), v("5", "clips", 200, { status: "unsure", method: "judge", confidence: 0.3, evidence: "" }), v("6", "clips", 900)],
    gain_in: (id: string, from: number, to: number) => ({ views: id === "1" ? 9000 * ((to - from) / (20 * 86400_000)) : 0 }),
    sales: { ready: true, videos: [{ id: "1", likely_signups: 6, likely_sales: 1, likely_usd: 29 }, { id: "2", likely_signups: 9, likely_sales: 1.5, likely_usd: 43.5 }, { id: "6", likely_signups: 9, likely_sales: 1.2, likely_usd: 34.8 }],
      signups: [{ at: "2026-12-10T10:00:00Z", heard: "instagram", came_for: "clipping", tracked: 0.75, basis: "matched", videos: [{ id: "1", share: 0.75 }] }, { at: "2026-12-11T10:00:00Z", heard: "youtube", came_for: "sekai", tracked: 0, basis: "elsewhere", videos: [] }],
      payments: [{ usd: 29, first: true, came_for: "clipping", heard: "instagram", opened: [], first_tools: ["clips"], places: [{ place: "instagram", share: 1 }] }, { usd: 29, first: true, came_for: "sekai", heard: "youtube", opened: [], first_tools: ["sekai"], places: [{ place: "tiktok", share: 0.6 }, { place: "instagram", share: 0.4 }], tracked: 1, videos: [{ id: "2", share: 0.6 }, { id: "1", share: 0.4 }] },
        { usd: 29, first: true, came_for: null, heard: null, opened: [], first_tools: ["clips"], places: [] }, { usd: 96, first: false, came_for: "sekai", heard: "youtube", opened: [], first_tools: ["sekai"], places: [{ place: "tiktok", share: 0.6 }, { place: "instagram", share: 0.4 }], tracked: 1, videos: [{ id: "2", share: 0.6 }, { id: "1", share: 0.4 }] }, { usd: 29, first: false, came_for: "town", heard: null, opened: [], first_tools: [], places: [] }],
      buyers: [
      { kind: "new", at: "2026-12-10T11:00:00Z", heard: "instagram", usd: 29, came_for: "clipping", first_tools: ["clips"], tracked: 0.75, videos: [{ id: "1", share: 0.75 }] }, { kind: "new", at: "2026-12-11T11:00:00Z", heard: "youtube", usd: 29, came_for: "sekai", first_tools: ["sekai"], tracked: 0, videos: [] },
      { kind: "new", at: "2026-12-12T11:00:00Z", heard: null, usd: 29, came_for: null, first_tools: ["clips"], tracked: 1, videos: [{ id: "2", share: 1 }] }, { kind: "renewal", at: "2026-12-12T11:00:00Z", heard: null, usd: 29, came_for: "town", first_tools: [], tracked: 0, videos: [] },
    ] },
  };
  const r = featureReport(summary);
  const g = Object.fromEntries(r.groups.map((x) => [x.id, x]));
  assert.equal(g.clips.views, 9900); assert.equal(g.clips.likely_sales, 2.2); assert.equal(g.clips.likely_signups, 15); assert.equal(g.clips.rpm_usd, Math.round((63.8 / 9900) * 1000 * 100) / 100);
  assert.equal(g.anime.likely_usd, 43.5); assert.equal(g.stories.views, 500);
  assert.equal(g.unlabelled.views, 700, "not labelled yet and unsure");
  assert.equal(r.journeys.length, 3, "new buyers only"); assert.deepEqual([r.journeys[0].made, r.journeys[0].said, r.journeys[0].videos[0]?.group], ["clips", null, "anime"]); assert.equal(r.journeys[1].videos.length, 0);
  assert.equal(g.clips.came_for, 1); assert.equal(g.clips.first_made, 2); assert.equal(g.clips.buyers, 2); assert.equal(g.anime.buyers, 1); assert.equal(g.stories.buyers, 0, "a renewal is not a new buyer");
  // what each feature sold counts everyone who came for it, traced to a video or not (Dec 24 2026: $320 of SEKAI sales read as $39)
  assert.equal(g.anime.sales_usd, 125, "a buyer who said YouTube, and their top-up, are SEKAI sales"); assert.equal(g.anime.credited_usd, 125, "all of it credited to our accounts"); assert.deepEqual(g.anime.paid_by, [{ handle: "kayy", platform: "instagram", usd: 125 }]); assert.equal(g.anime.more_usd, 96); assert.equal(g.clips.sales_usd, 58); assert.equal(g.stories.sales_usd, 29); assert.equal(g.stories.more_usd, 29, "a renewal");
  assert.equal(r.totals.sales_usd, 212); assert.equal(r.groups.reduce((a, x) => a + x.sales_usd, 0), r.totals.sales_usd);
  // where they most likely came from, beside what they answered; every payment by the same split
  const src = r.sources.find((x) => x.id === "anime")!, tt = src.rows.find((x) => x.place === "tiktok")!, ig = src.rows.find((x) => x.place === "instagram")!;
  assert.equal(src.usd, 125); assert.deepEqual([tt.usd, ig.usd], [75, 50]);
  for (const q of r.sources) assert.ok(Math.abs(q.rows.reduce((a, x) => a + x.usd, 0) - q.usd) < 0.05 && Math.abs(q.rows.reduce((a, x) => a + x.likely, 0) - q.signups) < 0.05, q.id);
  assert.equal(r.totals.new_buyers, 3); assert.deepEqual(r.buyers, { total: 3, said: 2, pressed: 0, opened: 0, made: 3, neither: 0 });
  assert.deepEqual([r.coverage.sure, r.coverage.likely, r.coverage.unsure, r.coverage.pending], [3, 1, 1, 1]);
  assert.equal(Math.round(r.coverage.views_share_labelled * 1000), Math.round((11400 / 12100) * 1000));
  // the best by sales comes first although it has a tenth of the views; the rate needs enough views and sign-ups to be said
  assert.deepEqual(g.clips.top.map((x) => x.id), ["6", "1"]); assert.equal(g.clips.top[0].signups_per_1k, 10); assert.equal(g.stories.top[0].signups_per_1k, null);
  // the steps between readings: a day each here; the views gained in each, the sign-ups and the sale on Dec 10
  const one = g.clips.top[1]; assert.equal(r.steps.starts.length, 20); assert.equal(r.steps.hours, 24); assert.equal(one.timeline.length, 20);
  assert.equal(Math.round(one.timeline.reduce((a, x) => a + x.views, 0)), 9000); assert.deepEqual(one.timeline.filter((x) => x.signups || x.sales).map((x) => [x.signups, x.sales]), [[0.75, 0.75]]);
  assert.deepEqual(r.missing, [], "two people are no wave");
  // 30 SEKAI people from TikTok our views do not explain: an account is probably missing; 30 they do explain raise nothing
  const wave = (n: number, want: string, fit: number) => Array.from({ length: n }, (_, i) => ({ at: `2026-12-1${1 + (i % 5)}T10:00:00Z`, heard: "tiktok", came_for: null, want, tracked: 1, fit, basis: "matched", videos: [{ id: "2", share: 1 }], places: [{ place: "tiktok", share: 1 }] }));
  const m = featureReport({ ...summary, sales: { ...summary.sales, signups: [...wave(30, "anime", 0.1), ...wave(30, "clips", 0.9)] } }).missing;
  assert.deepEqual(m.map((x) => [x.group, x.place, x.signups, x.unexplained, x.accounts]), [["anime", "tiktok", 30, 27, ["kayy"]]]);
});

test("every tag_source the labeller writes is allowed by the table's check (Dec 20 2026: caption/transcript/judge were refused)", async () => {
  const fs = await import("node:fs");
  const sql = fs.readdirSync("migrations").filter((f) => f.endsWith(".sql")).sort().map((f) => fs.readFileSync(`migrations/${f}`, "utf8")).join("\n");
  const last = [...sql.matchAll(/content_videos_tag_source_check check \(tag_source is null or tag_source in \(([^)]*)\)\)/gi)].pop();
  assert.ok(last, "the latest check is in a migration");
  const allowed = new Set([...last![1].matchAll(/'([a-z_]+)'/g)].map((m) => m[1]));
  for (const s of ["caption", "transcript", "judge", "owner", "account"]) assert.ok(allowed.has(s), `${s} is allowed`);
});
