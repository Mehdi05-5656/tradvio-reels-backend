// Brand Studio (docs/ad-studio/BUILD.md): switches, prices from the proofs' measured costs, the screen, the director's
// rules and the checks on its answer for both formats, the cold read and its one rewrite, storyboard edits, the order
// that makes a film (the worker's contract), and a film's state read from its job. No model, engine or database is called.
import test from "node:test";
import assert from "node:assert/strict";
import { adDirectionFrom, bigActing, emptiedPlace, litProduct, HUSH_NOTE, wholeWords, AD_LIMITS as LIMITS_FOR_LOOK, adFilmCredits, adFilmUsd, adFormatOpen, opensProduct, productNotes, productInStartView, unseenAtStart, SIGHT_NOTE, fakedEffect, slowRun, adGuideOn, adGuideRes, adGuideTakes, adTakeUsd, adTakeCredits, offSides, SIDES_NOTE, SIDE_ARC, adSidesWords, adGuided, adPathFrom, dullPath, PATH_LIMITS, adOutlineFrom, adPrices, adReadPasses, adSchema, adScreenOnly, adstudioEnabled, adstudioOpen, AD_WRITER, claimNotes, editAdOutline, forgetAdBriefs, screenAdText, writeAdFilm,
  type AdBrief } from "../src/studio-adstudio.js";
import { adTierAllowed, adstudioConfig, filmGuided, filmTakes, hushAt, BRAND_LIMITS, brandFilmInput, brandFilmsOf, factsLine, narratorOf, quoteBrandFilm } from "../src/studio-adstudio-routes.js";
import { CAST } from "../src/studio-cast.js";
import { creditValueFloor } from "../src/studio-pricing.js";
import { PLANS } from "../src/studio.js";

const BRAND = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", FILM = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", PROD = "cccccccc-cccc-4ccc-8ccc-cccccccccccc", LOGO = "dddddddd-dddd-4ddd-8ddd-dddddddddddd", FACE = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const ENV = { STUDIO_ADSTUDIO_ENABLED: "true", HIGGSFIELD_API_KEY: "h", ANTHROPIC_API_KEY: "a", STUDIO_ANIME_DIRECTOR: "claude" };
const floor = creditValueFloor(PLANS as any), presenter = CAST[0];
const brief = (o: Partial<AdBrief> = {}): AdBrief => ({ format: "launch_film", seconds: 30, shape: "9:16", look: "handheld", voice_over: true, brand: { name: "Northside", line: "Warm till the last mile." }, idea: "A dawn run to the lake with the bottle",
  people: [{ id: presenter.id, name: presenter.name, describe: presenter.look }], products: [{ id: PROD, name: "the green bottle", facts: "drinkware; colour: forest green; label reads: an orange circle" }], ...o });
const shot = (seconds: number, extra: any = {}) => ({ seconds, camera: "mid", cast: [presenter.id], products: [PROD], action: "She runs the trail with the green bottle", narration: "", ...extra });
const LOOK = "a matte forest-green steel bottle, a straight cylinder with a flat cream lid and a small cream label with one orange circle; the length of her forearm";
const LAUNCH = { title: "First Light", logline: "A dawn run ends with hot coffee.", plot: { hook: "Coffee pours at dawn", build: "She runs", turn: "The sun clears the hills", payoff: "The bottle on the post" }, products: [{ id: PROD, look: LOOK }, { id: "other", look: "ignored: not in the brief" }],
  places: [{ id: "porch", name: "the porch", describe: "a cabin porch before sunrise" }, { id: "pier", name: "the pier", describe: "a wooden pier on a lake at sunrise" }, { id: "unused", name: "unused", describe: "dropped: no scene is here" }],
  scenes: [{ place_id: "porch", summary: "she fills it", shots: [shot(3, { camera: "close", cast: [], action: "Morning light slides across the green bottle on the rail", narration: "Some mornings start before the sun." }), shot(5), shot(4, { products: [], cast: [presenter.id, "nobody"] })] },
    { place_id: "pier", summary: "the payoff", shots: [shot(6), shot(4, { products: [] }), shot(3), shot(5, { camera: "close", cast: [], action: "The green bottle stands on the post, label to the camera", narration: "We'll keep the coffee hot." })] }],
  titles: { open: "First light", end_line: "" } };
const SET = { ground: { size: [60, 60] }, light: "day", parts: [{ kind: "block", label: "pier", at: [0, 0, -7], size: [2.2, 0.6, 14] }, { kind: "pole", label: "end post", at: [1, 0, -13.6], size: [0.15, 1.5, 0.15] }, { kind: "cylinder", label: "product", at: [1, 1.5, -13.6], size: [0.08, 0.26, 0.08], color: "#2f6b4f" }, { kind: "water", label: "lake", at: [0, 0, -30], size: [200, 0.05, 200] }],
  people: [{ id: presenter.id, name: presenter.name, color: "#f08a24", at: [0, -1] }], cameras: [{ id: "start", name: "Low over the water", pos: [-1, 0.5, -19], look: [1, 1.6, -13.6], fov: 50 }, { id: "end", name: "Medium on her", pos: [3, 1.7, -12.4], look: [0.7, 1.8, -13.4], fov: 50 }] };
const ONE = { title: "The Catch", logline: "One move to the bottle.", plot: { hook: "low over the water", build: "the pier", turn: "the label", payoff: "she lifts it" }, products: [{ id: PROD, look: LOOK }], places: [{ id: "pier", name: "the pier", describe: "a wooden pier on a lake at sunrise", set: SET }],
  scenes: [{ place_id: "pier", summary: "the shot", shots: [shot(2.4, { camera: "wide", cast: [], action: "fast low flight over the lake toward the green bottle on the end post" }), shot(4.2, { camera: "close", cast: [], action: "the camera rises to the lid and circles the green bottle at label height" }), shot(3.4, { action: "the camera swings wide as she jogs up and lifts the green bottle" })] }],
  titles: { open: "", end_line: "Warm till the last mile." }, one_take: { end_people: [{ id: presenter.id, at: [0.55, -13.4], yaw: 1.2 }, { id: "ghost", at: [0, 0] }] } };
// the scene as the director imagines it before the beats (guided films)
const DIR = { lead: "product", where: "the last post of a wooden pier on a mountain lake, ten minutes after sunrise, nobody on it yet", around: "Empty on purpose: mist lifting off the water, two ducks drifting past the pier, pines on the far shore, a rowing boat tied to the third post",
  sounds: ["water lapping against the pier's posts", "her running steps on the planks", "a duck taking off from the water"], acting: "She slows the last three steps, one long breath out through the nose, her shoulders come down as her hand closes round the bottle",
  filled: ["At sunrise, not midday: low light behind the bottle"], hush: { beat: 0, seen: "" }, extras: [], bed: "quiet mountain lake at dawn, water lapping on wooden posts, a duck taking off, light wind" };

test("switches: off by default, admins while only ENABLED, everyone with OPEN; needs the engine and the writer keys", () => {
  assert.equal(adstudioEnabled({}), false); assert.equal(adstudioEnabled({ STUDIO_ADSTUDIO_ENABLED: "true" }), false, "no keys: not on");
  assert.equal(adstudioEnabled(ENV), true); assert.equal(adstudioOpen(ENV), false); assert.equal(adstudioOpen({ ...ENV, STUDIO_ADSTUDIO_OPEN: "open" }), true);
});

test("prices: from the proofs' measured rates, at the 50 % floor; Best is the same take finished at 1080p", () => {
  // (Dec 18 2026: the director may answer three times, $0.35 a storyboard; a guided take's sound is made from its picture, $0.015 a second)
  const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 0.006, `${a} vs ${b}`);
  near(adFilmUsd("one_take", "standard", 10), 1.308); near(adFilmUsd("one_take", "best", 10), 3.206); near(adFilmUsd("launch_film", "standard", 30), 3.416); near(adFilmUsd("launch_film", "best", 45), 13.445);
  // proof B measured $2.43 for this film without the director: the price must cover it with room
  assert.ok(adFilmUsd("launch_film", "standard", 30) > 2.43 + 0.25);
  for (const [f, t, s] of [["one_take", "standard", 10], ["one_take", "best", 15], ["launch_film", "standard", 30], ["launch_film", "best", 45]] as const) {
    const credits = adFilmCredits(f, t, s, floor), margin = 1 - adFilmUsd(f, t, s) / (credits * floor);
    assert.ok(margin >= 0.5 && margin < 0.51, `${f} ${t} ${s}: margin ${margin}`);
  }
  const p: any = adPrices(floor);
  assert.deepEqual(Object.keys(p), ["one_take", "launch_film"]); assert.deepEqual(Object.keys(p.one_take), ["10", "15"]); assert.deepEqual(Object.keys(p.launch_film), ["30", "45"]);
  assert.ok(p.one_take[10].standard < 1000 / 5, "a Starter plan (1,000 credits) makes at least five 10 s one-takes");
  assert.deepEqual(adTierAllowed("starter" as any, "standard"), { ok: true }); assert.ok("needs" in adTierAllowed("starter" as any, "best")); assert.deepEqual(adTierAllowed("creator" as any, "best"), { ok: true });
});

test("screen: only this brand, made-up adults, nothing harmful; claims are noted beside the storyboard, never a block", () => {
  assert.equal(screenAdText("A dawn run to the lake with our bottle", "Northside"), null);
  assert.match(screenAdText("Just like the Nike ads", "Northside")!, /your own brand only/);
  assert.equal(screenAdText("A Stanley of our own", "Stanley"), null, "the person's own brand name is theirs");
  assert.equal(screenAdText("pineapple juice in the sun", "Sunjar"), null, "a brand name inside another word is not that brand");
  assert.match(screenAdText("a kid opens the box", "Northside")!, /children/); assert.match(screenAdText("a celebrity holds it", "Northside")!, /made-up presenters/); assert.match(screenAdText("he pulls a gun", "Northside")!, /not something/);
  assert.equal(claimNotes("She runs to the lake.").length, 0);
  assert.equal(claimNotes("Before and after: guaranteed results. I tried it and it changed my life.").length, 3);
});

test("the director's rules: one shot or a four-beat story, the product by the second shot and last, nothing written in the picture", () => {
  const one = AD_WRITER(brief({ format: "one_take", seconds: 10, shape: "16:9", look: "fpv", voice_over: false })), film = AD_WRITER(brief());
  assert.match(one, /ONE continuous shot with no cuts/); assert.match(one, /add up to exactly 10/); assert.match(one, /"start" and "end"/); assert.match(one, /labelled exactly "product"/); assert.match(one, /NO VOICE/); assert.match(one, /wide 16:9/);
  assert.match(film, /PLOT first/); assert.match(film, /adding up to exactly 30/); assert.match(film, /upright 9:16/); assert.match(film, /VOICE-OVER/); assert.match(film, /6 to 9 shots/);
  for (const w of [one, film]) { assert.match(w, /NO WORDS IN THE PICTURE/); assert.match(w, /SIZE against a person/); assert.match(w, /never say they bought it/); assert.match(w, /first 2 seconds/); assert.doesNotMatch(w, /anime|hand-drawn/i); }
  const s1: any = adSchema("one_take"), s2: any = adSchema("launch_film");
  assert.ok(s1.required.includes("one_take")); assert.ok(s1.properties.places.items.required.includes("set")); assert.ok(!s2.required.includes("one_take")); assert.equal(s2.properties.places.items.properties.set, undefined);
});

