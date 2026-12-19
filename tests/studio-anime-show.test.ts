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
  assert.deepEqual(q.options.cartoon_cast, { studio: "anime", show_id: SHOW, look: "anime", name: "Ren", describe: "a rival courier with a long black coat and a scar over one eye, holding a bloody sword", pose_n: 0 });
  // the sheet and the lobby pose: $0.06, 8 credits at the Studio-annual floor (owner, Dec 19 2026: "8 credits, pose included")
  assert.equal(q.options.usd, 0.062); assert.equal(q.credits, 8, "still 8 credits with the cutout"); assert.equal(animeConfig("creator", 0.01609).character_credits, q.credits);
  await assert.rejects(quoteAnimeCast(sb, "u1", { show_id: SHOW, name: "Levi Ackerman", describe: "a short soldier with two blades and a green cloak" }, PLANS, { admin: true, env: ENV }), /belongs to someone else/);
  await assert.rejects(quoteAnimeCast(sb, "u1", { show_id: SHOW, name: "Ren", describe: "a rival courier with a long black coat" }, PLANS, { admin: false, env: ENV }), /not open yet/);
  await assert.rejects(quoteAnimeCast(sb, "u1", { show_id: SHOW, name: "Ren", describe: "a rival courier with a long black coat" }, PLANS, { admin: true, env: { ...ENV, STUDIO_ANIME_ENABLED: "" } }), /not open yet/);
});

