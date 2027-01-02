import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import express from "express";
import { FEATURE_NAMES, REASON_MAX, feedbackReport, madeOf, ratedFeature, readFeedback, registerFeedback, saveFeedback } from "../src/studio-feedback.js";

const J = (n: number) => `00000000-0000-4000-8000-00000000000${n}`, U = "11111111-1111-4111-8111-111111111111", OTHER = "22222222-2222-4222-8222-222222222222", E = "33333333-3333-4333-8333-333333333333";
const film = { id: J(1), user_id: U, status: "done", credits_charged: 497, finished_at: "2026-12-25T10:00:00Z", options: { anime_episode: { title: "Two Masters", episode_id: E, kind: "short", seconds: 30, shape: "16:9", mode: "acted", tier: "standard", language: "en", cast: [{ name: "Rin" }, { name: "Aya" }] } },
  outputs: [{ kind: "video", key: "u/film.mp4", poster_key: "u/film.jpg", duration: 29.6, changed: ["a shot toned down"] }] };
/** An in-memory database with the few calls this file makes; upsert writes only the columns it is given, as Postgres does. */
function db(o: { missing?: boolean } = {}) {
  const t: Record<string, any[]> = { studio_feedback: [], studio_jobs: [film, { ...film, id: J(2), options: { cartoon_cast: { studio: "anime", name: "Rell", describe: "a swordswoman" } }, outputs: [{ kind: "image", key: "u/rell.jpg" }] },
    { ...film, id: J(3), status: "running" }, { ...film, id: J(4), user_id: OTHER }, { ...film, id: J(5), options: { recast: {} } }], studio_episodes: [{ id: E, user_id: U, title: "Two Masters", logline: "Two sword masters meet at dusk.", outline: { asked: "an old samurai duels his pupil" } }] };
  const from = (n: string) => { let r = t[n] ?? []; const gone = o.missing && n === "studio_feedback" ? { code: "PGRST205", message: "Could not find the table 'public.studio_feedback' in the schema cache" } : null; const b: any = {};
    Object.assign(b, { select: () => b, order: () => b, limit: () => b, eq: (k: string, v: any) => { r = r.filter((x) => x[k] === v); return b; }, in: (k: string, v: any[]) => { r = r.filter((x) => v.includes(x[k])); return b; }, gte: (k: string, v: any) => { r = r.filter((x) => x[k] >= v); return b; },
      upsert: (row: any) => { const had = t[n].find((x) => x.job_id === row.job_id); if (had) Object.assign(had, row); else t[n].push({ reason: null, reason_at: null, ...row }); r = t[n].filter((x) => x.job_id === row.job_id); return b; },
      maybeSingle: () => Promise.resolve({ data: gone ? null : r[0] ?? null, error: gone }), then: (f: any, g: any) => Promise.resolve({ data: gone ? null : r, error: gone }).then(f, g) }); return b; };
  return { t, from, storage: { from: () => ({ createSignedUrls: async (k: string[]) => ({ data: k.map((path) => ({ path, signedUrl: `https://x/${path}` })) }) }) },
    auth: { admin: { getUserById: async (id: string) => ({ data: { user: { email: id === U ? "person@example.com" : "support@clone8.io" } } }) } } } as any;
}

test("every anime generation can be rated, one added later too; nothing else can", () => {
  assert.equal(ratedFeature({ anime_episode: {} }), "sekai"); assert.equal(ratedFeature({ anime_episode: { copy: true } }), "utsushi"); assert.equal(ratedFeature({ anime_episode: { toon: "after" } }), "toonshift");
  assert.equal(ratedFeature({ cartoon_cast: { studio: "anime" } }), "character"); assert.equal(ratedFeature({ anime_set: {} }), "anime"); assert.equal(ratedFeature({ anime_something_new: {} }), "anime");
  for (const x of [{ cartoon_cast: {} }, { recast: {} }, {}, null, undefined, "x"]) assert.equal(ratedFeature(x), null);
});

test("a thumbs down alone is kept at once with what the film was; the reason joins it, and a later press never wipes it", async () => {
  const sb = db();
  assert.deepEqual(await saveFeedback(sb, U, { job_id: J(1), vote: "down" }), { vote: "down", reason: null });
  const row = sb.t.studio_feedback[0];
  assert.equal(row.feature, "sekai"); assert.equal(row.reason, null);
  assert.deepEqual(row.made, { title: "Two Masters", asked: "an old samurai duels his pupil", story: "Two sword masters meet at dusk.", kind: "short", seconds: 29.6, shape: "16:9", mode: "acted", tier: "standard", language: "en", cast: ["Rin", "Aya"], credits: 497, changed: ["a shot toned down"], file: "u/film.mp4", poster: "u/film.jpg", made_at: "2026-12-25T10:00:00Z" });
  assert.deepEqual(await saveFeedback(sb, U, { job_id: J(1), vote: "down", reason: "  Rin's hair changes color at 0:12  " }), { vote: "down", reason: "Rin's hair changes color at 0:12" });
  assert.deepEqual(await saveFeedback(sb, U, { job_id: J(1), vote: "down" }), { vote: "down", reason: "Rin's hair changes color at 0:12" });
  assert.equal(sb.t.studio_feedback.length, 1);
  assert.deepEqual(await readFeedback(sb, U, [J(1), J(2)]), { on: true, votes: { [J(1)]: { vote: "down", reason: "Rin's hair changes color at 0:12" } } });
  assert.deepEqual(await readFeedback(sb, OTHER, [J(1)]), { on: true, votes: {} });
});