test("launch film: the answer is checked against the brief (who, what, how long, the product early and last, what a voice can say)", () => {
  const o = adOutlineFrom(LAUNCH, brief());
  assert.equal(o.seconds, 30); assert.equal(o.scenes.length, 2); assert.deepEqual(o.places.map((p) => p.id), ["porch", "pier"], "a place no scene uses is dropped");
  assert.deepEqual(o.scenes[0].shots[2].cast, [presenter.id], "someone who is not in the brief is not in the film"); assert.deepEqual(o.products, [{ id: PROD, look: LOOK }]);
  assert.equal(o.titles.end_line, "Warm till the last mile.", "no closing line written: the brand's own line"); assert.equal(o.one_take, undefined); assert.deepEqual(o.scenes.flatMap((s) => s.shots.map((x) => x.id)), ["s1", "s2", "s3", "s4", "s5", "s6", "s7"]);
  const bad = (change: (x: any) => void, re: RegExp) => { const x = JSON.parse(JSON.stringify(LAUNCH)); change(x); assert.throws(() => adOutlineFrom(x, brief()), re); };
  bad((x) => { x.scenes[1].shots[0].seconds = 14; }, /add up to 38 s, not 30 s/);
  bad((x) => { x.scenes[0].shots[0].products = []; x.scenes[0].shots[1].products = []; }, /by the second shot/);
  bad((x) => { x.scenes[1].shots[3].products = []; }, /last shot must be the product's payoff/);
  bad((x) => { x.scenes[0].shots[0].narration = "This is far too many words for a narrator to say in three short seconds of film."; }, /too long for its 3 s shot/);
  bad((x) => { x.products = [{ id: PROD, look: "green" }]; }, /`look` a painter can paint/);
  bad((x) => { x.scenes[0].place_id = "moon"; }, /not in `places`/);
  bad((x) => { x.scenes[1].shots[1].action = "A child hands her a Nike bag"; }, /broke a rule/);
  const quiet = adOutlineFrom(LAUNCH, brief({ voice_over: false })); assert.ok(quiet.scenes.every((s) => s.shots.every((x) => x.narration === "")), "no voice-over: nothing is said");
  const off = JSON.parse(JSON.stringify(LAUNCH)); off.scenes[1].shots[3].seconds = 4.6; // 29.6 s: inside the tolerance, the last shot takes the difference
  assert.equal(adOutlineFrom(off, brief()).scenes[1].shots[3].seconds, 5);
});

test("one-take: one scene of 3 to 5 beats, a 3D layout with a start and an end camera and the product in it, where people end up", () => {
  const b = brief({ format: "one_take", seconds: 10, shape: "16:9", look: "fpv", voice_over: false }), o = adOutlineFrom(ONE, b);
  assert.equal(o.seconds, 10); assert.equal(o.scenes.length, 1); assert.equal(o.scenes[0].shots.length, 3);
  assert.deepEqual(o.one_take, { place_id: "pier", start_camera: "start", end_camera: "end", end_people: [{ id: presenter.id, at: [0.55, -13.4], yaw: 1.2 }] });
  assert.equal(o.places[0].set.cameras.length, 2);
  const bad = (change: (x: any) => void, re: RegExp) => { const x = JSON.parse(JSON.stringify(ONE)); change(x); assert.throws(() => adOutlineFrom(x, b), re); };
  bad((x) => { delete x.places[0].set; }, /3D layout is not usable/);
  bad((x) => { x.places[0].set.cameras[1].id = "side"; }, /"start" and "end"/);
  bad((x) => { x.places[0].set.parts[2].label = "flask"; }, /labelled "product"/);
  bad((x) => { x.places.push({ id: "shore", name: "shore", describe: "the shore" }); x.scenes.push({ place_id: "shore", summary: "x", shots: [shot(1)] }); x.scenes[0].shots[2].seconds = 2.4; }, /one scene in one place/);
});

test("the cold read: a stranger reads only the screen; a storyboard they cannot follow is written again once and the better kept", async () => {
  forgetAdBriefs();
  assert.match(adScreenOnly(adOutlineFrom(LAUNCH, brief())), /^Shot 1 \(3 s\): Morning light slides across the green bottle on the rail \| narrator: "Some mornings start before the sun\."/);
  assert.equal(adReadPasses({ score: 8, clear: true, product_shown: true, payoff_shown: true, sells: "", confusing: [] }), true); assert.equal(adReadPasses({ score: 9, clear: true, product_shown: false, payoff_shown: true, sells: "", confusing: [] }), false);
  const claude = (o: unknown) => new Response(JSON.stringify({ model: "m", stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(o) }], usage: {} }), { status: 200 });
  const second = JSON.parse(JSON.stringify(LAUNCH)); second.title = "First Light, again";
  const answers = [LAUNCH, { sells: "unclear", clear: false, product_shown: true, payoff_shown: true, confusing: ["Shot 3: why is she running"], score: 5 }, second, { sells: "a bottle that keeps coffee hot", clear: true, product_shown: true, payoff_shown: true, confusing: [], score: 8 }];
  const asked: string[] = [];
  const fetch = async (_u: string, init: any) => { asked.push(JSON.parse(init.body).messages.at(-1).content); return claude(answers.shift()); };
  const o = await writeAdFilm({ env: ENV, fetch: fetch as any, log: () => undefined }, "u1", brief());
  assert.equal(o.title, "First Light, again"); assert.deepEqual(o.read, { score: 8, clear: true, product_shown: true, payoff_shown: true, sells: "a bottle that keeps coffee hot", confusing: [], rewritten: true });
  assert.equal(asked.length, 4); assert.match(asked[0], /The brand: Northside\. Its line: "Warm till the last mile\."/); assert.match(asked[0], new RegExp(`id "${PROD}", the green bottle`)); assert.match(asked[2], /could not tell what the product is/); assert.match(asked[1], /^Shot 1/);
  // another brand named as a STYLE is the style itself (owner, Dec 18 2026); showing it is still refused before any model
  await assert.rejects(writeAdFilm({ env: ENV, fetch: (async () => claude({})) as any, log: () => undefined }, "u1", brief({ idea: "she drinks it next to a Nike shoe" })), (e: any) => e.code === "brand_refused" && e.status === 422, "refused before any model is asked");
  // an answer that is not usable twice: the person is told, nothing is kept
  forgetAdBriefs();
  await assert.rejects(writeAdFilm({ env: ENV, fetch: (async () => claude({ title: "x" })) as any, log: () => undefined }, "u2", brief()), (e: any) => e.code === "brand_film_failed" && e.status === 502);
});

test("storyboard edits are free: a shot's action or line, the titles; lengths and people stay; a line too long to say is refused", () => {
  const o = adOutlineFrom(LAUNCH, brief());
  const e = editAdOutline(o, { title: "Dawn", shots: [{ id: "s2", action: "She laces her shoes on the porch steps" }, { id: "s7", narration: "Still hot." }, { id: "nope", action: "ignored" }], titles: { end_line: "Hot till you get there." } }, "Northside");
  assert.equal(e.title, "Dawn"); assert.equal(e.scenes[0].shots[1].action, "She laces her shoes on the porch steps"); assert.equal(e.scenes[1].shots[3].narration, "Still hot."); assert.equal(e.titles.end_line, "Hot till you get there."); assert.equal(e.titles.open, "First light");
  assert.equal(e.scenes[0].shots[1].seconds, 5); assert.equal(e.seconds, 30);
  assert.throws(() => editAdOutline(o, { shots: [{ id: "s1", narration: "one two three four five six seven eight nine ten eleven twelve" }] }), (x: any) => x.code === "brand_edit" && /fewer words/.test(x.message));
  assert.throws(() => editAdOutline(o, { titles: { end_line: "Better than Yeti" } }, "Northside"), (x: any) => x.code === "brand_refused");
  assert.deepEqual(editAdOutline(o, { titles: { end_line: "Guaranteed hot." } }, "Northside").notes, ["Guarantees, rankings and earnings claims need proof you can show."]);
});

// ---------------------------------------------------------------------------------------------------
function db(o: { film?: any; jobs?: any[]; brand?: any; assets?: any[]; specs?: any } = {}) {
  const updates: any[] = [];
  const tables: Record<string, any[]> = { studio_brands: [o.brand ?? brandRow()], studio_brand_films: [o.film].filter(Boolean), studio_jobs: o.jobs ?? [], studio_customers: [{ plan_id: "creator", status: "active" }],
    studio_assets: [{ id: PROD, object_key: "u1/bottle.png", status: "ready", kind: "image", ...(o.specs ? { probe: { specs: o.specs } } : {}) }, { id: LOGO, object_key: "u1/logo.png", status: "ready", kind: "image" }, { id: FACE, object_key: "u1/face.png", status: "ready", kind: "image" }, ...(o.assets ?? [])] };
  const sb: any = { storage: { from: (b: string) => ({ createSignedUrl: async (k: string) => ({ data: { signedUrl: `https://s/${b}/${k}` } }) }) },
    from: (t: string) => { let rows = [...(tables[t] ?? [])]; const q: any = {
      select: () => q, eq: (c: string, v: any) => { if (c.includes("->")) { const [, a, b] = c.split(/->>?/); rows = rows.filter((r) => r.options?.[a]?.[b] === v); } else if (c !== "user_id") rows = rows.filter((r) => r[c] === undefined || r[c] === v); return q; },
      neq: () => q, in: (c: string, v: any[]) => { rows = rows.filter((r) => r[c] === undefined || v.includes(r[c])); return q; }, order: () => q, limit: () => q,
      maybeSingle: async () => ({ data: rows[0] ?? null, error: null }), then: (res: any) => res({ data: rows, error: null }),
      update: (v: any) => { updates.push({ t, v }); const w: any = { eq: () => w, in: () => w, then: (res: any) => res({ error: null }) }; return w; } }; return q; } };
  return { sb, updates };
}
const brandRow = (extra: any = {}) => ({ id: BRAND, user_id: "u1", name: "Northside", line: "Warm till the last mile.", colors: ["#2f6b4f", "nope"], logo_asset_id: LOGO, products: [{ asset_id: PROD, name: "the green bottle" }],
  presenters: [{ id: presenter.id, asset_id: FACE, name: presenter.name, cast_id: presenter.id }], voice_id: null, state: "live", created_at: "c", updated_at: "u", ...extra });
const filmRow = (extra: any = {}) => ({ id: FILM, brand_id: BRAND, user_id: "u1", format: "one_take", title: "The Catch", brief: "b", seconds: 10, aspect: "16:9", tier: "standard", look: "fpv", voice_over: false, music: true, ai_label: false,
  outline: adOutlineFrom(ONE, brief({ format: "one_take", seconds: 10, shape: "16:9", look: "fpv", voice_over: false })), state: "outline", credits_quoted: 151, credits_charged: null, created_at: "c", updated_at: "u", ...extra });