test("anime config: every episode option is shown with its price; Starter sees what needs Creator", () => {
  const c = animeConfig("starter", 0.01609);
  assert.deepEqual(c.genres.map((g) => g.id), ["shonen_action", "isekai", "slice_of_life", "romance_comedy"]);
  assert.equal(c.episodes.length, 12);
  const n3 = c.episodes.find((e) => e.mode === "narrated" && e.minutes === 3 && e.tier === "standard")!;
  assert.deepEqual([n3.credits, n3.ok, n3.needs], [2189, false, "creator"]);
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

// ---------------------------------------------------------------------------------------------------
// Looks (SEKAI style-first, Dec 19 2026): docs/anime/SEKAI_UX_PLAN_2026-12-19.md
// ---------------------------------------------------------------------------------------------------
import { ANIME_STYLES, OWN_REFS_MAX, animeStyleOf, learnOwnStyle, presetStyle, stylesForPage } from "../src/studio-anime-styles.js";
import { screenAnimeText } from "../src/studio-anime.js";
import { styleForCast } from "../src/studio-anime-show.js";
import { runCastJob } from "../src/studio-cartoon.js";

test("looks: seven presets and the person's own; each says how it is drawn in 2D and names nobody's work", () => {
  const page = stylesForPage();
  assert.deepEqual(page.map((s) => s.id), ["sakuga", "ronin", "dark", "hero", "moonlit", "watercolor", "retro90s", "own"]);
  assert.deepEqual(page.map((s) => s.jp), ["作画バトル", "浪人シネマ", "闇バトル", "ヒーロー", "月夜", "水彩", "90年代", "自分のスタイル"]);
  assert.equal((page[7] as any).max, OWN_REFS_MAX);
  for (const s of ANIME_STYLES) {
    assert.match(s.bible, /^STYLE: /); assert.match(s.bible, /never 3D/); assert.ok(s.sheet.startsWith("Character sheet"), s.id); assert.ok(ANIME_GENRES.some((g) => g.id === s.genre), s.id);
    assert.equal(screenAnimeText(`${s.bible} ${s.sheet} ${s.frame}`), null, `${s.id} passes the screen`);
  }
  assert.equal(animeStyleOf("own"), null, "own is learned, never a preset"); assert.equal(animeStyleOf("ghibli"), null);
});

test("looks: the show keeps its look through a rewrite of the series; its cast is drawn in it", () => {
  const style = presetStyle(animeStyleOf("watercolor")!);
  const first = seriesFrom(DIRECTOR, shonen, "a courier who fights lantern spirits", { anime: { style } } as any)!;
  assert.equal(first.bible.anime!.style!.id, "watercolor");
  const again = seriesFrom(DIRECTOR, shonen, "a courier who fights lantern spirits", first.bible)!;
  assert.deepEqual(again.bible.anime!.style, style, "a rewrite keeps the look");
  const show: any = { id: SHOW, cast: [], bible: again.bible };
  assert.deepEqual(styleForCast(show), { style_sheet: style.sheet });
  const own: any = { id: SHOW, cast: [], bible: { anime: { style: { ...style, id: "own", refs: [{ id: "v", key: "u1/clip.mp4", kind: "video" }, { id: "p", key: "u1/look.jpg", kind: "image" }] } } } };
  assert.deepEqual(styleForCast(own), { style_sheet: style.sheet, style_ref_key: "u1/look.jpg" }, "drawn from the first picture");
  assert.deepEqual(styleForCast({ id: SHOW, cast: [], bible: null } as any), {}, "a show from before looks is drawn as before");
});

test("looks: the person's own look is learned once from their pictures (a clip by its poster), refused when not usable", async () => {
  const P = "11111111-1111-4111-8111-111111111111", V = "22222222-2222-4222-8222-222222222222", U = "33333333-3333-4333-8333-333333333333", A = "44444444-4444-4444-8444-444444444444";
  const rows = [{ id: P, object_key: "u1/look.jpg", status: "ready", kind: "image", probe: {} }, { id: V, object_key: "u1/clip.mp4", status: "ready", kind: "video", probe: { poster_key: "posters/clip.jpg" } },
    { id: U, object_key: "u1/up.jpg", status: "uploading", kind: "image", probe: {} }, { id: A, object_key: "u1/a.mp3", status: "ready", kind: "audio", probe: {} }];
  const signed: string[] = [];
  const sb: any = { from: () => { let r = [...rows]; const q: any = { select: () => q, eq: () => q, in: (_c: string, v: string[]) => { r = r.filter((x) => v.includes(x.id)); return q; }, then: (res: any) => res({ data: r, error: null }) }; return q; },
    storage: { from: (b: string) => ({ createSignedUrl: async (k: string) => { signed.push(`${b}/${k}`); return { data: { signedUrl: `https://s/${b}/${k}` } }; } }) } };
  const sent: any[] = [];
  const fetch: any = async (url: string, init: any) => { sent.push({ url, body: JSON.parse(init.body) }); return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ bible: "LINE ART: thin pale lines. COLOUR: muted slate blues and lantern orange. ".repeat(2), short: "thin pale lines, muted slate blues" }) } }], usage: { cost: 0.021 } }), { status: 200 }); };
  const l = await learnOwnStyle(sb, "u1", [P, V, P], { env: { FAL_KEY: "k" }, fetch });
  assert.deepEqual(signed, ["studio-uploads/u1/look.jpg", "studio-outputs/posters/clip.jpg"], "the picture, and the clip's poster frame");
  assert.equal(sent.length, 1); assert.equal(sent[0].body.messages[0].content.filter((c: any) => c.type === "image_url").length, 2);
  assert.match(sent[0].body.messages[0].content[0].text, /Never name a show, studio, franchise, artist or character/);
  assert.equal(l.id, "own"); assert.match(l.bible, /^STYLE \(the person's own reference\): LINE ART: thin pale lines/); assert.equal(l.short, "thin pale lines, muted slate blues");
  assert.match(l.sheet, /thin pale lines, muted slate blues/); assert.deepEqual(l.refs!.map((r) => r.kind), ["image", "video"]); assert.equal(l.usd, 0.021);
  await assert.rejects(learnOwnStyle(sb, "u1", [], { env: { FAL_KEY: "k" }, fetch }), /Drop in a picture/);
  await assert.rejects(learnOwnStyle(sb, "u1", [U], { env: { FAL_KEY: "k" }, fetch }), /still uploading/);
  await assert.rejects(learnOwnStyle(sb, "u1", [A], { env: { FAL_KEY: "k" }, fetch }), /missing or still uploading/, "a sound file is not a look");
  await assert.rejects(learnOwnStyle(sb, "u1", [P, V, U, A, "55555555-5555-4555-8555-555555555555"], { env: { FAL_KEY: "k" }, fetch }), /At most 4/);
  const vague: any = async () => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ bible: "nice", short: "" }) } }] }), { status: 200 });
  await assert.rejects(learnOwnStyle(sb, "u1", [P], { env: { FAL_KEY: "k" }, fetch: vague }), /could not be learned/);
});