test("a character is kept with what was asked for", async () => {
  const sb = db(); await saveFeedback(sb, U, { job_id: J(2), vote: "up" });
  assert.equal(sb.t.studio_feedback[0].feature, "character"); assert.equal(sb.t.studio_feedback[0].made.title, "Rell"); assert.equal(sb.t.studio_feedback[0].made.asked, "a swordswoman");
});

test("refused: someone else's, one still being made, not anime, an unknown vote, a reason too short or too long; nothing is written", async () => {
  const sb = db(), code = (b: any) => saveFeedback(sb, U, b).then(() => "saved", (e) => `${e.status} ${e.code}`);
  assert.deepEqual([await code({ job_id: J(4), vote: "up" }), await code({ job_id: J(3), vote: "up" }), await code({ job_id: J(5), vote: "up" }), await code({ job_id: "x", vote: "up" }), await code({ job_id: J(1), vote: "meh" }), await code({ job_id: J(1), vote: "down", reason: " a " }), await code({ job_id: J(1), vote: "down", reason: "x".repeat(REASON_MAX + 1) })],
    ["404 job_not_found", "409 job_not_done", "404 job_not_found", "404 job_not_found", "400 vote_unknown", "400 reason_short", "400 reason_long"]);
  assert.equal(sb.t.studio_feedback.length, 0);
});

test("before the table exists the page is told to hide it, and the admin list is empty; neither fails", async () => {
  const sb = db({ missing: true });
  assert.deepEqual(await readFeedback(sb, U, [J(1)]), { on: false, votes: {} }); assert.equal((await feedbackReport(sb, 30)).on, false);
});

test("the admin list: who, what, a link to watch; our own votes are listed and not counted", async () => {
  const sb = db(), now = Date.parse("2026-12-26T00:00:00Z");
  await saveFeedback(sb, U, { job_id: J(1), vote: "down" }, now); await saveFeedback(sb, U, { job_id: J(2), vote: "up" }, now); await saveFeedback(sb, OTHER, { job_id: J(4), vote: "down", reason: "a test of ours" }, now);
  const r = await feedbackReport(sb, 30, {}, now + 1000);
  assert.deepEqual(r.totals, { up: 1, down: 1, no_reason: 1 }); assert.equal(r.rows.length, 3);
  const f = r.rows.find((x: any) => x.job_id === J(1))!; assert.equal(f.url, "https://x/u/film.mp4"); assert.equal(f.email, "person@example.com"); assert.equal((f.made as any).file, undefined);
  assert.equal(r.rows.find((x: any) => x.job_id === J(4))!.internal, true); assert.deepEqual(r.features.map((x) => x.name).sort(), ["Character", "SEKAI"]);
});

test("the routes: signed in only; the admin list answers 404 to everyone else", async () => {
  const sb = db(), app = express(); app.use(express.json()); app.use((req: any, _r, next) => { if (req.headers["x-user"]) req.auth = { user_id: req.headers["x-user"] }; next(); });
  registerFeedback(app, () => sb, { env: {}, log: () => undefined });
  const s = app.listen(0), at = `http://127.0.0.1:${(s.address() as any).port}`, h = { "Content-Type": "application/json", "x-user": U };
  try {
    assert.equal((await fetch(`${at}/api/studio/feedback?jobs=${J(1)}`)).status, 401); assert.equal((await fetch(`${at}/api/studio/feedback`, { method: "POST", body: "{}", headers: { "Content-Type": "application/json" } })).status, 401);
    assert.deepEqual(await (await fetch(`${at}/api/studio/feedback`, { method: "POST", headers: h, body: JSON.stringify({ job_id: J(1), vote: "down", reason: "the sound is late" }) })).json(), { vote: "down", reason: "the sound is late" });
    assert.deepEqual((await (await fetch(`${at}/api/studio/feedback?jobs=${J(1)},nonsense`, { headers: h })).json()).votes[J(1)], { vote: "down", reason: "the sound is late" });
    assert.equal((await fetch(`${at}/api/studio/feedback`, { method: "POST", headers: h, body: JSON.stringify({ job_id: J(1), vote: "maybe" }) })).status, 400);
    assert.equal((await fetch(`${at}/api/studio/admin/feedback`, { headers: h })).status, 404);
  } finally { s.close(); }
});

test("every order the anime studio sends to a worker is ratable", () => {
  const files = readdirSync("src").filter((f) => /^studio-(anime|toonshift)/.test(f)); assert.ok(files.length > 10);
  const orders = new Set(files.flatMap((f) => [...readFileSync(`src/${f}`, "utf8").matchAll(/options(?:\?)?\.(anime_[a-z_]+)/g)].map((m) => m[1])));
  assert.ok(orders.has("anime_episode")); for (const o of orders) assert.ok(ratedFeature({ [o]: {} }), o);
  assert.equal(Object.keys(FEATURE_NAMES).length, 6); assert.deepEqual(madeOf({}), {});
});

test("a visual hook can be rated, and the list says which video and which part of it", () => {
  const o = { hook: "feet", hook_title: "Hands become feet", name: "three ways.mov", at: 1.2, seconds: 5.3, who: ["p3"] };
  assert.equal(ratedFeature(o, "visual_hook"), "visual_hook"); assert.equal(ratedFeature(o, "stunts"), null); assert.equal(FEATURE_NAMES.visual_hook, "Visual Hooks");
  const m = madeOf({ tool: "visual_hook", options: o, credits_charged: 275, outputs: [{ kind: "video", key: "u/h.mp4", duration: 9.6 }] });
  assert.equal(m.title, "three ways.mov"); assert.equal(m.kind, "Hands become feet, 1.2 to 6.5 s"); assert.equal(m.credits, 275);
});
