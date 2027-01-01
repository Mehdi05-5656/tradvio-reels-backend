// A finished film grown into a show with its characters, 50 characters to an anime show, and asking for more (owner,
// Dec 26 2026). Nothing here calls a real engine.
import test from "node:test";
import assert from "node:assert/strict";
import { animeConfig, forgetSeries, registerAnime, seriesOf } from "../src/studio-anime-show.js";
import { FILM_CAST_MAX, forgetEpisodes, mainCast, writeEpisode } from "../src/studio-anime-episode.js";
import { forgetMoreAsked, nameOf } from "../src/studio-anime-from-film.js";
import { forgetNext, nextFrom, plainNext } from "../src/studio-anime-next.js";
import { castMax, counted, forgetBibleColumn } from "../src/studio-cartoon.js";
import { bookPose, makePose } from "../src/studio-anime-pose.js";
import { oneoffBible } from "../src/studio-anime-oneoff.js";

const ONE = "cccccccc-cccc-4ccc-8ccc-cccccccccccc", EP = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", CLIP = "11111111-1111-4111-8111-111111111111", NEW = "dddddddd-dddd-4ddd-8ddd-dddddddddddd", BIG = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ENV = { STUDIO_ANIME_ENABLED: "true", STUDIO_ANIME_STORY_CHECK: "off", STUDIO_ANIME_OPEN: "true", HIGGSFIELD_API_KEY: "h", ANTHROPIC_API_KEY: "a", FAL_KEY: "f", RESEND_API_KEY: "r", STUDIO_ALERT_EMAIL: "owner@clone8.test" };
const part = { want: "w", flaw: "f", fear: "x", filter: "y", voice: ["quick"], samples: ["Go."], poses: ["arms up"], never: ["quits"] };
const SERIES = { title: "Frozen Lake", logline: "Two rivals guard a frozen lake that wakes at night.", world: "A valley of ice.", rules: ["Ice remembers"], tone: "Cold and bold.", relationships: "They argue.", banned: ["gore"], arc: ["The lake cracks", "It wakes"],
  places: [{ name: "The lake", describe: "blue ice under a low sun", layout: "a flat 80 m disc of ice" }, { name: "The hut", describe: "a red hut in snow", layout: "a 4 m hut by the shore" }],
  cast: [{ name: "Kael", describe: "a tall man in a teal coat with a white scarf", personality: "never sits down", role: "hero", voice_of: "man", ...part }, { name: "Hooded girl", describe: "a girl in a red hood with a brass lamp", personality: "counts steps", role: "guide", voice_of: "woman", ...part }, { name: "Orla", describe: "an old keeper with a long silver braid", personality: "hums", role: "mentor", voice_of: "woman", ...part }] };
const beats = [{ from: 0, to: 5, camera: "wide", what: "x", sound: "wind", hit: true }, { from: 5, to: 10, camera: "close", what: "y", sound: "crack", hit: true }];
const sp = (cast: any[]) => ({ v: 1, premise: "p", world: "a frozen lake at dusk", art: "a", sound: "s", beats, cast });
const film = (o: any = {}) => ({ id: EP, user_id: "u1", show_id: ONE, number: 1, title: "The Lake", logline: "Two rivals fight on a frozen lake until it cracks.", mode: "action", kind: "short", seconds: 10, state: "ready", tier: "standard",
  outline: { title: "The Lake", logline: "l", seconds: 10, props: [], scenes: [], plot: { setup: "They meet.", development: "They fight.", turn: "It cracks.", payoff: "They fall." }, ref_ids: [CLIP], copy: { characters: "mix", setting: "same", story: "same" },
    screenplay: sp([{ id: "m1", label: "the teal man", look: "teal coat" }, { id: "gone", label: "the grey wolf", look: "grey" }, { id: "x1", label: "the hooded girl", look: "a girl in a red hood with a brass lamp" }, { id: "x2", label: "the old fisherman with the very long iron pole", look: "an old man, iron pole" }]), ...(o.outline ?? {}) }, ...o.row });
const job = (o: any = {}) => ({ id: "j1", user_id: "u1", status: "done", created_at: "2026-12-26", outputs: [{ kind: "video", key: "u1/j1/film.mp4", poster_key: "u1/j1/p.jpg" }], error_code: null,
  options: { anime_episode: { show_id: ONE, episode_id: EP, cast: [{ id: "m1", name: "Kael", sheet_key: "u1/kael.jpg" }, { id: "gone", name: "Ash", describe: "a grey wolf with one torn ear", sheet_key: "u1/ash.jpg", fan: "Ash Wolf" }] } },
  progress: { shown: { plan: [], parts: [], cast: [{ id: "x1", pic: "u1/j1/who-1.jpg", how: "filmed" }, { id: "x2", pic: "someone-else/j9/who.jpg", how: "filmed" }] } }, ...o });