test("looks: a cast member is drawn in the show's look; the person's own look is drawn from their picture", async () => {
  const submitted: Array<{ url: string; body: any }> = [];
  const fal: any = async (url: string, init: any) => {
    if (/queue\.fal\.run/.test(url) && init?.method === "POST") { submitted.push({ url, body: JSON.parse(init.body) }); const id = /birefnet/.test(url) ? "cut" : "r1"; return new Response(JSON.stringify({ request_id: id, status_url: `https://queue.fal.run/x/requests/${id}/status`, response_url: `https://queue.fal.run/x/requests/${id}` }), { status: 200 }); }
    if (/\/status/.test(url)) return new Response(JSON.stringify({ status: "COMPLETED" }), { status: 200 });
    if (/requests\/r1$/.test(url)) return new Response(JSON.stringify({ images: [{ url: "https://cdn/c.jpg" }] }), { status: 200 });
    if (/requests\/cut$/.test(url)) return new Response(JSON.stringify({ image: { url: "https://cdn/cut.png" } }), { status: 200 });
    if (url === "https://cdn/c.jpg") return new Response(Buffer.from("pic"), { status: 200 });
    if (url === "https://cdn/cut.png") return new Response(Buffer.from("png"), { status: 200 });
    throw new Error(`unexpected ${url}`);
  };
  const completed: any[] = [];
  const sb: any = { storage: { from: () => ({ upload: async () => ({ error: null }), createSignedUrl: async (k: string) => ({ data: { signedUrl: `https://s/${k}` } }) }) }, rpc: async (_n: string, a: any) => { completed.push(a.p_outputs); return { error: null }; },
    from: () => { const q: any = { select: () => q, eq: () => q, neq: () => q, maybeSingle: async () => ({ data: null, error: null }) }; return q; } };
  const run = (extra: any) => runCastJob(sb, { env: { FAL_KEY: "k" }, fetch: fal, sleep: async () => undefined, join: async (...a: any[]) => a[2], trim: async (b: Buffer) => Buffer.concat([b, Buffer.from("-trimmed")]) } as any,
    { id: "j", user_id: "u1", lease_token: "t", credits_reserved: 4, options: { cartoon_cast: { studio: "anime", show_id: SHOW, look: "anime", name: "Kai", describe: "a lean courier in a red scarf", ...extra } }, progress: {} },
    { renew: async () => undefined, fail: async (c: string) => { throw new Error(c); } });
  // each anime character is two pictures: the sheet, then its lobby pose from the sheet (studio-anime-pose.ts)
  assert.equal(await run({ style_sheet: ANIME_STYLES[5].sheet, pose_n: 2, style_frame: ANIME_STYLES[5].frame }), "done");
  assert.match(submitted[0].url, /seedream\/v5\.5\/text-to-image/); assert.match(submitted[0].body.prompt, /^Character sheet in painterly watercolor animation style[\s\S]*a lean courier in a red scarf/);
  assert.match(submitted[1].url, /seedream\/v5\.5\/edit/); assert.deepEqual(submitted[1].body.image_urls, ["https://s/u1/j/t/1.jpg"], "the pose is drawn from the sheet");
  assert.match(submitted[1].body.prompt, /Full body from head to feet, crouched low on one knee[\s\S]*Plain flat light grey background/); assert.match(submitted[1].body.prompt, /painterly watercolor/);
  // then cut out of its background (polish pass, Dec 19 2026: the figures stood in dark boxes) and trimmed to the figure
  assert.match(submitted[2].url, /birefnet\/v2/); assert.equal(submitted[2].body.image_url, "https://cdn/c.jpg"); assert.equal(submitted[2].body.output_format, "png");
  assert.deepEqual(completed[0].map((o: any) => [o.index, o.key, !!o.pose]), [[1, "u1/j/t/1.jpg", false], [2, "u1/j/t/2.png", true]], "the pose is the job's second picture, so the cast member keeps it");
  assert.equal(await run({ style_sheet: "Character sheet drawn exactly in this look: thin pale lines", style_ref_key: "u1/look.jpg" }), "done");
  assert.match(submitted[3].url, /seedream\/v5\.5\/edit/); assert.deepEqual(submitted[3].body.image_urls, ["https://s/u1/look.jpg"]); assert.match(submitted[3].body.prompt, /only its style[\s\S]*never its people/);
  assert.equal(await run({}), "done"); assert.match(submitted[6].body.prompt, /hand-drawn 2D Japanese anime style/, "a show from before looks is drawn as before");
});

test("lobby pose: a cutout that does not come back keeps the drawing as it came; ffmpeg trims a cutout to its figure", async () => {
  const { makePose, trimToFigure } = await import("../src/studio-anime-pose.js");
  const kept: string[] = [];
  const sb: any = { storage: { from: () => ({ upload: async (k: string) => { kept.push(k); return { error: null }; } }) } };
  const fal: any = async (url: string, init: any) => {
    if (init?.method === "POST") return /birefnet/.test(url) ? new Response("{}", { status: 500 }) : new Response(JSON.stringify({ request_id: "r1", status_url: "https://queue.fal.run/x/requests/r1/status", response_url: "https://queue.fal.run/x/requests/r1" }), { status: 200 });
    if (/\/status/.test(url)) return new Response(JSON.stringify({ status: "COMPLETED" }), { status: 200 });
    if (/requests\/r1$/.test(url)) return new Response(JSON.stringify({ images: [{ url: "https://cdn/c.jpg" }] }), { status: 200 });
    return new Response(Buffer.from("pic"), { status: 200 });
  };
  const r = await makePose(sb, { env: { FAL_KEY: "k" }, fetch: fal, sleep: async () => undefined }, { sheetUrl: "https://s/sheet.jpg", n: 0, key: "u1/poses/s/m1" });
  assert.deepEqual(r, { key: "u1/poses/s/m1.jpg", cutout: false }); assert.deepEqual(kept, ["u1/poses/s/m1.jpg"]);
  assert.equal(await trimToFigure(Buffer.from("not a png")), null, "a file ffmpeg cannot read is used untrimmed");
});