test("specs at film time: the worker's description carries them within its 1,200 characters, most important first, and the layout's product takes the real size (on a copy)", async () => {
  const specs = { size: { h: 21.5, w: 7.2, unit: "cm" }, inside: "hot coffee, dark brown", opens: "twist cap", label: "NORTHSIDE", never: "shown with a straw", notes: "x ".repeat(700).trim() };
  const film = filmRow(), before = JSON.stringify(film.outline);
  const { sb } = db({ film, specs });
  const f: any = (await quoteBrandFilm(sb, "u1", { brand_id: BRAND, film_id: FILM }, PLANS as any, { admin: true, env: ENV, plan: "starter" as any })).options.brand_film;
  const look: string = f.products[0].look;
  assert.ok(look.length <= 1200, `the worker keeps 1,200 characters: ${look.length}`); assert.match(look, /^a matte forest-green steel bottle/); assert.match(look, /real size: 21\.5 cm tall, 7\.2 cm wide \(in an adult's hand: [^)]*\); inside, and how it looks when it comes out: hot coffee/);
  assert.match(look, /never show: shown with a straw/, "the important fields all fit; only the free notes give way");
  const part = f.one_take.end_set.parts.find((x: any) => /product/i.test(x.label)); assert.deepEqual(part.size, [0.072, 0.215, 0.072]);
  assert.equal(JSON.stringify(film.outline), before, "the stored storyboard is not changed");
  // a size the check doubted and the person has not confirmed: not used
  const { sb: sb2 } = db({ film: filmRow(), specs: { ...specs, check: { at: "t", issues: [{ field: "size", problem: "far off" }] } } });
  const g: any = (await quoteBrandFilm(sb2, "u1", { brand_id: BRAND, film_id: FILM }, PLANS as any, { admin: true, env: ENV, plan: "starter" as any })).options.brand_film;
  assert.doesNotMatch(g.products[0].look, /real size/); assert.notDeepEqual(g.one_take.end_set.parts.find((x: any) => /product/i.test(x.label)).size, [0.072, 0.215, 0.072]);
});

test("order: the worker gets the contract (photos, the storyboard, the layout as it stands at the end, the titles); tool kage_motion; priced", async () => {
  const { sb } = db({ film: filmRow() });
  const q = await quoteBrandFilm(sb, "u1", { brand_id: BRAND, film_id: FILM }, PLANS as any, { admin: true, env: ENV, plan: "starter" as any });
  assert.equal(q.tool, "kage_motion"); assert.equal(q.credits, adFilmCredits("one_take", "standard", 10, floor)); assert.equal(q.options.usd, 1.31); assert.match(q.summary, /Northside: One-take product shot, 10 s · standard · not charged if it cannot be made/);
  const f: any = q.options.brand_film;
  assert.equal(f.format, "one_take"); assert.equal(f.shape, "16:9"); assert.equal(f.look, "fpv"); assert.deepEqual(f.brand, { name: "Northside", line: "Warm till the last mile.", colors: ["#2f6b4f"], logo_key: "u1/logo.png" });
  assert.deepEqual(f.products, [{ id: PROD, name: "the green bottle", look: LOOK, photo_key: "u1/bottle.png" }]); assert.deepEqual(f.cast, [{ id: presenter.id, name: presenter.name, describe: presenter.look, photo_key: "u1/face.png" }]);
  assert.equal(f.one_take.start_camera, "start"); assert.equal(f.one_take.end_camera, "end"); assert.deepEqual(f.one_take.end_set.people[0].at, [0.55, -13.4], "at the end she stands at the post"); assert.deepEqual(f.places[0].set.people[0].at, [0, -1], "at the start she is at the shore");
  assert.deepEqual(f.titles, { logo: false, ai_label: false }, "no text on the film unless the person asked for it (owner, Dec 17 2026)");
  const worded = filmRow({ ai_label: true }); worded.outline = editAdOutline(worded.outline, { titles: { show: true } }, "Northside");
  assert.deepEqual((await quoteBrandFilm(db({ film: worded }).sb, "u1", { brand_id: BRAND, film_id: FILM }, PLANS as any, { admin: true, env: ENV, plan: "starter" as any })).options.brand_film.titles, { end_line: "Warm till the last mile.", logo: true, ai_label: true }, "asked for: the closing line, the logo, the label");
  assert.equal(editAdOutline(worded.outline, { titles: { show: false } }, "Northside").titles.show, undefined); assert.equal(editAdOutline(worded.outline, { title: "Dawn" }, "Northside").titles.show, true, "an edit of something else keeps the choice"); assert.deepEqual(f.voice, { narrator: null }, "no voice-over was asked"); assert.equal(f.music, true);
  assert.deepEqual(f.scenes[0].shots[0].products, [PROD]); assert.equal(f.scenes[0].shots.reduce((a: number, x: any) => a + x.seconds, 0), 10);
});

test("order: refused before any charge when closed, made, being made, a tier the plan does not make, or a picture is gone", async () => {
  const refuse = async (p: Promise<any>, code: string, status: number) => assert.rejects(p, (e: any) => e.code === code && e.status === status, code);
  await refuse(quoteBrandFilm(db({ film: filmRow() }).sb, "u1", { brand_id: BRAND, film_id: FILM }, PLANS as any, { admin: false, env: ENV, plan: "creator" as any }), "brand_unknown", 404);
  await refuse(quoteBrandFilm(db({ film: filmRow() }).sb, "u1", { brand_id: BRAND, film_id: FILM }, PLANS as any, { admin: true, env: {}, plan: "creator" as any }), "brand_unknown", 404);
  await refuse(quoteBrandFilm(db({ film: filmRow({ state: "ready" }) }).sb, "u1", { brand_id: BRAND, film_id: FILM }, PLANS as any, { admin: true, env: ENV, plan: "creator" as any }), "film_made", 409);
  await refuse(quoteBrandFilm(db({ film: filmRow(), jobs: [{ id: "j1", status: "running", options: { brand_film: { brand_id: BRAND, film_id: FILM } } }] }).sb, "u1", { brand_id: BRAND, film_id: FILM }, PLANS as any, { admin: true, env: ENV, plan: "creator" as any }), "film_making", 409);
  await refuse(quoteBrandFilm(db({ film: filmRow({ tier: "best" }) }).sb, "u1", { brand_id: BRAND, film_id: FILM }, PLANS as any, { admin: true, env: ENV, plan: "starter" as any }), "film_plan", 403);
  await refuse(quoteBrandFilm(db({ film: filmRow(), brand: brandRow({ products: [] }) }).sb, "u1", { brand_id: BRAND, film_id: FILM }, PLANS as any, { admin: true, env: ENV, plan: "creator" as any }), "brand_picture_gone", 400);
  await refuse(quoteBrandFilm(db({ film: filmRow() }).sb, "u1", { brand_id: "nope", film_id: FILM }, PLANS as any, { admin: true, env: ENV, plan: "creator" as any }), "brand_unknown", 404);
  const open = await quoteBrandFilm(db({ film: filmRow({ tier: "best" }) }).sb, "u1", { brand_id: BRAND, film_id: FILM }, PLANS as any, { admin: false, env: { ...ENV, STUDIO_ADSTUDIO_OPEN: "true" }, plan: "creator" as any });
  assert.equal(open.credits, adFilmCredits("one_take", "best", 10, floor));
});

test("a film's state is read from its job; the narrator is the presenter's own voice; the page never gets the layout's numbers", async () => {
  const out = [{ kind: "video", key: "u1/j/1.mp4", poster_key: "u1/j/1.jpg", duration: 10, width: 1920, height: 1080 }];
  const made = await brandFilmsOf(db({ film: filmRow(), jobs: [{ id: "j1", status: "done", credits_charged: 151, outputs: out, options: { brand_film: { brand_id: BRAND, film_id: FILM } } }] }).sb, "u1", brandRow() as any);
  assert.equal(made[0].state, "ready"); assert.equal(made[0].film!.url, "https://s/studio-outputs/u1/j/1.mp4"); assert.equal(made[0].subtitles, null); assert.equal((made[0].outline.places[0] as any).set, undefined); assert.equal((made[0].outline.places[0] as any).layout, true);
  const making = await brandFilmsOf(db({ film: filmRow(), jobs: [{ id: "j2", status: "running", progress: { note: "Filming 1 of 1" }, options: { brand_film: { brand_id: BRAND, film_id: FILM } } }] }).sb, "u1", brandRow() as any);
  assert.equal(making[0].state, "making"); assert.equal(making[0].job!.note, "Filming 1 of 1");
  const failed = await brandFilmsOf(db({ film: filmRow(), jobs: [{ id: "j3", status: "failed", options: { brand_film: { brand_id: BRAND, film_id: FILM } } }] }).sb, "u1", brandRow() as any);
  assert.equal(failed[0].state, "failed"); assert.match(failed[0].job!.error!, /Nothing was charged/);
  assert.equal(narratorOf(brandRow() as any, {}), presenter.voice.id); assert.equal(narratorOf(brandRow({ presenters: [], voice_id: "own" }) as any, { STUDIO_ADSTUDIO_VOICE_ID: "house" }), "own"); assert.equal(narratorOf(brandRow({ presenters: [] }) as any, { STUDIO_ADSTUDIO_VOICE_ID: "house" }), "house"); assert.equal(narratorOf(brandRow({ presenters: [] }) as any, {}), null);
  const { sb } = db({ film: filmRow({ voice_over: true }) });
  assert.deepEqual((await brandFilmInput(sb, "u1", brandRow() as any, filmRow({ voice_over: true }) as any, {})).voice, { narrator: presenter.voice.id });
  assert.match(factsLine({ id: PROD, name: "bottle", probe: { product: { name: "the green bottle", category: "drinkware", colour: "forest green", label_text: "an orange circle" } } }), /colour: forest green; label reads: an orange circle/);
  const c: any = adstudioConfig(floor, { admin: false, env: {} });
  assert.deepEqual(c.formats.map((f: any) => f.id), ["one_take", "launch_film"]); assert.deepEqual(c.shapes, ["9:16", "16:9"]); assert.equal(c.voice, false); assert.ok(c.cast.every((x: any) => x.image), "only presenters with a picture are offered"); assert.ok(!JSON.stringify(c).includes(presenter.look), "the look recipe never reaches the page");
});

test("a product's description is never cut inside a word: it ends at a whole sentence, else at a whole word (live check Dec 16 2026)", () => {
  const long = "Bloom Sparkling Energy Juicy Orange is a slim cylindrical aluminium can, about the length of her hand. " + "Its body is a soft lilac purple with a satin finish and a silver lid. ".repeat(12) + "The front label has a bold wordmark against";
  const cut = wholeWords(long, LIMITS_FOR_LOOK.look);
  assert.ok(cut.length <= LIMITS_FOR_LOOK.look && cut.endsWith("."), "it ends at the last whole sentence that fits");
  assert.ok(long.startsWith(cut));
  assert.equal(wholeWords("a short look", 600), "a short look");
  const oneSentence = wholeWords("word ".repeat(200).trim(), 99); assert.ok(oneSentence.length <= 99 && !oneSentence.endsWith(" ") && oneSentence.split(" ").every((w) => w === "word"), "no full stop to end on: whole words");
  assert.match(AD_WRITER({ format: "launch_film", seconds: 30, shape: "9:16", look: "commercial", voice_over: false, brand: { name: "N", line: "" }, people: [], products: [], idea: "x" } as any), /at most 60 words/);
});

test("the director's rules from the first real films: the product is never small or tucked away, only the product carries the brand, carried things keep their words", () => {
  for (const format of ["launch_film", "one_take"] as const) {
    const w = AD_WRITER({ format, seconds: format === "one_take" ? 10 : 30, shape: "9:16", look: "commercial", voice_over: false, brand: { name: "N", line: "" }, people: [], products: [], idea: "x" } as any);
    assert.match(w, /never in a pocket, bag, belt or holder, never half hidden/); assert.equal(/never far away/.test(w), format === "launch_film", "a one-take shows it small in its first frame instead (Dec 16 2026)"); assert.match(w, /Only the product itself carries the brand/); assert.match(w, /called by the same few words, with its colour, every time/);
  }
});

test("one-take first: the launch film stays on the page as opening soon and is refused before any charge until its own switch (owner, Dec 16 2026)", async () => {
  assert.equal(adFormatOpen("one_take", {}), true); assert.equal(adFormatOpen("launch_film", {}), false); assert.equal(adFormatOpen("launch_film", { STUDIO_ADSTUDIO_LAUNCH_FILM: "true" }), true);
  const floor = 0.0160886, soon = (env: any) => Object.fromEntries((adstudioConfig(floor, { admin: true, env }) as any).formats.map((f: any) => [f.id, f.soon]));
  assert.deepEqual(soon(ENV), { one_take: false, launch_film: true }, "an admin gets the same: the switch is the format's, not the person's");
  assert.deepEqual(soon({ ...ENV, STUDIO_ADSTUDIO_LAUNCH_FILM: "on" }), { one_take: false, launch_film: false });
  // a launch-film storyboard written before the format closed cannot be filmed; a one-take still can
  const launch = () => db({ film: filmRow({ format: "launch_film", seconds: 30 }) }).sb;
  await assert.rejects(quoteBrandFilm(launch(), "u1", { brand_id: BRAND, film_id: FILM }, PLANS as any, { admin: true, env: ENV, plan: "creator" as any }), (e: any) => e.code === "film_format_soon" && e.status === 409 && /Launch film opens soon/.test(e.message));
  assert.ok((await quoteBrandFilm(db({ film: filmRow() }).sb, "u1", { brand_id: BRAND, film_id: FILM }, PLANS as any, { admin: true, env: ENV, plan: "creator" as any })).credits > 0);
});

test("the product stays as in its photo: a storyboard that opens it is asked for again twice, then told to the person; never when the idea asked for it (first live storyboard, Dec 16 2026)", async () => {
  for (const t of ["Maya steadies the bottle with one hand and twists off its cream lid with the other.", "Maya takes a slow sip from the bottle, tipping it gently.", "The detached cream lid stays in her other hand below the frame.", "Coffee pours into the green bottle on the rail", "She opens her Northside bottle", "He cracks open the can", "She bites into the bar", "He drinks from the can", "The lid comes off"]) assert.equal(opensProduct(t), true, t);
  for (const t of ["Maya lifts the bottle off the post with one hand, its cream lid on, and turns it so the orange dot faces the camera.", "The camera rises up the post to the bottle's lid", "She opens the door with the bottle in her hand", "Rain pours down on the pier around the bottle", "A bottle that keeps drinks hot stands on the post", "A biting cold wind crosses the lake", "The camera peels away from the pier", "Her open mouth, a cloud of breath"]) assert.equal(opensProduct(t), false, t);
  assert.match(AD_WRITER(brief()), /closed and whole, its lid or cap on/); assert.match(AD_WRITER(brief()), /ONLY when what the person wants says so in words/); assert.doesNotMatch(AD_WRITER(brief({ format: "one_take", seconds: 10 })), /the product in use/);
  const opened = JSON.parse(JSON.stringify(LAUNCH)); opened.scenes[1].shots[3].action = "She twists off the cream lid of the green bottle and takes a slow sip";
  assert.throws(() => adOutlineFrom(opened, brief()), /a shot opens or uses up the product \("twists off"\)\. It stays closed and whole/);
  const told = adOutlineFrom(opened, brief(), { opened: "note" });
  assert.deepEqual(told.notes, ["Shot 7 opens or uses up your product. Every take is checked against its photo, so an opened product can come out different or be filmed twice. To keep it as in the photo, change the shot's words."]);
  // the person asked for it: taken on the first answer, and still said beside the storyboard
  assert.equal(adOutlineFrom(opened, brief({ idea: "She opens the bottle at the lake and drinks from it" })).notes.length, 1);
  assert.deepEqual(productNotes([{ products: [PROD], action: "She unscrews the cap" }, { products: [], action: "He drinks from a paper cup" }, { products: [PROD], action: "She takes a sip" }]), ["Shot 1 and 3 open or use up your product. Every take is checked against its photo, so an opened product can come out different or be filmed twice. To keep it as in the photo, change the shot's words."]);
  assert.deepEqual(adOutlineFrom(LAUNCH, brief()).notes, [], "a storyboard that keeps it closed says nothing");
  // the director is told why and asked once more; its second answer is used
  forgetAdBriefs();
  const claude = (o: unknown) => new Response(JSON.stringify({ model: "m", stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(o) }], usage: {} }), { status: 200 });
  const read = { sells: "a bottle that keeps coffee hot", clear: true, product_shown: true, payoff_shown: true, confusing: [], score: 8 };
  const answers: unknown[] = [opened, LAUNCH, read], asked: string[] = [];
  const o = await writeAdFilm({ env: ENV, fetch: (async (_u: string, init: any) => { asked.push(JSON.parse(init.body).messages.at(-1).content); return claude(answers.shift()); }) as any, log: () => undefined }, "u-open", brief());
  assert.equal(asked.length, 3); assert.match(asked[1], /Your last answer was not usable: a shot opens or uses up the product \("twists off"\)/); assert.deepEqual(o.notes, []);
  // it opens it three times: the storyboard is kept and the person is told (inform, never block)
  forgetAdBriefs();
  const twice: unknown[] = [opened, opened, opened, read];
  const o2 = await writeAdFilm({ env: ENV, fetch: (async () => claude(twice.shift())) as any, log: () => undefined }, "u-open2", brief());
  assert.match(o2.notes[0], /^Shot 7 opens or uses up your product/);
});

