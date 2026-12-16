import test from "node:test";
import assert from "node:assert/strict";
import { ANIME_GENRES } from "../src/studio-anime.js";
import { animeConfig, animeVoiceWriter, fillParts, forgetSeries, quoteAnimeCast, seriesFrom, seriesOf, writeSeries } from "../src/studio-anime-show.js";
import { CAST_ENDPOINT, quoteCast } from "../src/studio-cartoon.js";

const PLANS = [{ id: "starter", credits: 1000, monthly_usd: 29, annual_usd_per_month: 24 }, { id: "studio", credits: 10000, monthly_usd: 199, annual_usd_per_month: 166 }] as any;
const ENV = { STUDIO_ANIME_ENABLED: "true", HIGGSFIELD_API_KEY: "h", ANTHROPIC_API_KEY: "a" };
const SHOW = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const shonen = ANIME_GENRES[0];
const part = { want: "to deliver every package", flaw: "charges in without a plan", fear: "being too late", filter: "every problem is a race", voice: ["short", "loud", "never gives up"], samples: ["Out of my way!", "One more run."], poses: ["chain wrapped on fist"], never: ["leaves a friend behind"] };
const DIRECTOR = {
  title: "Lantern Courier", logline: "A courier with a chain of light delivers what the city's lantern spirits steal back.", world: "A rain-soaked harbour city where lanterns keep the night spirits away.",
  rules: ["Spirits cannot cross running water", "The chain only lights when Sora is honest"], tone: "Fast and earnest, with quiet ramen-shop breaks.", relationships: "Sora and Mika argue like siblings; Ren wants Sora's route.",
  banned: ["gore close-ups"], arc: ["Sora loses a package to a Wraith", "He learns the chain's rule", "Ren challenges him", "The Wraith's lantern is found", "The harbour goes dark", "Sora lights it again"],
  places: [{ name: "Mika's ramen street", describe: "Narrow wet street at dusk, red lanterns, noren curtains, a yellow taxi.", layout: "A 6 m street, shops on both sides 4 m tall, ramen shop on the left, vending machines on the right, a pole at the corner." },
    { name: "The harbour gate", describe: "Stone gate over black water, fog and cranes.", layout: "A 10 m stone arch over a quay, cranes 20 m behind, water in front." }],
  cast: [{ name: "Sora Ito", describe: "lean courier, white hair with one black streak, red scarf, yellow jacket, glowing blue chain on the right arm", personality: "never walks when he can run", role: "hero", ...part },
    { name: "Mika Tan", describe: "ramen cook, teal bob haircut, round glasses, fish hair clip, white apron over a navy shirt", personality: "feeds everyone, trusts no one", role: "friend", ...part, want: "keep the shop open" },
    { name: "Gojo", describe: "a tall man with a blindfold and white hair, very strong sorcerer", personality: "smug", role: "mentor", ...part }],
};

test("director: the series is cleaned into the bible; someone else's character is dropped from the proposed cast", () => {
  const made = seriesFrom(DIRECTOR, shonen, "a courier who fights lantern spirits", null, Date.parse("2026-12-15T10:00:00Z"))!;
  assert.equal(made.title, "Lantern Courier");
  const s = made.bible.anime!;
  assert.equal(s.genre, "shonen_action");
  assert.equal(s.places.length, 2);
  assert.match(s.places[0].layout, /6 m street/);
  assert.deepEqual(s.proposed.map((p) => p.name), ["Sora Ito", "Mika Tan"], "Gojo belongs to someone else");
  assert.equal(s.arc.length, 6);
  assert.equal(made.bible.places[0], "Mika's ramen street: Narrow wet street at dusk, red lanterns, noren curtains, a yellow taxi.");
  assert.equal(seriesFrom({ ...DIRECTOR, places: DIRECTOR.places.slice(0, 1) }, shonen, "x".repeat(20)), null, "one place is not a series");
  assert.equal(seriesFrom({ ...DIRECTOR, logline: "Naruto delivers packages" }, shonen, "x".repeat(20)), null);
});