const kael = { id: "m1", name: "Kael", describe: "a tall man in a teal coat with a white scarf", asset_id: "a1", drawn: true, job_id: "d1", added_at: "x", voice: { key: "v/k.mp3", ref_key: "v/k6.mp3", seconds: 9, describe: "low", made_at: "x" }, copied: { asset_id: CLIP, index: 0, role: "the fighter", fresh: true } };
const oneoff = () => ({ id: ONE, user_id: "u1", name: "One-off films", look: "anime", studio: "anime", state: "live", created_at: "x", updated_at: "x", cast: [structuredClone(kael)], bible: oneoffBible() });
const REF = { v: 1, kind: "video", seconds: 12, story: "s", world: "w", style: "Flat cel shading, thin brown line, two shadow tones, chalky pastel skies.", roles: [{ role: "a", does: "b", avoid: "c" }], shots: [], scenes: [{ crowd: "" }] };

function mem(o: { shows?: any[]; eps?: any[]; jobs?: any[]; failInsert?: string } = {}) {
  const t: Record<string, any[]> = { studio_shows: o.shows ?? [oneoff()], studio_episodes: o.eps ?? [film()], studio_jobs: o.jobs ?? [job()], studio_failures: [], studio_customers: [{ user_id: "u1", plan_id: "creator", status: "active" }],
    studio_assets: [{ id: "a1", user_id: "u1", object_key: "u1/kael.jpg", status: "ready", kind: "image" }, { id: "a2", user_id: "u1", object_key: "u1/ash.jpg", status: "ready", kind: "image" }, { id: CLIP, user_id: "u1", object_key: "u1/clip.mp4", status: "ready", kind: "video", probe: { animeref: REF } }] };
  const get = (r: any, c: string) => c.split(/->>?/).reduce((a, k) => a?.[k], r), files = new Map<string, Buffer>([["studio-outputs:u1/j1/who-1.jpg", Buffer.from("girl")]]); let n = 0;
  const from = (name: string) => { let rows = (t[name] ??= []).slice(), up: any = null, bad = false;
    const run = () => { if (up) for (const r of rows) Object.assign(r, structuredClone(up)); return { data: bad ? null : structuredClone(rows), error: bad ? { message: "down" } : null }; };
    const q: any = { select: () => q, eq: (c: string, v: any) => { rows = rows.filter((r) => String(get(r, c)) === String(v)); return q; }, neq: (c: string, v: any) => { rows = rows.filter((r) => get(r, c) !== v); return q; }, in: (c: string, v: any[]) => { rows = rows.filter((r) => v.includes(get(r, c))); return q; },
      not: () => q, gt: () => q, order: () => q, limit: () => q, update: (v: any) => { up = v; return q; }, insert: (v: any) => { if (o.failInsert === name) bad = true; const r = { ...(name === "studio_shows" ? { id: NEW, state: "live", created_at: "2026-12-26", updated_at: "u0" } : { id: `n${++n}` }), ...structuredClone(v) }; t[name].push(r); rows = [r]; return q; },
      maybeSingle: async () => { const r = run(); return { data: r.data?.[0] ?? null, error: r.error }; }, then: (a: any, b: any) => Promise.resolve(run()).then(a, b) }; return q; };
  const bucket = (b: string) => ({ createSignedUrl: async (k: string) => ({ data: { signedUrl: `https://s/${b}/${k}` }, error: null }), createSignedUrls: async (ks: string[]) => ({ data: ks.map((k) => ({ path: k, signedUrl: `https://s/${b}/${k}` })), error: null }),
    download: async (k: string) => (files.has(`${b}:${k}`) ? { data: new Blob([new Uint8Array(files.get(`${b}:${k}`)!)]), error: null } : { data: null, error: { message: "no file" } }), upload: async (k: string, v: any) => { files.set(`${b}:${k}`, Buffer.from(v)); return { error: null }; } });
  return { t, files, sb: { from, storage: { from: bucket }, auth: { admin: { getUserById: async () => ({ data: { user: { email: "fan@x.test" } } }) } } } as any };
}
function call(sb: any, answer: (url: string, body: any) => any) {
  const h: Record<string, any> = {}, app: any = { use: () => undefined }, sent: Array<{ url: string; body: any }> = []; for (const m of ["get", "post", "patch", "delete"]) app[m] = (p: string, f: any) => { h[`${m.toUpperCase()} ${p}`] = f; };
  const fetch: any = async (url: string, init: any = {}) => { const body = init.body ? JSON.parse(String(init.body)) : null; sent.push({ url: String(url), body }); const r = answer(String(url), body); return r instanceof Response ? r : new Response(JSON.stringify(r), { status: 200 }); };
  registerAnime(app, () => sb, { env: ENV, fetch, sleep: async () => undefined, log: () => undefined, planOf: async () => "creator" as any });
  return { sent, go: async (key: string, o: { params?: any; body?: any } = {}) => { let status = 200, body: any = null; const res: any = { status: (s: number) => { status = s; return res; }, json: (b: any) => { body = b; return res; }, setHeader: () => res };
    await h[key]({ auth: { user_id: "u1" }, params: o.params ?? {}, body: o.body ?? {}, query: {} }, res); return { status, body }; } };
}
const director = (url: string) => (/anthropic/.test(url) ? { model: "m", stop_reason: "end_turn", usage: {}, content: [{ type: "text", text: JSON.stringify(SERIES) }] } : { choices: [{ message: { content: JSON.stringify(SERIES) }, finish_reason: "stop" }], usage: { cost: 0.01 } });
const reset = () => { forgetBibleColumn(); forgetSeries(); forgetEpisodes(); forgetMoreAsked(); };
const PEOPLE = "GET /api/studio/anime/shows/:id/episodes/:episode/people", MAKE = "POST /api/studio/anime/shows", MORE = "POST /api/studio/anime/shows/:id/more-characters";