test("one limit for a shot's words: the director's and the person's are both 500, cut at a whole sentence; the page is told the limit (live, Dec 16 2026: a 476-character shot, a 400-character edit box)", () => {
  const floor = 0.0160886; assert.equal(LIMITS_FOR_LOOK.action, 500); assert.equal((adstudioConfig(floor, { admin: false, env: {} }) as any).limits.action, 500);
  const long = `${"The camera circles the green bottle on the post. ".repeat(10)}She lifts it toward the lens and the label`; assert.ok(long.length > 500);
  const o = adOutlineFrom(LAUNCH, brief()), e = editAdOutline(o, { shots: [{ id: "s2", action: long }] }, "Northside"), cut = e.scenes[0].shots[1].action;
  assert.ok(cut.length <= 500 && cut.length > 400, String(cut.length)); assert.match(cut, /on the post\.$/, "ends at a whole sentence, never inside a word");
  const kept = "x".repeat(0) + "She laces her shoes on the porch steps, slowly, one loop at a time. ".repeat(7).trim(); assert.ok(kept.length > 400 && kept.length <= 500);
  assert.equal(editAdOutline(o, { shots: [{ id: "s2", action: kept }] }, "Northside").scenes[0].shots[1].action, kept, "a 476-character shot can be rewritten at its own length");
  const big = JSON.parse(JSON.stringify(LAUNCH)); big.scenes[0].shots[1].action = long;
  // (Dec 18 2026) the director's long beat is asked again first: its cut-off end is often what happens last; the last answer is cut
  assert.throws(() => adOutlineFrom(big, brief()), /beat 2's `action` is longer than 500 characters/); assert.match(adOutlineFrom(big, brief(), { opened: "note" }).scenes[0].shots[1].action, /on the post\.$/);
});

test("an edited shot drops what was written about the old words: the logline and the stranger's read; a title or end line keeps them (live, Dec 16 2026)", () => {
  const read = { score: 6, clear: false, product_shown: true, payoff_shown: true, sells: "opens it and steam rises as she sips", confusing: [], rewritten: true };
  const o = { ...adOutlineFrom(LAUNCH, brief()), read };
  const t = editAdOutline(o, { title: "Dawn", titles: { end_line: "Hot till you get there." } }, "Northside"); assert.equal(t.logline, o.logline); assert.deepEqual(t.read, read);
  const same = editAdOutline(o, { shots: [{ id: "s2", action: o.scenes[0].shots[1].action }] }, "Northside"); assert.equal(same.logline, o.logline, "the same words change nothing"); assert.deepEqual(same.read, read);
  const a = editAdOutline(o, { shots: [{ id: "s2", action: "She laces her shoes on the porch steps" }] }, "Northside"); assert.equal(a.logline, ""); assert.equal("read" in a, false); assert.equal(a.title, o.title); assert.deepEqual(a.plot, o.plot);
  const n = editAdOutline(o, { shots: [{ id: "s7", narration: "Still hot." }] }, "Northside"); assert.equal(n.logline, ""); assert.equal("read" in n, false);
  assert.match(editAdOutline(o, { shots: [{ id: "s2", action: "She unscrews the cap of the green bottle" }] }, "Northside").notes.join(" "), /^Shot 2 opens or uses up your product/, "an edit that opens the product is told too");
});

test("a one-take's product is in its first frame: the layout is measured, the director asked once more, then the person is told (first live film, Dec 16 2026)", () => {
  // the three layouts measured: the local film that kept its can's shape, the live film whose bottle came out thin, a live storyboard never filmed
  const set = (cam: any, part: any) => ({ cameras: [{ id: "start", ...cam }], parts: [{ label: "post", at: [0, 0, 0], size: [0.3, 1.4, 0.3] }, { label: "product", ...part }] });
  const lastMile = set({ fov: 35, pos: [1.05, 0.19, 3.1], look: [-0.45, 0.48, -4.5] }, { at: [0, 1.43, -0.3], size: [0.082, 0.275, 0.082] });
  const second = set({ fov: 49, pos: [1.15, 0.13, -2.3], look: [-0.78, 0.55, -7.1] }, { at: [0, 1.25, 0], size: [0.078, 0.27, 0.078] });
  assert.deepEqual(productInStartView(lastMile, "9:16"), { ahead: true, x: -0.58, y: 1.1, tall: 0.122 }, "just above the top edge: the film's own first frames show the post without its top");
  assert.match(unseenAtStart(lastMile, "9:16", { products: [PROD] }), /outside the start camera's view \(above the top edge\)/);
  assert.equal(productInStartView(second, "9:16")!.ahead, false); assert.match(unseenAtStart(second, "9:16", { products: [PROD] }), /behind the start camera/);
  const seen = productInStartView(SET, "16:9")!; assert.ok(seen.ahead && Math.abs(seen.x) < 0.9 && Math.abs(seen.y) < 0.9 && seen.tall >= 0.035, JSON.stringify(seen));
  assert.equal(unseenAtStart(SET, "16:9", { products: [PROD] }), ""); assert.match(unseenAtStart(SET, "16:9", { products: [] }), /first beat does not list the product/);
  const far = { ...SET, cameras: [{ id: "start", pos: [-7, 0.5, -36], look: [1, 1.6, -13.6], fov: 50 }, SET.cameras[1]] };
  assert.match(unseenAtStart(far, "16:9", { products: [PROD] }), /too small in the start camera's view \(1\.\d % of the frame's height/);
  assert.equal(productInStartView({ cameras: [], parts: [] }, "9:16"), null); assert.equal(unseenAtStart({}, "9:16", { products: [PROD] }), "", "a layout that cannot be measured is not refused over this");
  // the director's answer
  const b = brief({ format: "one_take", seconds: 10, shape: "16:9", look: "fpv", voice_over: false });
  assert.deepEqual(adOutlineFrom(ONE, b).notes, []);
  const late = { ...ONE, scenes: [{ ...ONE.scenes[0], shots: ONE.scenes[0].shots.map((x, i) => (i ? x : { ...x, products: [] })) }] };
  assert.throws(() => adOutlineFrom(late, b), /not in sight when the shot begins: the first beat does not list the product/);
  const away = { ...ONE, places: [{ ...ONE.places[0], set: far }] };
  assert.throws(() => adOutlineFrom(away, b), /not in sight when the shot begins: the layout's product part is too small/);
  const told = adOutlineFrom(away, b, { opened: "note" }); assert.deepEqual(told.notes, [SIGHT_NOTE], "a second answer is taken, and the person is told");
  assert.deepEqual(editAdOutline(told, { shots: [{ id: "s1", action: "low over the lake toward the far post" }] }, "Northside").notes, [SIGHT_NOTE], "an edit changes words, not where the product stands");
  assert.doesNotThrow(() => adOutlineFrom(late, brief({ format: "one_take", seconds: 10, shape: "16:9", look: "fpv", voice_over: false, products: [] })), "no product, nothing to keep in sight");
  // what the director is told
  const one = AD_WRITER(b), film = AD_WRITER(brief());
  assert.match(one, /IN SIGHT FROM THE FIRST FRAME/); assert.match(one, /It is in sight from the first frame/); assert.doesNotMatch(one, /A shot where it would be small leaves it out|by the second shot at the latest|never far away/);
  assert.doesNotMatch(film, /IN SIGHT/); assert.match(film, /by the second shot at the latest/); assert.match(film, /A shot where it would be small leaves it out/);
});

test("filmed at real speed with nothing the engine fakes: a run needs the metres for it, and no visible breath or slow motion unasked (owner, Dec 16 2026)", () => {
  // the words of the two live films, and words that must pass
  for (const bad of ["A cloud of breath escapes into the cold air.", "Sunlight catches another cloud of breath", "Her breath clouds in the cold air", "light catches the runner's breath", "her visible breath", "the bottle spins in slow motion"])
    assert.ok(fakedEffect(bad), bad);
  for (const ok of ["She catches her breath at the post", "frost covers the timber edges", "thin mist on the water at sunrise", "steam rises from the cup", "her boots splash through the shallows", "snow on the pier", "rain-wet boards"])
    assert.equal(fakedEffect(ok), "", ok);
  // the second live film's plan: 4.9 m to go, running for 4.5 s
  const set = { people: [{ id: "maya", at: [-0.65, -4.6] }] }, end = [{ id: "maya", at: [-0.48, 0.28] as [number, number] }];
  const beats = [{ seconds: 2, cast: ["maya"], action: "Maya runs along the frosted pier toward the bottle" }, { seconds: 2.5, cast: ["maya"], action: "Maya slows from her run and extends her hand" }, { seconds: 2, cast: ["maya"], action: "Maya reaches the post and lifts the bottle" }, { seconds: 3.5, cast: ["maya"], action: "She carries it upright" }];
  assert.deepEqual(slowRun(set, end, beats), { id: "maya", metres: 4.9, seconds: 4.5, speed: 1.1 });
  assert.equal(slowRun({ people: [{ id: "maya", at: [-0.65, -14] }] }, end, beats), null, "14 m in 4.5 s is a jog");
  assert.equal(slowRun(set, end, beats.map((x) => ({ ...x, action: x.action.replace(/runs|run/g, "walks") }))), null, "a walk of 4.9 m is a walk"); assert.equal(slowRun({}, end, beats), null);
  // the director's answer: asked once more, then told beside the storyboard
  const b = brief({ format: "one_take", seconds: 10, shape: "16:9", look: "fpv", voice_over: false });
  const shots = (f: (x: any, i: number) => any) => ({ ...ONE, scenes: [{ ...ONE.scenes[0], shots: ONE.scenes[0].shots.map(f) }] });
  const foggy = shots((x, i) => (i === 2 ? { ...x, action: "the camera swings wide as she jogs up, a cloud of breath in the cold air, and lifts the green bottle" } : x));
  assert.throws(() => adOutlineFrom(foggy, b), /has "cloud of breath" in it\. Nobody's breath is visible/);
  assert.match(adOutlineFrom(foggy, b, { opened: "note" }).notes.join(" | "), /This storyboard has "cloud of breath" in it\. Visible breath and slow motion/);
  assert.doesNotThrow(() => adOutlineFrom(foggy, { ...b, idea: "She runs up in the cold, breath clouds in the air, and lifts the bottle" }), "asked for in the person's own words");
  assert.doesNotThrow(() => adOutlineFrom(shots((x, i) => (i === 2 ? { ...x, action: "the camera swings wide through thin mist on the water as she jogs up and lifts the green bottle" } : x)), b), "mist over water films well: not refused");
  const near = { ...ONE, places: [{ ...ONE.places[0], set: { ...SET, people: [{ ...SET.people[0], at: [0.4, -11] }] } }] };
  assert.throws(() => adOutlineFrom(near, b), /jogs|runs for 3\.4 s but the layout gives only 2\.4 m to go \(0\.7 m\/s\): that films as slow motion\. Start them at least 11 m/);
  const told = adOutlineFrom(near, b, { opened: "note" }); assert.match(told.notes.join(" | "), /Someone runs for 3\.4 seconds with only 2\.4 metres to go/);
  assert.match(editAdOutline(told, { title: "New" }, "Northside").notes.join(" | "), /only 2\.4 metres to go/, "still true after an edit of the title");
  assert.deepEqual(editAdOutline(told, { shots: [{ id: "s3", action: "the camera swings wide as she walks the last steps and lifts the green bottle" }] }, "Northside").notes, [], "the person changed the words: nothing left to tell");
  assert.deepEqual(editAdOutline(adOutlineFrom(ONE, b), { shots: [{ id: "s1", action: "low over the lake in slow motion toward the green bottle" }] }, "Northside").notes, [], "the person's own new words are theirs");
  // what the director is told, both formats
  for (const w of [AD_WRITER(b), AD_WRITER(brief())]) { assert.match(w, /REAL SPEED\. Everything is filmed at real speed, never in slow motion/); assert.match(w, /NOTHING THE CAMERA FAKES\. Nobody's breath is ever visible/); }
});

test("the guided route (a Best one-take filmed from a camera plan): off until its switch; the director plans a real camera path; priced by its own cost (realism R&D, Dec 16 2026)", async () => {
  const G = { ...ENV, STUDIO_ADSTUDIO_GUIDE: "true" };
  const near = (x: number, y: number) => assert.ok(Math.abs(x - y) < 0.006, `${x} vs ${y}`);
  assert.equal(adGuideOn(ENV), false); assert.equal(adGuideOn(G), true); assert.equal(adGuided("one_take", "best", G), true);
  assert.equal(adGuided("one_take", "standard", G), false, "Standard stays today's route"); assert.equal(adGuided("launch_film", "best", G), false); assert.equal(adGuided("one_take", "best", ENV), false);
  assert.equal(adGuideRes(ENV), null); assert.equal(adGuideRes(G), "720p"); assert.equal(adGuideRes({ STUDIO_ADSTUDIO_GUIDE: "720p" }), "720p"); assert.equal(adGuideRes({ STUDIO_ADSTUDIO_GUIDE: "480p" }), "480p"); assert.equal(adGuideRes({ STUDIO_ADSTUDIO_GUIDE: "off" }), null);
  // the price: ONE take from the greybox at its resolution (1.3 made per kept), checked, made 1080p
  near(adFilmUsd("one_take", "best", 10, { guide: true }), 5.214); near(adFilmUsd("one_take", "best", 10, { guide: "720p" }), 5.214); near(adFilmUsd("one_take", "best", 10, { guide: "480p" }), 2.774); near(adFilmUsd("one_take", "best", 10, { guide: null }), 3.206); near(adFilmUsd("one_take", "best", 10), 3.206); near(adFilmUsd("one_take", "standard", 10, { guide: true }), 1.308); near(adFilmUsd("launch_film", "best", 30, { guide: true }), adFilmUsd("launch_film", "best", 30));
  assert.ok(adFilmCredits("one_take", "best", 10, floor, { guide: true }) * floor * 0.5 >= 5.214 - 0.02, "at the 50 % floor");
  const cfgOff: any = adstudioConfig(floor, { admin: true, env: ENV }), cfgOn: any = adstudioConfig(floor, { admin: true, env: G });
  assert.equal(cfgOff.guide, false); assert.equal(cfgOn.guide, true); assert.equal(cfgOff.prices.one_take[10].best, adFilmCredits("one_take", "best", 10, floor)); assert.equal(cfgOn.prices.one_take[10].best, adFilmCredits("one_take", "best", 10, floor, { guide: true, takes: 2 }), "two takes unless the switch says otherwise (owner's pick, Dec 17 2026)"); assert.equal(cfgOn.prices.one_take[10].standard, cfgOff.prices.one_take[10].standard);
  // what the director is told
  const b = brief({ format: "one_take", seconds: 10, shape: "16:9", look: "fpv", voice_over: false }), g = { ...b, guided: true, products: b.products.map((p) => ({ ...p, sides: ["back" as const] })) };
  const w = AD_WRITER(g), w0 = AD_WRITER(b);
  for (const re of [/It STARTS FAR AND FAST: in the first beat the camera flies 12 to 30 metres/, /CLOSE ON THE PRODUCT: the product fills at least a third/, /THE PRODUCT IS THE SUBJECT\. A person, if there is one, comes into view only in the last third/, /THE LIGHT\. Low sun/, /`one_take\.path`: exactly one entry per beat/, /it may be tiny and far there/, /REAL SPEED/]) assert.match(w, re);
  assert.doesNotMatch(w, /at least a twentieth of the frame's height/); assert.doesNotMatch(w0, /one_take\.path|STARTS FAR AND FAST|THE PRODUCT IS THE SUBJECT/, "today's route is told nothing new"); assert.match(w0, /at least a twentieth of the frame's height/);
  const s1: any = adSchema("one_take", true), s0: any = adSchema("one_take");
  assert.deepEqual(s1.properties.one_take.required, ["end_people", "path", "direction"]); assert.deepEqual(s0.properties.one_take.required, ["end_people"]); assert.equal("path" in s0.properties.one_take.properties, false);
  // a planned path: far and fast, close on the product, then the end camera
  const far = { ...SET, cameras: [{ id: "start", pos: [-7, 0.5, -36], look: [1, 1.6, -13.6], fov: 50 }, SET.cameras[1]] };
  const key = (pos: number[], at: number[]) => ({ camera: { pos, look: [1, 1.63, -13.6], fov: 50 }, people: [{ id: presenter.id, at }, { id: "ghost", at: [0, 0] }] });
  const path = [key([0.6, 1.9, -14.4], [0, -1]), key([1.5, 1.63, -13.6], [0, -1]), key([9, 9, 9], [5, 5])];
  const PLAN = { ...ONE, places: [{ ...ONE.places[0], set: far }], one_take: { ...ONE.one_take, direction: DIR, path } };
  assert.equal(unseenAtStart(far, "16:9", { products: [PROD] }, true), "", "tiny and far at the start is fine: the greybox carries it"); assert.match(unseenAtStart(far, "16:9", { products: [PROD] }), /too small/);
  const o = adOutlineFrom(PLAN, g);
  assert.equal(o.one_take!.path!.length, 3); assert.deepEqual(o.one_take!.path![0].camera, { pos: [0.6, 1.9, -14.4], look: [1, 1.63, -13.6], fov: 50 }); assert.deepEqual(o.one_take!.path![0].people, [{ id: presenter.id, at: [0, -1] }], "someone not in the brief is dropped");
  assert.deepEqual(o.one_take!.path![2].camera, { pos: [3, 1.7, -12.4], look: [0.7, 1.8, -13.4], fov: 50 }, "the last key is the end camera, whatever was written"); assert.deepEqual(o.one_take!.path![2].people, o.one_take!.end_people); assert.deepEqual(o.notes, []);
  assert.equal(adOutlineFrom({ ...ONE, one_take: { ...ONE.one_take, direction: DIR, path } }, b).one_take!.path, undefined, "today's route keeps no path"); assert.throws(() => adOutlineFrom(PLAN, b), /too small in the start camera's view/, "and still needs the product big enough in its first picture");
  // what is sent back to the director
  const wrong = (p: any[], re: RegExp, set: any = far) => assert.throws(() => adOutlineFrom({ ...PLAN, places: [{ ...ONE.places[0], set }], one_take: { ...ONE.one_take, direction: DIR, path: p } }, g), re);
  wrong(path.slice(0, 2), /`one_take\.path` needs exactly one entry per beat \(3\), it has 2/);
  wrong([key([0.6, 1.9, -14.4], [0, -1]), { camera: { pos: [1, 2] }, people: [] }, path[2]], /beat 2 of `one_take\.path` needs a camera/);
  wrong([key([0.6, 1.9, 40], [0, -1]), path[1], path[2]], /in beat 1 the camera would fly \d+ m\/s: at most 12 metres a second/);
  wrong([key([0.6, 1.9, -14.4], [0, -30]), path[1], path[2]], /in beat 1 a person would cover \d+ m in 2\.4 s: nobody moves faster than a sprint/);
  wrong([key([-6, 0.6, -33], [0, -1]), key([-5, 0.8, -31], [0, -1]), path[2]], /never comes close on the product \(at its closest the product is \d+ % of the frame's height\)/);
  const near0 = { ...SET, cameras: [{ id: "start", pos: [2.6, 1.7, -12.6], look: [1, 1.6, -13.6], fov: 50 }, SET.cameras[1]] };
  wrong([key([2.2, 1.7, -12.9], [0, -1]), key([1.5, 1.63, -13.6], [0, -1]), path[2]], /the camera only travels \d+ m in the whole shot: that films as a slow drift/, near0);
  assert.equal(adOutlineFrom({ ...PLAN, places: [{ ...ONE.places[0], set: near0 }], one_take: { ...ONE.one_take, direction: DIR, path: [key([2.2, 1.7, -12.9], [0, -1]), key([1.5, 1.63, -13.6], [0, -1]), path[2]] } }, g, { opened: "note" }).one_take!.path!.length, 3, "a second answer is taken as it is");
  assert.equal(dullPath([], [], far.cameras[0], far, "16:9", true), ""); assert.equal(PATH_LIMITS.travel, 12);
  assert.throws(() => adPathFrom(path, [{ seconds: 2.4 }, { seconds: 4.2 }, { seconds: 3.4 }], { start: {}, end: far.cameras[1], startPeople: [], end_people: [], people: new Set() }), /start and end cameras need/);
  // the order: only a storyboard written with a path, on Best, while the route is on, is filmed and priced as guided
  const row = filmRow({ tier: "best", outline: o });
  assert.equal(filmGuided(row as any, G), true); assert.equal(filmGuided(row as any, ENV), false); assert.equal(filmGuided(filmRow({ tier: "best" }) as any, G), false, "a Best storyboard written before the route has no path: today's route and price"); assert.equal(filmGuided({ ...row, tier: "standard" } as any, G), false);
  const { sb } = db({ film: row });
  const q = await quoteBrandFilm(sb, "u1", { brand_id: BRAND, film_id: FILM }, PLANS as any, { admin: true, env: G, plan: "studio" as any }), f: any = q.options.brand_film;
  assert.equal(q.credits, adFilmCredits("one_take", "best", 10, floor, { guide: true, takes: 2 })); assert.equal(q.options.usd, 7.6); assert.match(q.summary, /10 s · best, filmed from a camera plan · not charged/);
  assert.equal(f.one_take.route, "guide"); assert.equal(f.one_take.res, "720p"); assert.equal(f.one_take.path.length, 3); assert.equal(f.tier, "best");
  // the page is told the film has a camera plan, never its numbers
  const shown: any = (await brandFilmsOf(db({ film: row }).sb, "u1", { id: BRAND } as any))[0];
  assert.equal(shown.planned, true); assert.equal("path" in shown.outline.one_take, false); assert.equal(shown.outline.one_take.end_camera, "end"); assert.equal((await brandFilmsOf(db({ film: filmRow() }).sb, "u1", { id: BRAND } as any) as any)[0].planned, undefined);
  const q4 = await quoteBrandFilm(db({ film: row }).sb, "u1", { brand_id: BRAND, film_id: FILM }, PLANS as any, { admin: true, env: { ...ENV, STUDIO_ADSTUDIO_GUIDE: "480p" }, plan: "studio" as any });
  assert.equal((q4.options.brand_film as any).one_take.res, "480p"); assert.equal(q4.options.usd, 3.85); assert.equal(q4.credits, adFilmCredits("one_take", "best", 10, floor, { guide: "480p", takes: 2 }));
  const q0 = await quoteBrandFilm(db({ film: row }).sb, "u1", { brand_id: BRAND, film_id: FILM }, PLANS as any, { admin: true, env: ENV, plan: "studio" as any });
  assert.equal(q0.credits, adFilmCredits("one_take", "best", 10, floor)); assert.equal((q0.options.brand_film as any).one_take.route, undefined); assert.equal((q0.options.brand_film as any).one_take.path, undefined);
});

test("the product is 1 of 1 of its photos, and there are takes to choose from: every photographed side goes to the engine, the camera keeps to those sides, several takes are priced, another take can be finished (owner, Dec 17 2026)", async () => {
  const G = { ...ENV, STUDIO_ADSTUDIO_GUIDE: "true" }, G3 = { ...G, STUDIO_ADSTUDIO_GUIDE_TAKES: "3" }, G1 = { ...G, STUDIO_ADSTUDIO_GUIDE_TAKES: "1" };
  const near = (x: number, y: number) => assert.ok(Math.abs(x - y) < 0.006, `${x} vs ${y}`);
  // the switch and the prices: two takes unless set (the owner's pick, 720p x 2)
  assert.equal(adGuideTakes(G), 2); assert.equal(adGuideTakes(G3), 3); assert.equal(adGuideTakes(G1), 1); assert.equal(adGuideTakes({ STUDIO_ADSTUDIO_GUIDE_TAKES: "9" }), 2); assert.equal(adGuideTakes({ STUDIO_ADSTUDIO_GUIDE_TAKES: "x" }), 2);
  assert.equal(adFilmCredits("one_take", "best", 10, floor, { guide: "720p", takes: 2 }), 945); assert.equal(adFilmCredits("one_take", "best", 15, floor, { guide: "720p", takes: 2 }), 1391);
  near(adFilmUsd("one_take", "best", 10, { guide: "720p", takes: 1 }), 5.214); const one = adFilmUsd("one_take", "best", 10, { guide: "720p" });
  near(adFilmUsd("one_take", "best", 10, { guide: "720p", takes: 3 }), one - 1.3 * 3.264 - 1.3 * 0.06 + 3 * 3.264 + 4 * 0.06); // three takes, each checked, and the chain's own check of the one that goes on
  near(adFilmUsd("one_take", "best", 10, { guide: "480p", takes: 3 }), adFilmUsd("one_take", "best", 10, { guide: "480p" }) - 1.3 * 1.387 - 1.3 * 0.06 + 3 * 1.387 + 4 * 0.06);
  assert.ok(adFilmUsd("one_take", "best", 10, { guide: "480p", takes: 3 }) < adFilmUsd("one_take", "best", 10, { guide: "720p", takes: 2 }));
  for (const [res, n] of [["480p", 3], ["720p", 2], ["720p", 3]] as const) assert.ok(adFilmCredits("one_take", "best", 10, floor, { guide: res, takes: n }) * floor * 0.5 >= adFilmUsd("one_take", "best", 10, { guide: res, takes: n }) - 0.02, "at the 50 % floor");
  near(adTakeUsd(10), one - 1.3 * 3.264 - 2 * 1.3 * 0.042 - 1.3 * 0.06 - 0.35 - 0.15 + 2 * 0.042 + 0.06); assert.ok(adTakeUsd(10) < 0.5, "finishing a take that exists costs cents, not a film"); assert.ok(adTakeCredits(10, floor) * floor * 0.5 >= adTakeUsd(10) - 0.02);
  const c1: any = adstudioConfig(floor, { admin: true, env: G1 }), c3: any = adstudioConfig(floor, { admin: true, env: G3 }), c0: any = adstudioConfig(floor, { admin: true, env: ENV });
  assert.equal(c1.takes, 1); assert.equal(c3.takes, 3); assert.equal(c0.takes, undefined); assert.deepEqual(c0.views, ["back", "side", "top", "detail"]); assert.equal(c0.limits.views, 3);
  assert.equal(c3.prices.one_take[10].best, adFilmCredits("one_take", "best", 10, floor, { guide: "720p", takes: 3 })); assert.equal(c1.prices.one_take[10].best, adFilmCredits("one_take", "best", 10, floor, { guide: true })); assert.equal(c3.take_credits[10], adTakeCredits(10, floor));
  // the director is told which sides there is a photo of, and how far round the product the camera may go
  const b = brief({ format: "one_take", seconds: 10, shape: "16:9", look: "fpv", voice_over: false }), sided = (sides?: any[]) => ({ ...b, guided: true, products: b.products.map((p) => ({ ...p, ...(sides ? { sides } : {}) })) });
  assert.equal(adSidesWords(), "photographed from: the front only"); assert.equal(adSidesWords(["detail"]), "photographed from: the front only"); assert.equal(adSidesWords(["side", "top"]), "photographed from: the front, the side, above"); assert.equal(adSidesWords(["back", "detail"]), "photographed from: the front, the back");
  assert.match(AD_WRITER(sided()), /travels ACROSS its front, an arc of at most 60 degrees/); assert.match(AD_WRITER(sided(["side"])), /AROUND its front and one side, up to a third of a circle/);
  assert.match(AD_WRITER(sided(["back"])), /travels AROUND it, a quarter to a half circle/); assert.match(AD_WRITER(sided()), /ONLY WHAT WAS PHOTOGRAPHED/); assert.doesNotMatch(AD_WRITER(b), /ONLY WHAT WAS PHOTOGRAPHED|ACROSS its front/, "today's route is told nothing new");
  // the path is measured: how far round the product the close views go from the first one
  const far = { ...SET, cameras: [{ id: "start", pos: [-7, 0.5, -36], look: [1, 1.6, -13.6], fov: 50 }, SET.cameras[1]] };
  const key = (pos: number[]) => ({ camera: { pos, look: [1, 1.63, -13.6], fov: 50 }, people: [{ id: presenter.id, at: [0, -1] }] }) as any;
  const round = [key([0.6, 1.9, -14.4]), key([1.5, 1.63, -13.6]), key([3, 1.7, -12.4])], front = [key([0.6, 1.9, -14.4]), key([0.3, 1.63, -14.1]), key([3, 1.7, -12.4])];
  assert.match(offSides(round, far, "16:9", []), /in beat 2 the camera has gone 117 degrees round the product from where it first came close \(its front\), onto a side that was not photographed: keep every close view within 60 degrees/);
  assert.equal(offSides(round, far, "16:9", ["side"]), ""); assert.equal(offSides(round, far, "16:9", ["back"]), ""); assert.equal(offSides(front, far, "16:9", []), "", "a pass across the front is fine"); assert.equal(SIDE_ARC.front, 60);
  assert.match(offSides([key([1.2, 2.6, -13.9]), round[1], round[2]], far, "16:9", ["back"]), /in beat 1 the camera looks down on the product from \d+ degrees above, and it was not photographed from above/); assert.equal(offSides([key([1.2, 2.6, -13.9]), round[1], round[2]], far, "16:9", ["back", "top"]), "");
  assert.equal(offSides([key([-7, 0.5, -36]), key([-5, 0.6, -30]), round[2]], far, "16:9", []), "", "far views are of no side in particular"); assert.equal(offSides(round, { ...far, parts: [] }, "16:9", []), "");
  const PLAN = { ...ONE, places: [{ ...ONE.places[0], set: far }], one_take: { ...ONE.one_take, direction: DIR, path: round } };
  assert.throws(() => adOutlineFrom(PLAN, sided()), /117 degrees round the product/, "asked once more");
  const noted = adOutlineFrom(PLAN, sided(), { opened: "note" }); assert.deepEqual(noted.notes, [SIDES_NOTE], "then the person is told"); assert.deepEqual(adOutlineFrom(PLAN, sided(["back"])).notes, []);
  // the brand's product keeps its other photos; the worker gets every one that is still there
  const BACK = "ffffffff-ffff-4fff-8fff-ffffffffffff", TOP = "99999999-9999-4999-8999-999999999999";
  const withViews = brandRow({ products: [{ asset_id: PROD, name: "the green bottle", views: [{ asset_id: BACK, view: "back" }, { asset_id: TOP, view: "top" }] }] });
  const o = adOutlineFrom(PLAN, sided(["back"])), row = filmRow({ tier: "best", outline: o });
  const assets = [{ id: BACK, object_key: "u1/back.png", status: "ready", kind: "image" }], sbv = db({ film: row, brand: withViews, assets }).sb; // (the photo from above is gone from the library)
  const q = await quoteBrandFilm(sbv, "u1", { brand_id: BRAND, film_id: FILM }, PLANS as any, { admin: true, env: G3, plan: "studio" as any }), f: any = q.options.brand_film;
  assert.deepEqual(f.products[0].views, [{ view: "back", photo_key: "u1/back.png" }], "a side whose photo is gone is left out"); assert.equal(f.one_take.takes, 3); assert.equal(f.one_take.take, undefined);
  assert.equal(q.credits, adFilmCredits("one_take", "best", 10, floor, { guide: "720p", takes: 3 })); near(q.options.usd, adFilmUsd("one_take", "best", 10, { guide: "720p", takes: 3 }));
  assert.equal((await quoteBrandFilm(sbv, "u1", { brand_id: BRAND, film_id: FILM }, PLANS as any, { admin: true, env: G, plan: "studio" as any })).options.brand_film.one_take.takes, 2);
  // the takes a making kept, and having another one finished
  const out = (n: number, delivered: boolean) => ({ index: n + 2, key: `u1/j1/take-${n}.mp4`, kind: "video", take: n, delivered, wrong: n / 10, engine_id: `tk-${n}` });
  const job1 = { id: "j1", status: "done", credits_charged: 1309, outputs: [{ index: 1, key: "u1/j1/film.mp4", kind: "video", poster_key: "u1/j1/p.jpg" }, { index: 2, key: "u1/j1/subs.srt", kind: "file" }, out(1, false), out(2, true), out(3, false)], options: { brand_film: { brand_id: BRAND, film_id: FILM, one_take: { takes: 3 } } } };
  assert.deepEqual(filmTakes([job1], FILM).map((t) => [t.n, t.engine_id, t.delivered]), [[1, "tk-1", false], [2, "tk-2", true], [3, "tk-3", false]]); assert.deepEqual(filmTakes([{ ...job1, status: "failed" }], FILM), []); assert.deepEqual(filmTakes([job1], "other"), []);
  const ready = { ...row, state: "ready" }, sbr = (jobs: any[]) => db({ film: ready, brand: withViews, jobs, assets }).sb;
  const shown: any = (await brandFilmsOf(sbr([job1]), "u1", withViews as any))[0];
  assert.equal(shown.state, "ready"); assert.match(shown.film.url, /u1\/j1\/film\.mp4$/, "the film is the finished one, never a bare take"); assert.deepEqual(shown.takes.map((t: any) => [t.n, t.delivered, /take-\d\.mp4$/.test(t.url)]), [[1, false, true], [2, true, true], [3, false, true]]);
  const qt = await quoteBrandFilm(sbr([job1]), "u1", { brand_id: BRAND, film_id: FILM, take: 3 }, PLANS as any, { admin: true, env: G3, plan: "studio" as any }), ft: any = qt.options.brand_film;
  assert.equal(qt.credits, adTakeCredits(10, floor)); assert.deepEqual(ft.one_take.take, { id: "tk-3", key: "u1/j1/take-3.mp4" }); assert.equal(ft.one_take.takes, 1); assert.match(qt.summary, /The Catch, take 3 finished · not charged if it cannot be made/);
  const refuse = async (p: Promise<any>, code: string, status: number) => assert.rejects(p, (e: any) => e.code === code && e.status === status, code);
  await refuse(quoteBrandFilm(sbr([job1]), "u1", { brand_id: BRAND, film_id: FILM, take: 2 }, PLANS as any, { admin: true, env: G3, plan: "studio" as any }), "film_take", 409);
  await refuse(quoteBrandFilm(sbr([job1]), "u1", { brand_id: BRAND, film_id: FILM, take: 7 }, PLANS as any, { admin: true, env: G3, plan: "studio" as any }), "film_take", 404);
  await refuse(quoteBrandFilm(sbr([]), "u1", { brand_id: BRAND, film_id: FILM, take: 1 }, PLANS as any, { admin: true, env: G3, plan: "studio" as any }), "film_take", 409);
  await refuse(quoteBrandFilm(sbr([{ id: "j2", status: "running", options: job1.options }, job1]), "u1", { brand_id: BRAND, film_id: FILM, take: 3 }, PLANS as any, { admin: true, env: G3, plan: "studio" as any }), "film_making", 409);
  await refuse(quoteBrandFilm(sbr([job1]), "u1", { brand_id: BRAND, film_id: FILM }, PLANS as any, { admin: true, env: G3, plan: "studio" as any }), "film_made", 409);
  // once another take is finished it is the delivered one, and the film is that job's; a take that could not be finished leaves the film as it was
  const job2 = { id: "j2", status: "done", credits_charged: 60, outputs: [{ index: 1, key: "u1/j2/film.mp4", kind: "video" }], options: { brand_film: { brand_id: BRAND, film_id: FILM, one_take: { takes: 1, take: { id: "tk-3", key: "u1/j1/take-3.mp4" } } } } };
  const after: any = (await brandFilmsOf(sbr([job2, job1]), "u1", withViews as any))[0];
  assert.match(after.film.url, /u1\/j2\/film\.mp4$/); assert.deepEqual(after.takes.map((t: any) => t.delivered), [false, false, true]);
  const failed: any = (await brandFilmsOf(sbr([{ ...job2, status: "failed", outputs: [] }, job1]), "u1", withViews as any))[0];
  assert.equal(failed.state, "ready"); assert.match(failed.film.url, /u1\/j1\/film\.mp4$/); assert.match(failed.job.error, /That take could not be finished\. Nothing was charged, and your film is as it was\./); assert.deepEqual(failed.takes.map((t: any) => t.delivered), [false, true, false]);
  assert.equal(((await brandFilmsOf(sbr([{ ...job2, status: "running", outputs: [] }, job1]), "u1", withViews as any))[0] as any).state, "making");
  assert.equal(BRAND_LIMITS.views, 3);
});

test("the director imagines the scene before the beats: the exact spot, a living world, sounds with their sources, acting kept in, the gaps it filled; a person can lead; a film can turn on the sound dropping; ideas can be long (owner, Dec 17 2026)", async () => {
  const G = { ...ENV, STUDIO_ADSTUDIO_GUIDE: "true" };
  assert.equal(LIMITS_FOR_LOOK.idea_max, 4000); assert.equal((adstudioConfig(floor, { admin: true, env: ENV }) as any).limits.idea_max, 4000);
  // what the director is told (guided films only)
  const b0 = brief({ format: "one_take", seconds: 15, shape: "9:16", look: "handheld", voice_over: false }), g = { ...b0, guided: true, products: b0.products.map((p) => ({ ...p, sides: ["side" as const] })) };
  const w = AD_WRITER(g);
  for (const re of [/IMAGINE IT FIRST \(`one_take\.direction`\), before you write a beat/, /Everything they wrote is kept exactly/, /Everything they did NOT write, you decide from the clues/, /`where`: the exact spot, as a location scout would name it, never a kind of place/, /Choose the spot where what the film is about is at its STRONGEST: inside or outside/,
    /`around`: the world alive\. How many people, how close, and what five or six of them are DOING/, /Adults only/, /These people are extras: they need no id, are not listed in any `cast`/, /Never clear a public place to make the shot easier: the crowd IS the shot/, /at least two of the sounds are theirs/, /`bed`: the place's sound as a sound-effects library would label it, in 10 to 18 plain words/, /`extras`: where those people ARE, so the camera's rough layout has bodies in it/, /NO LIGHT EFFECTS ON THE PRODUCT/, /In the CLOSE beats too: name one or two of the people who are in the frame beside or behind the person/, /`sounds`: 3 to 6 sounds, each with the person or thing that makes it, and that source is SEEN in a beat/, /A place that is meant to be loud is loud because of what is in the picture: people talking over each other/,
    /`acting`: how the person shows what they feel, the way a real person in public does: mostly kept in/, /Never a pulled face, never eyes screwed shut for seconds, never hands clapped to the head/, /`filled`: one short line for each thing you decided that the person did not say/, /`hush`: when the film turns on the SOUND changing/, /`headphones` \(noise cancelling does NOT make silence: the low rumble goes and the people around are still heard, muffled and far quieter/, /never \\"silence\\"|never "silence"/,
    /WHO LEADS \(`one_take\.direction\.lead`\)\. `action` when a person does something that needs their body and hands[^"]*`person` when the idea is about what someone feels, does or goes through with the product/, /WHEN A PERSON LEADS\. The product is ON or WITH them from the first frame/, /They stay in ONE spot for the whole shot/, /the camera starts 6 to 20 metres away and comes to them through the place/, /The face may be held to the camera: the acting carries the film/,
    /or the spot has its own light \(indoors, underground, at night\)/]) assert.match(w, re);
  assert.doesNotMatch(AD_WRITER(b0), /IMAGINE IT FIRST|WHO LEADS|one_take\.direction/, "today's route is told nothing new");
  const s1: any = adSchema("one_take", true); assert.deepEqual(s1.properties.one_take.properties.direction.required, ["lead", "where", "around", "extras", "sounds", "bed", "acting", "filled", "hush"]); assert.deepEqual(s1.properties.one_take.properties.direction.properties.lead.enum, ["product", "person", "action"]); assert.equal("direction" in (adSchema("one_take") as any).properties.one_take.properties, false);
  // the answer, cleaned: what carries the film must be there on the first answer; a second answer is taken as it is
  const PD = { lead: "person", where: "the middle of a packed subway car at evening rush hour, standing, one hand on the pole between the doors", around: "Forty people shoulder to shoulder: a man shouting into his phone, two friends laughing at a video with the sound on, a woman arguing on speakerphone, a busker with a speaker by the door",
    sounds: ["the man shouting into his phone", "tinny music from the friends' phone", "the car's brakes screeching into the station", "a door chime", "x"], acting: "His jaw works once, his eyes drop to the floor and close for one breath, his hand tightens on the pole; with the headphones on, one slow breath out and his shoulders come down",
    filled: ["Inside the subway car, not on the platform: the noise is closest there", "Evening rush hour"], hush: { beat: 2, seen: "the headphones seated over both his ears", kind: "headphones" }, bed: 'crowded subway car interior, loud crowd chatter, "overlapping" phone conversations, laughter, suitcase wheels rattling, brakes squealing',
    extras: [{ at: [-0.9, 1.2], to: [-0.9, 1.2], seated: true }, { at: [0.9, 0.6], to: [0.9, 0.6], seated: true }, { at: [-0.6, -0.8], to: [-0.6, -0.8], seated: false }, { at: [0.7, -1.4], to: [0.7, 2.5], seated: false }, { at: [-0.7, 4], to: [-0.7, 4], seated: false }, { at: [0.8, 6], to: [0.8, 6], seated: false }, { at: ["x", 1], to: [0, 0], seated: false }] };
  const d = adDirectionFrom(PD, 4, true);
  assert.equal(d.lead, "person"); assert.equal(d.sounds.length, 4, "a sound with no words is dropped"); assert.equal(d.extras.length, 6, "a stand-in with no place is dropped"); assert.equal(d.bed, "crowded subway car interior, loud crowd chatter, overlapping phone conversations, laughter, suitcase wheels rattling, brakes squealing", "no quotation marks: the sound model reads quoted words aloud"); assert.throws(() => adDirectionFrom({ ...PD, bed: "loud" }, 4, true), /`one_take\.direction\.bed` must label the place's sound/); assert.deepEqual(d.extras[0], { at: [-0.9, 1.2], seated: true }); assert.deepEqual(d.extras[3], { at: [0.7, -1.4], to: [0.7, 2.5] }); assert.deepEqual(d.hush, { beat: 2, seen: "the headphones seated over both his ears", kind: "headphones" }); assert.equal(adDirectionFrom({ ...PD, hush: { beat: 2, seen: "the door is shut", kind: "spaceship" } }, 4, true).hush!.kind, "other"); assert.equal(adDirectionFrom({ ...PD, hush: { beat: 2, seen: "the door is shut" } }, 4, true).hush!.kind, "other"); assert.equal(d.filled.length, 2);
  assert.equal(adDirectionFrom(PD, 4, false).lead, "product", "nobody in the film: the product leads"); assert.equal(adDirectionFrom(PD, 4, false).acting, ""); assert.equal(adDirectionFrom({ ...PD, hush: { beat: 4, seen: "x seen" } }, 4, true).hush, undefined, "never on the last beat"); assert.equal(adDirectionFrom({ ...PD, hush: { beat: 0, seen: "" } }, 4, true).hush, undefined);
  assert.throws(() => adDirectionFrom({ ...PD, where: "a train station" }, 4, true), /`one_take\.direction\.where` must name the exact spot/); assert.throws(() => adDirectionFrom({ ...PD, around: "busy" }, 4, true), /must say who and what is around/);
  assert.throws(() => adDirectionFrom({ ...PD, sounds: ["noise"] }, 4, true), /needs 3 to 6 sounds/); assert.throws(() => adDirectionFrom({ ...PD, acting: "stressed" }, 4, true), /two or three small, true things/); assert.equal(adDirectionFrom({}, 4, true, false).where, "", "a second answer is taken as it is");
  // acting that films as a pulled face
  for (const t of ["He grimaces at the noise", "eyes squeezed shut, shoulders hunched", "her eyes are screwed tight shut", "hands clapped over his ears", "he clutches his head", "she covers her ears", "his mouth hangs open", "He gasps"]) assert.ok(bigActing(t), t);
  for (const t of ["His jaw works once, his eyes drop and close for one breath", "her hand tightens on the strap", "one slow breath out", "he presses the cup to settle it on his ear"]) assert.equal(bigActing(t), "", t);
  // a public or loud place the director emptied is sent back; an empty place the person asked for is theirs
  assert.equal(emptiedPlace("a public setting when the environment is loud", "Kai is the only person in the foreground. The platform is deliberately clear between boarding waves."), "only person"); assert.equal(emptiedPlace("a public setting when the environment is loud", PD.around), "");
  assert.equal(emptiedPlace("alone on an empty beach at dawn", "She is alone: the beach is empty"), ""); assert.equal(emptiedPlace("the bottle on a mossy rock in a forest", "Empty on purpose: mist between the pines"), "");
  // two false alarms of the first run: a train that races is nobody running; opening his eyes is not opening the product
  assert.equal(opensProduct("He opens his eyes and breathes out"), false); assert.equal(opensProduct("Commuters pouring out of the doors squeeze past him"), false); assert.equal(opensProduct("Warm light pours into the carriage"), false); assert.equal(opensProduct("She pours out the coffee"), true); assert.equal(opensProduct("She opens her hands"), false); assert.equal(opensProduct("He opens his bottle"), true); assert.equal(opensProduct("She opens it"), true);
  assert.equal(slowRun(SET, [{ id: presenter.id, at: [0, -1] }], [{ seconds: 4, cast: [presenter.id], action: "The silver train still races through the background as she stands still" }]), null); assert.ok(slowRun(SET, [{ id: presenter.id, at: [0, -1] }], [{ seconds: 4, cast: [presenter.id], action: "She runs to the post" }]));
  // light written onto the product films as a glow painted on it
  for (const t of ["The warm doorway light slides across the starlight finish", "evening light travels across the aluminium", "the cup gleams", "a glint on the steel arm", "the bottle catches the low light", "sunlight sweeps over its label"]) assert.ok(litProduct(t), t);
  for (const t of ["The camera glides round to the ear cup, 0.5 metres away", "low sun behind the bottle", "strip lights overhead", "tunnel lights streak past the window"]) assert.equal(litProduct(t), "", t);
  // a person leads: they stay in one spot with the product on them; the camera comes from nearer and the product is smaller in frame
  const CAR = { ground: { size: [40, 12] }, light: "night", parts: [{ kind: "block", label: "car floor", at: [0, 0, 0], size: [2.8, 0.05, 30] }, { kind: "pole", label: "pole", at: [0.3, 0, 0], size: [0.05, 2.1, 0.05] }, { kind: "block", label: "left seats", at: [-1.1, 0, 0], size: [0.5, 0.45, 28] }, { kind: "block", label: "right seats", at: [1.1, 0, 0], size: [0.5, 0.45, 28] }, { kind: "block", label: "product", at: [0, 1.55, 0], size: [0.2, 0.22, 0.09], color: "#e9dcc3" }],
    people: [{ id: presenter.id, name: presenter.name, color: "#f08a24", at: [0, 0] }], cameras: [{ id: "start", name: "down the car", pos: [0.4, 1.55, 11], look: [0, 1.55, 0], fov: 46 }, { id: "end", name: "on him", pos: [0.3, 1.55, 1.6], look: [0, 1.55, 0], fov: 46 }] };
  const beat = (seconds: number, action: string, cast: string[] = [presenter.id]) => shot(seconds, { camera: "mid", cast, action });
  const STORY = { ...ONE, places: [{ id: "car", name: "the subway car", describe: "the middle of a packed subway car at evening rush hour, strip lights, steel poles", set: CAR }],
    scenes: [{ place_id: "car", summary: "the shot", shots: [beat(3.5, "The camera pushes down the packed car past a man shouting into his phone to Maya standing at the pole, the green bottle in her hand"), beat(3, "Close on Maya: her jaw works once and her eyes drop as two friends laugh at a loud video behind her"), beat(4.5, "The camera glides round to the green bottle in her hand as the brakes screech"), beat(4, "It eases back; she breathes out slowly, the bottle held at her chest")] }] };
  const k = (pos: number[], at: number[] = [0, 0]) => ({ camera: { pos, look: [0, 1.55, 0], fov: 46 }, people: [{ id: presenter.id, at }] });
  const pathP = [k([0.2, 1.55, 1.4]), k([0.15, 1.56, 1.0]), k([0.5, 1.55, 0.3]), k([9, 9, 9])];
  const plan = (dir: any = PD, path: any[] = pathP, set: any = CAR) => ({ ...STORY, places: [{ ...STORY.places[0], set }], one_take: { end_people: [{ id: presenter.id, at: [0, 0] }], direction: dir, path } });
  const o = adOutlineFrom(plan(), g);
  assert.equal(o.one_take!.direction!.lead, "person"); assert.deepEqual(o.one_take!.direction!.hush, { beat: 2, seen: "the headphones seated over both his ears", kind: "headphones" }); assert.equal(o.one_take!.direction!.filled.at(-1), HUSH_NOTE, "the person is told why there is no music");
  const NEAR = { ...CAR, cameras: [{ ...CAR.cameras[0], pos: [0.4, 1.55, 8] }, CAR.cameras[1]] };
  assert.equal(adOutlineFrom(plan(PD, pathP, NEAR), g).one_take!.direction!.lead, "person", "8 metres to a person is a real approach");
  assert.throws(() => adOutlineFrom(plan({ ...PD, lead: "product" }, pathP, NEAR), g), /the camera only travels \d+ m in the whole shot[^.]*\. Start it 12 to 30 metres from the product/, "the same path is too short when the product leads");
  assert.throws(() => adOutlineFrom(plan(PD, [k([0.2, 1.55, 1.4]), k([0.15, 1.56, 1.0], [0, -6]), k([0.5, 1.55, 0.3]), k([9, 9, 9])]), g), new RegExp(`${presenter.name} leads the film with the product on them, but moves 6 m: keep them in one spot`));
  assert.throws(() => adOutlineFrom(plan(PD, pathP, { ...CAR, parts: CAR.parts.map((p) => (p.label === "product" ? { ...p, at: [0, 1.55, -4] } : p)) }), g), /the layout's "product" part is 4 m from/);
  assert.throws(() => adOutlineFrom(plan({ ...PD, acting: "She grimaces, eyes squeezed shut, then relaxes when the bottle is in her hand at last" }), g), /the acting has "grimaces" in it: that films as a pulled face/);
  const busy = { ...g, idea: "On a packed, loud subway at rush hour she is overwhelmed, then calm with the bottle" };
  assert.throws(() => adOutlineFrom(plan({ ...PD, extras: PD.extras.slice(0, 2) }), busy), /`one_take\.direction\.extras` has 2 people in it, but the place is public and busy: give 10 to 16/); assert.equal(adOutlineFrom(plan(), busy).one_take!.direction!.extras.length, 6);
  assert.throws(() => adOutlineFrom(plan({ ...PD, around: "Maya is the only person in the car, which is deliberately clear" }), busy), /`one_take\.direction\.around` says "only person", but the idea is a public, busy or loud place/);
  assert.throws(() => adOutlineFrom({ ...plan(), scenes: [{ ...STORY.scenes[0], shots: STORY.scenes[0].shots.map((x, i) => (i === 2 ? { ...x, action: "The camera glides round to the green bottle in her hand as warm light slides across its label" } : x)) }] }, g), /a beat has "light slides across" in it: light written onto the product films as a coloured glow/);
  assert.throws(() => adOutlineFrom({ ...plan(), scenes: [{ ...STORY.scenes[0], shots: STORY.scenes[0].shots.map((x, i) => (i === 1 ? { ...x, action: "Close on Maya: she clutches her head as two friends laugh at a loud video" } : x)) }] }, g), /the acting has "clutches her head" in it/);
  assert.equal(adOutlineFrom(plan({ ...PD, acting: "She grimaces, eyes squeezed shut, then relaxes when the bottle is in her hand at last" }), { ...g, idea: "She grimaces at the noise, then calm" }).one_take!.direction!.lead, "person", "a big reaction the person asked for is theirs");
  assert.equal(adOutlineFrom(plan({ ...PD, acting: "She grimaces" }), g, { opened: "note" }).one_take!.direction!.acting, "She grimaces", "a second answer is taken as it is");
  // the order: the worker is told the scene and the second the sound changes; a film that turns on the quiet has no score
  const row = filmRow({ tier: "best", seconds: 15, aspect: "9:16", look: "handheld", outline: o, music: true });
  assert.equal(hushAt(o), 6.5, "the end of beat 2"); assert.equal(hushAt(adOutlineFrom(plan({ ...PD, hush: { beat: 0, seen: "" } }), g)), null);
  const f: any = (await quoteBrandFilm(db({ film: row }).sb, "u1", { brand_id: BRAND, film_id: FILM }, PLANS as any, { admin: true, env: G, plan: "studio" as any })).options.brand_film;
  assert.deepEqual(f.one_take.direction, { lead: "person", where: PD.where, around: PD.around, sounds: PD.sounds.slice(0, 4), bed: o.one_take!.direction!.bed, acting: PD.acting, extras: o.one_take!.direction!.extras }); assert.equal(f.one_take.direction.extras.length, 6); assert.deepEqual(f.one_take.hush, { at: 6.5, seen: "the headphones seated over both his ears", kind: "headphones" }, "no settings: the kind's own (quieter and muffled, with the chime)"); assert.equal(f.music, false);
  // the person's settings for it (owner, Dec 17 2026: "it shouldn't get totally muted ... maybe adding sound effects and what not can be options that they can set")
  const set = editAdOutline(o, { hush: { level: "near_silent", chime: false } }, "Northside");
  assert.deepEqual(set.one_take!.direction!.hush, { beat: 2, seen: "the headphones seated over both his ears", kind: "headphones", level: "near_silent", chime: false }); assert.equal(set.one_take!.path!.length, o.one_take!.path!.length, "nothing else of the plan moves");
  assert.deepEqual(editAdOutline(set, { hush: { chime: true } }, "Northside").one_take!.direction!.hush, { beat: 2, seen: "the headphones seated over both his ears", kind: "headphones", level: "near_silent", chime: true }); assert.equal(editAdOutline(set, { title: "Dawn" }, "Northside").one_take!.direction!.hush!.level, "near_silent", "another edit keeps them");
  assert.equal(editAdOutline(o, { hush: { level: "loudest", chime: "yes" } }, "Northside").one_take!.direction!.hush!.level, undefined); assert.equal(editAdOutline(adOutlineFrom(plan({ ...PD, hush: { beat: 0, seen: "", kind: "other" } }), g), { hush: { chime: true } }, "Northside").one_take!.direction!.hush, undefined, "a film without such a moment has nothing to set");
  const fs2: any = (await quoteBrandFilm(db({ film: { ...row, outline: set } }).sb, "u1", { brand_id: BRAND, film_id: FILM }, PLANS as any, { admin: true, env: G, plan: "studio" as any })).options.brand_film;
  assert.deepEqual(fs2.one_take.hush, { at: 6.5, seen: "the headphones seated over both his ears", kind: "headphones", level: "near_silent", chime: false });
  const cfgH: any = adstudioConfig(floor, { admin: true, env: G }); assert.match(cfgH.hush_says.headphones, /a lot quieter and muffled, the way noise cancelling really sounds: the people around are still faintly heard\. A soft chime/); assert.deepEqual(Object.keys(cfgH.hush_says), ["headphones", "door", "underwater", "other"]);
  const quiet = filmRow({ tier: "best", seconds: 15, aspect: "9:16", outline: adOutlineFrom(plan({ ...PD, hush: { beat: 0, seen: "" } }), g), music: true });
  const fq: any = (await quoteBrandFilm(db({ film: quiet }).sb, "u1", { brand_id: BRAND, film_id: FILM }, PLANS as any, { admin: true, env: G, plan: "studio" as any })).options.brand_film;
  assert.equal(fq.music, true); assert.equal(fq.one_take.hush, undefined);
  // the page gets the imagined scene (it is shown beside the storyboard), never the camera path
  const shown: any = (await brandFilmsOf(db({ film: row }).sb, "u1", { id: BRAND } as any))[0];
  assert.equal(shown.outline.one_take.direction.where, PD.where); assert.equal("path" in shown.outline.one_take, false);
});