test("director: writes the series once per ask, names the show, refuses a blocked idea before any model call", async () => {
  forgetSeries();
  const calls: any[] = [], updates: any[] = [];
  const fetch = async (_u: string, init: any) => { calls.push(JSON.parse(init.body)); return new Response(JSON.stringify({ model: "claude-sonnet-5-5", stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(DIRECTOR) }], usage: {} }), { status: 200 }); };
  const sb: any = { from: () => ({ update: (v: any) => { updates.push(v); const q: any = { eq: () => q, then: (r: any) => r({ error: null }) }; return q; } }) };
  const show: any = { id: SHOW, user_id: "u1", name: "New show 2026-12-15", look: "anime", cast: [], bible: null };
  const out = await writeSeries(sb, { env: ENV, fetch: fetch as any, log: () => undefined }, "u1", show, { genre: "shonen_action", idea: "a courier who fights lantern spirits at night" });
  assert.equal(out.name, "Lantern Courier");
  assert.equal(updates[0].name, "Lantern Courier");
  assert.equal(seriesOf(out)!.proposed.length, 2);
  assert.match(calls[0].system, /Shonen action/);
  assert.match(calls[0].system, /drawn blood are allowed/);
  await assert.rejects(writeSeries(sb, { env: ENV, fetch: fetch as any }, "u1", show, { genre: "shonen_action", idea: "Naruto becomes a courier in the city" }), /belongs to someone else/);
  await assert.rejects(writeSeries(sb, { env: ENV, fetch: fetch as any }, "u1", show, { genre: "mecha", idea: "a courier who fights spirits" }), /Pick a genre/);
  assert.equal(calls.length, 1, "refusals cost no model call");
});

test("a drawn character takes the part the director wrote for it", () => {
  const made = seriesFrom(DIRECTOR, shonen, "a courier who fights lantern spirits")!;
  const show: any = { id: SHOW, user_id: "u1", name: "Lantern Courier", look: "anime", bible: made.bible,
    cast: [{ id: "m1", name: "Sora Ito", describe: "x", asset_id: "a", drawn: true, added_at: "" }, { id: "m2", name: "Someone Else", describe: "y", asset_id: "b", drawn: false, added_at: "" }] };
  const f = fillParts(show);
  assert.deepEqual(f.bible!.characters.map((c) => c.id), ["m1"]);
  assert.equal(f.cast[0].personality, "never walks when he can run");
  assert.equal(f.cast[1].personality, undefined);
  assert.equal(fillParts(f), f, "nothing left to fill: the same show");
});

test("anime cast: priced as Cartoon's cast job, rated by Anime's rules, and the job joins the Anime show", async () => {
  const row = { id: SHOW, user_id: "u1", name: "Lantern Courier", look: "anime", studio: "anime", cast: [], bible: null };
  const sb: any = { from: () => { const q: any = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: row, error: null }) }; return q; } };
  const q = await quoteCast(sb, "u1", { studio: "anime", show_id: SHOW, name: "Ren", describe: "a rival courier with a long black coat and a scar over one eye, holding a bloody sword" }, PLANS, { admin: true, env: ENV });
  assert.equal(q.options.endpoint, CAST_ENDPOINT);
  assert.deepEqual(q.options.cartoon_cast, { studio: "anime", show_id: SHOW, look: "anime", name: "Ren", describe: "a rival courier with a long black coat and a scar over one eye, holding a bloody sword" });
  assert.ok(q.credits > 0);
  await assert.rejects(quoteAnimeCast(sb, "u1", { show_id: SHOW, name: "Levi Ackerman", describe: "a short soldier with two blades and a green cloak" }, PLANS, { admin: true, env: ENV }), /belongs to someone else/);
  await assert.rejects(quoteAnimeCast(sb, "u1", { show_id: SHOW, name: "Ren", describe: "a rival courier with a long black coat" }, PLANS, { admin: false, env: ENV }), /not open yet/);
  await assert.rejects(quoteAnimeCast(sb, "u1", { show_id: SHOW, name: "Ren", describe: "a rival courier with a long black coat" }, PLANS, { admin: true, env: { ...ENV, STUDIO_ANIME_ENABLED: "" } }), /not open yet/);
});

test("anime config: every episode option is shown with its price; Starter sees what needs Creator", () => {
  const c = animeConfig("starter", 0.01609);
  assert.deepEqual(c.genres.map((g) => g.id), ["shonen_action", "isekai", "slice_of_life", "romance_comedy"]);
  assert.equal(c.episodes.length, 12);
  const n3 = c.episodes.find((e) => e.mode === "narrated" && e.minutes === 3 && e.tier === "standard")!;
  assert.deepEqual([n3.credits, n3.ok, n3.needs], [2133, false, "creator"]);
  assert.equal(c.shorts.length, 12, "every short option is priced too");
  assert.deepEqual(c.languages.map((l) => l.id), ["ja", "en"]);
  assert.equal(c.default_language, "ja");
  assert.deepEqual(c.genres.map((g) => g.jp), ["少年バトル", "異世界", "日常", "ラブコメ"]);
  assert.ok(c.episodes.every((e) => !e.ok), "Starter sees every episode with the plan it needs, and makes shorts");
  assert.ok(animeConfig("studio", 0.01609).episodes.every((e) => e.ok));
});

test("anime voices: written in the genre's words, never as an animated comedy", () => {
  const w = animeVoiceWriter(ANIME_GENRES[3]);
  assert.match(w, /original anime series/);
  assert.match(w, /romance-comedy anime voice/);
  assert.doesNotMatch(w, /animated comedy|cartoon voice/);
});