test("50 characters to an anime show, a new one too; Cartoon keeps six and the one-off films a hundred; the page is told", () => {
  assert.deepEqual([castMax({ studio: "anime", bible: null }), castMax({ bible: { anime: {} } } as any), castMax({ studio: "cartoon", bible: null }), castMax({ studio: "anime", bible: { oneoff: true } } as any)], [50, 50, 6, 100]);
  const l: any = animeConfig("creator", 0.01609).limits; assert.deepEqual([l.cast_max, l.film_cast_max, l.oneoff_cast_max], [50, 6, 100]);
});

test("the window is told who comes along: the cast, one let go since, one the film kept a picture of; never a file that is not theirs", async () => {
  reset(); const { sb } = mem(), c = call(sb, director), r = await c.go(PEOPLE, { params: { id: ONE, episode: EP } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.people.map((p: any) => [p.id, p.name, p.drawn, p.picture]), [["m1", "Kael", true, "https://s/studio-uploads/u1/kael.jpg"], ["gone", "Ash", true, "https://s/studio-uploads/u1/ash.jpg"],
    ["x1", "Hooded girl", true, "https://s/studio-outputs/u1/j1/who-1.jpg"], ["x2", "Old fisherman", false, null]]);
  assert.deepEqual([r.body.idea, r.body.genre, r.body.look.kind], ["Two rivals fight on a frozen lake until it cracks.", "shonen_action", "clip"]); assert.equal(c.sent.length, 0, "nothing is asked or paid for");
});

test("the show is made with the film's characters in it, in the film's look, and the series is written around them", async () => {
  reset(); const { sb, t, files } = mem(), c = call(sb, director), idea = "Two rivals fight on a frozen lake until it cracks.";
  const r = await c.go(MAKE, { body: { idea, style: "film", from: { show_id: ONE, episode_id: EP, cast: [{ id: "m1", name: "Kael Stone" }, { id: "gone" }, { id: "x1" }, { id: "x2", name: "Bo" }] } } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const made = t.studio_shows.find((s) => s.id === NEW)!;
  assert.deepEqual(made.cast.map((m: any) => [m.name, m.asset_id && true]), [["Kael Stone", true], ["Ash", true], ["Hooded girl", true]]);
  const [k, ash, girl] = made.cast;
  assert.ok(k.id !== "m1" && k.asset_id === "a1" && k.voice.key === "v/k.mp3" && !k.copied && k.whole, "same picture and voice, and no longer a film-only character"); assert.equal(counted(made.cast).length, 3);
  assert.deepEqual([ash.asset_id, ash.fan, ash.as_drawn], ["a2", "Ash Wolf", true]);
  const pic = t.studio_assets.find((a) => a.id === girl.asset_id)!; assert.deepEqual([files.get(`studio-uploads:${pic.object_key}`)!.toString(), girl.whole, girl.describe], ["girl", undefined, "a girl in a red hood with a brass lamp"]);
  const st = seriesOf(made)!.style!; assert.equal(st.id, "own"); assert.match(st.bible, /Flat cel shading, thin brown line/); assert.deepEqual(st.refs, [{ id: CLIP, key: "u1/clip.mp4", kind: "video" }]);
  const words = JSON.stringify(c.sent.map((x) => x.body)); assert.match(words, /already drawn and must stay in the cast exactly as they are: Kael Stone: a tall man/); assert.match(words, /THE FILM THIS SERIES GROWS FROM is already made/); assert.match(words, /have no picture yet[^"]*Bo: an old man, iron pole/);
  assert.ok(!c.sent.some((x) => /queue\.fal|nano|seedream/.test(x.url)), "nothing is drawn");
  assert.deepEqual(made.bible.characters.map((x: any) => x.id), [girl.id], "the part the series wrote for one who came along is kept"); assert.equal(girl.personality, "counts steps");
  assert.deepEqual(t.studio_shows.find((s) => s.id === ONE)!.cast, [kael], "the one-off films are untouched"); assert.equal(r.body.show.cast.length, 3);
});

test("left out means left out; another look can be chosen; a film in SEKAI's own drawing gives a show drawn the same way", async () => {
  reset(); const a = mem(), r = await call(a.sb, director).go(MAKE, { body: { idea: "Two rivals fight on a frozen lake.", style: "ronin", from: { show_id: ONE, episode_id: EP, cast: [{ id: "x1" }] } } });
  assert.equal(r.status, 201, JSON.stringify(r.body)); const m = a.t.studio_shows.find((s) => s.id === NEW)!; assert.deepEqual([m.cast.map((x: any) => x.name), seriesOf(m)!.style!.id], [["Hooded girl"], "ronin"]);
  reset(); const b = mem({ eps: [film({ outline: { ref_ids: undefined, copy: undefined } })] }), r2 = await call(b.sb, director).go(MAKE, { body: { idea: "Two rivals fight on a frozen lake.", from: { show_id: ONE, episode_id: EP } } });
  assert.equal(r2.status, 201, JSON.stringify(r2.body)); assert.equal(seriesOf(b.t.studio_shows.find((s) => s.id === NEW)!)!.style, undefined);
});

test("a series that does not come out leaves no empty show behind; a film not made yet is refused; a show without a film is made as before", async () => {
  reset(); const a = mem(), bad = call(a.sb, (url) => (/anthropic/.test(url) ? { model: "m", stop_reason: "end_turn", usage: {}, content: [{ type: "text", text: "{}" }] } : { choices: [{ message: { content: "{}" } }], usage: {} }));
  const r = await bad.go(MAKE, { body: { idea: "Two rivals fight on a frozen lake.", from: { show_id: ONE, episode_id: EP } } }); assert.ok(r.status >= 500, String(r.status)); assert.equal(a.t.studio_shows.find((s) => s.id === NEW)!.state, "removed");
  reset(); const b = mem({ jobs: [job({ status: "running" })] }); assert.equal((await call(b.sb, director).go(PEOPLE, { params: { id: ONE, episode: EP } })).body.error, "film_not_made");
  reset(); const c = mem(), plain = await call(c.sb, director).go(MAKE, { body: { idea: "Two rivals fight on a frozen lake.", style: "ronin" } }); assert.equal(plain.status, 201, JSON.stringify(plain.body)); assert.deepEqual(c.t.studio_shows.find((s) => s.id === NEW)!.cast, []);
  assert.equal((await call(c.sb, director).go(MAKE, { body: { idea: "Two rivals fight on a frozen lake.", style: "film" } })).body.error, "anime_style", "the film's look needs a film");
});

const people = (n: number) => Array.from({ length: n }, (_v, i) => ({ id: `p${i}`, name: `Person ${i}`, describe: "someone in a coat", asset_id: `a${i}`, drawn: true }));
test("a film of a big show is written with six at most: the ones picked, else the ones its films use most; six or fewer go as before", async () => {
  assert.deepEqual(mainCast(people(6), [{ outline: { screenplay: { cast: [{ id: "p5" }] } } }]).length, 6); assert.equal(FILM_CAST_MAX, 6);
  assert.deepEqual(mainCast(people(50), [{ outline: { screenplay: { cast: [{ id: "p40" }, { id: "p9" }] } } }, { outline: { screenplay: { cast: [{ id: "p40" }] } } }, { outline: {} }]).map((p) => p.id), ["p0", "p1", "p2", "p3", "p9", "p40"]);
  reset(); const show: any = { id: BIG, user_id: "u1", name: "Big", studio: "anime", cast: people(50), bible: { ...oneoffBible(), oneoff: undefined, anime: { genre: "shonen_action", idea: "i", arc: [], proposed: [], places: [{ id: "p", name: "n", describe: "d", layout: "l" }] } } };
  const { sb } = mem({ shows: [show], eps: [] }), asks: string[] = [], d: any = { env: ENV, log: () => undefined, sleep: async () => undefined, fetch: async (_u: string, i: any) => { asks.push(String(i.body)); return new Response(JSON.stringify({ choices: [{ message: { content: "{}" } }], usage: {} })); } };
  await assert.rejects(writeEpisode(sb, d, "u1", show, "creator", { kind: "short", seconds: 15, note: "a chase", cast_ids: people(7).map((p) => p.id) } as any, 0.016), /Up to 6 characters in one film/); assert.equal(asks.length, 0);
  await assert.rejects(writeEpisode(sb, d, "u1", show, "creator", { kind: "short", seconds: 15, note: "a chase" } as any, 0.016)); assert.equal(new Set(asks[0].match(/Person \d+/g)).size, 6);
});

test("asking for more than 50: the owner is emailed with who, which show, how many and why; once a day; kept when the email fails; said when nothing worked", async () => {
  reset(); const show = { ...oneoff(), id: BIG, name: "Big Show", cast: people(50), bible: { anime: { genre: "shonen_action" } } }, ask = { params: { id: BIG }, body: { want: 80, message: "A school of eighty students, each with a face." } };
  const a = mem({ shows: [show] }), c = call(a.sb, () => ({ id: "mail1" }));
  assert.equal((await c.go(MORE, { ...ask, body: { ...ask.body, want: 50 } })).body.error, "more_want"); assert.equal((await c.go(MORE, { ...ask, body: { want: 80, message: "pls" } })).body.error, "more_why"); assert.equal(c.sent.length, 0);
  assert.deepEqual((await c.go(MORE, ask)).body, { sent: true });
  assert.deepEqual([c.sent[0].url, c.sent[0].body.to], ["https://api.resend.com/emails", ["owner@clone8.test"]]); assert.match(c.sent[0].body.text, /Who: fan@x\.test \(creator plan\)\nShow: Big Show\nCharacters now: 50 of 50\nThey want: 80[\s\S]*A school of eighty students/);
  assert.deepEqual((await c.go(MORE, ask)).body, { sent: true, again: true }); assert.equal(c.sent.length, 1);
  reset(); const b = mem({ shows: [show] }), down = call(b.sb, () => new Response("{}", { status: 500 })); assert.deepEqual((await down.go(MORE, ask)).body, { sent: true }); assert.match(b.t.studio_failures[0].detail, /50 characters and they want 80/);
  reset(); const n = mem({ shows: [show], failInsert: "studio_failures" }), none = await call(n.sb, () => new Response("{}", { status: 500 })).go(MORE, ask); assert.equal(none.status, 502); assert.match(none.body.detail, /did not go through/);
});

test("a name from a label is short, plain and cut at a word", () => {
  assert.deepEqual(["the straw-hat boy", "A man", "the extraordinarily tall silver-armoured knight", ""].map(nameOf), ["Straw-hat boy", "Man", "Extraordinarily tall", "Someone"]);
});

test("a whole figure is only cut out for the stage: nothing is drawn or paid for again", async () => {
  const urls: string[] = [], kept = new Map<string, Buffer>(), sb: any = { storage: { from: () => ({ upload: async (k: string, v: any) => { kept.set(k, v); return { error: null }; } }) } };
  const fetch: any = async (u: string, i: any = {}) => { urls.push(u); if (i.method === "POST") return new Response(JSON.stringify({ request_id: "r", status_url: "https://queue.fal.run/x/requests/r/status", response_url: "https://queue.fal.run/x/requests/r" })); return new Response(u.endsWith("/status") ? JSON.stringify({ status: "COMPLETED" }) : u.endsWith("/r") ? JSON.stringify({ image: { url: "https://cdn/cut.png" } }) : "png"); };
  const r = await makePose(sb, { env: { FAL_KEY: "k" }, fetch, sleep: async () => undefined, trim: async (b) => b }, { sheetUrl: "https://s/girl.jpg", n: 0, key: "u1/poses/s/m", cutOnly: true });
  assert.deepEqual([r.key, r.cutout, [...kept.keys()]], ["u1/poses/s/m.png", true, ["u1/poses/s/m.png"]]); assert.ok(urls.some((u) => /birefnet/.test(u)) && !urls.some((u) => /nano-banana/.test(u)));
  assert.doesNotThrow(() => bookPose({ user_id: "u1", ref: "x", note: "n", cutout: true, cutOnly: true }));
});

const NEXT_KEY = "POST /api/studio/anime/shows/:id/episodes/:episode/next", P = { params: { id: ONE, episode: EP } };
const ideasOf = (n: number, tag = "") => ({ ideas: Array.from({ length: n }, (_, i) => ({ title: `Way ${tag}${i + 1}`, idea: `Kael finds the brass lamp under the ice — and Ash Wolf wants it back before dawn ${i}.` })) });
const claude = (v: any) => ({ model: "m", stop_reason: "end_turn", usage: {}, content: [{ type: "text", text: JSON.stringify(v) }] });
test("what happens next is offered: four ways on from this film, asked once, four others on request, nobody left out is in them", async () => {
  reset(); forgetNext(); const { sb } = mem(), c = call(sb, () => claude(ideasOf(5)));
  const r = await c.go(NEXT_KEY, P); assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.ideas.length, 4); assert.ok(!r.body.plain); assert.ok(!/[—–]/.test(r.body.ideas[0].idea));
  const said = JSON.stringify(c.sent[0].body); for (const w of ["The Lake", "Kael", "Ash", "They fall."]) assert.ok(said.includes(w), w);
  await c.go(NEXT_KEY, P); assert.equal(c.sent.length, 1, "kept, not paid for twice");
  await c.go(NEXT_KEY, { ...P, body: { seen: r.body.ideas.map((x: any) => x.title) } }); assert.equal(c.sent.length, 2); assert.match(JSON.stringify(c.sent[1].body), /Already offered/);
  await c.go(NEXT_KEY, { ...P, body: { cast: [{ id: "m1" }] } }); assert.equal(c.sent.length, 3); assert.match(JSON.stringify(c.sent[2].body), /Not in the series, so in no idea: Ash, Hooded girl/);
});
test("no answer from the writer, a refused idea or too many asks: the plain ones stand in, with the film's own names, and the next ask tries again", async () => {
  reset(); forgetNext(); const { sb } = mem(); let up = false; const c = call(sb, () => (up ? claude(ideasOf(4)) : new Response("x", { status: 500 })));
  const r = await c.go(NEXT_KEY, P); assert.equal(r.status, 200); assert.equal(r.body.plain, true); assert.equal(r.body.ideas.length, 4); assert.ok(r.body.ideas.every((x: any) => /Kael|Ash/.test(x.idea) && x.idea.length <= 600));
  up = true; assert.ok(!(await c.go(NEXT_KEY, P)).body.plain, "a failed answer is not kept");
  assert.deepEqual(nextFrom({ ideas: [{ title: "Hot", idea: "They have sex on the frozen lake while everybody is watching them." }, { title: "", idea: "x" }] }), []);
  assert.equal(plainNext(["Kael"], "The Lake").length, 4); assert.ok(plainNext([], "The Lake").every((x) => x.idea.length > 30));
  for (let i = 0; i < 25; i++) await c.go(NEXT_KEY, { ...P, body: { seen: [`t${i}`] } });
  const many = await c.go(NEXT_KEY, { ...P, body: { seen: ["z"] } }); assert.equal(many.status, 429); assert.match(many.body.detail, /Pick one/);
});
test("the look is never asked for: the person's clip is shown and becomes the show's look; one deleted since is said", async () => {
  reset(); const a = mem(), r = await call(a.sb, director).go(PEOPLE, P);
  assert.equal(r.body.look.kind, "clip"); assert.equal(r.body.look.media, "video"); assert.match(r.body.look.url, /studio-uploads\/u1\/clip\.mp4/);
  const b = mem(); b.t.studio_assets = b.t.studio_assets.filter((x) => x.id !== CLIP); const g = await call(b.sb, director).go(PEOPLE, P);
  assert.deepEqual(g.body.look, { kind: "sekai", clip_gone: true });
});
