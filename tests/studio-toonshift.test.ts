// Toonshift (owner, Dec 23 2026): a clip of real people becomes animation. No real engine is called; ffmpeg is real.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { aloneParts, forgetToonReads, insideOf, linesOf, partOf, readToonClip, sameShot, sayExactly, screenRealPeople, TOON_USD, toonExtraUsd, toonFilmOf, toonForPage, toonPrices, toonSameSeconds, toonshiftOpen, toonWriterWords, turnsOf, viewsFrom } from "../src/studio-toonshift.js";
import { quoteAnimeEpisode } from "../src/studio-anime-order.js";
import { screenplayAsk, screenplayNames, screenplayNameFaults } from "../src/studio-anime-screenplay.js";
import { forgetBibleColumn } from "../src/studio-cartoon.js";
import { screenplayCredits } from "../src/studio-anime.js";
import { PLANS } from "../src/studio.js";
import { creditValueFloor, creditsForCost } from "../src/studio-pricing.js";

const CLIP = "11111111-1111-4111-8111-111111111111", SHOW = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", EP = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", PIC = "22222222-2222-4222-8222-222222222222", FLOOR = creditValueFloor(PLANS);
const ENV: any = { STUDIO_ANIME_ENABLED: "true", STUDIO_ANIME_STORY_CHECK: "off", STUDIO_ANIME_OPEN: "true", FAL_KEY: "f", HIGGSFIELD_API_KEY: "h", ANTHROPIC_API_KEY: "a", STUDIO_TOONSHIFT: "open" };
const get = (o: any, path: string) => path.split(/->>?/).reduce((a, k) => a?.[k], o);
function db(t: Record<string, any[]>, link = (k: string) => k) {
  const files = new Map<string, Buffer>();
  const from = (name: string) => { let rows = (t[name] ??= []).slice(), patch: any = null; const run = () => { if (patch) for (const r of rows) Object.assign(r, structuredClone(patch)); return structuredClone(rows); };
    const q: any = { select: () => q, order: () => q, limit: () => q, eq: (c: string, v: any) => { rows = rows.filter((r) => get(r, c) === v); return q; }, neq: (c: string, v: any) => { rows = rows.filter((r) => get(r, c) !== v); return q; }, in: (c: string, v: any[]) => { rows = rows.filter((r) => v.includes(get(r, c))); return q; }, is: () => q, not: () => q,
      update: (v: any) => { patch = v; return q; }, insert: (v: any) => { t[name].push(v); rows = [v]; return q; }, maybeSingle: async () => ({ data: run()[0] ?? null, error: null }), single: async () => ({ data: run()[0] ?? null, error: null }), then: (f: any, g: any) => Promise.resolve({ data: run(), error: null }).then(f, g) }; return q; };
  return { t, files, sb: { from, storage: { from: (b: string) => ({ upload: async (k: string, v: any) => { files.set(`${b}:${k}`, Buffer.from(v)); return { error: null }; }, createSignedUrl: async (k: string) => ({ data: { signedUrl: link(k) }, error: null }) }) } } as any };
}
const person = (o: any = {}) => ({ role: "the one in the blue hat", looks: "a man of about 30, blue hat, checked shirt", does: "talks fast and leans in", face: "clear", at: 1, box: [0, 0, 1, 1], crop_key: "u1/toonshift/c/p1.jpg", asset_id: PIC, talk_s: 6, voice_key: "u1/toonshift/c/p1-voice.mp3", ...o });
const read = (o: any = {}): any => ({ v: 1, asset_id: CLIP, from: 2, to: 11, clip_s: 20, shape: "9:16", cam: null, inside: { x: 0, y: 0.1, w: 1, h: 0.8 }, cuts: [1, 4], animated: false, story: "Two men argue in a car.", place: "A car at night.", captions: true, words: "why are you telling me this", lines: [{ who: 0, from: 0.4, to: 1.6, text: "Why are you telling me this?" }], said: [{ t: "Why", a: 0.4, b: 0.6 }, { t: "this?", a: 1.2, b: 1.6 }], minors: 0, people: [person()], notes: [], ...o });
const clip = (o: any = {}) => ({ id: CLIP, user_id: "u1", kind: "video", status: "ready", object_key: "u1/clip.mp4", bytes: 5000, probe: { duration: 20, toonshift: read() }, ...o });

test("who has it: admins until the switch says open; off means nobody", () => {
  assert.equal(toonshiftOpen({}, false), false); assert.equal(toonshiftOpen({}, true), true); assert.equal(toonshiftOpen({ STUDIO_TOONSHIFT: "open" }), true); assert.equal(toonshiftOpen({ STUDIO_TOONSHIFT: "off" }, true), false);
});

test("the part used stays inside the clip and its limits", () => {
  assert.deepEqual(partOf(9.08), { from: 0, to: 9.08 }); assert.deepEqual(partOf(100), { from: 0, to: 30 }); assert.deepEqual(partOf(100, 50, 90), { from: 50, to: 80 }); assert.deepEqual(partOf(100, 99.5), { from: 97, to: 100 }); assert.deepEqual(partOf(20, -4, "x"), { from: 0, to: 20 });
  assert.throws(() => partOf(2), /under 3 seconds/);
});

test("a voice is taken only from where nobody else talks", () => {
  const w = (speaker: string, start: number, end: number) => ({ text: "x", start, end, speaker }) as any;
  const turns = turnsOf([w("a", 0, 1), w("a", 1.2, 3), w("b", 2.5, 4), w("a", 5, 9), w("b", 6, 6.5)]); assert.equal(turns.length, 4);
  const parts = aloneParts(turns, "a"); for (const [s, e] of parts) assert.ok(!(s < 4 && e > 2.5) && !(s < 6.5 && e > 6), JSON.stringify(parts)); assert.ok(aloneParts(turns, "a", 2).reduce((n, [s, e]) => n + e - s, 0) <= 2.01);
});

test("bands above and below, or at the sides, are found; a full picture has none", () => {
  const W = 90, H = 160, n = 4, make = (inside: (x: number, y: number) => boolean) => { const g = new Uint8Array(W * H * n); for (let i = 0; i < g.length; i++) { const x = i % W, y = Math.floor(i / W) % H; g[i] = inside(x, y) ? 130 + Math.round(40 * Math.sin(x / 3) + 30 * Math.sin(y / 9 + Math.floor(i / (W * H)))) : 12; } return g; };
  const v = insideOf(make((_x, y) => y >= 24 && y < 136), W, H)!; assert.ok(Math.abs(v.y - 0.15) < 0.02 && Math.abs(v.h - 0.7) < 0.03 && v.w === 1, JSON.stringify(v));
  const h = insideOf(make((x) => x >= 18 && x < 72), W, H)!; assert.ok(Math.abs(h.x - 0.2) < 0.03 && h.h === 1, JSON.stringify(h)); assert.equal(insideOf(make(() => true), W, H), null);
});

test("the price: what only real people need, over the film's own", () => {
  const p = toonPrices(read(), FLOOR); assert.equal(p.same_s, 10, "never under the shortest film"); assert.equal(toonSameSeconds({ from: 0, to: 23.4 }), 24); assert.equal(p.extra.after, creditsForCost(TOON_USD.lead, FLOOR)); assert.equal(p.extra.same, creditsForCost(TOON_USD.open + TOON_USD.real, FLOOR)); assert.equal(p.extra.new, creditsForCost(TOON_USD.open, FLOOR)); assert.equal(p.talks, true);
  assert.equal(toonPrices(read({ said: [] }), FLOOR).extra.same, creditsForCost(TOON_USD.open, FLOOR), "nobody talks: no recording to go on"); assert.equal(p.lead_s, 9); assert.ok(p.person > 0);
});

test("what is said becomes lines one shot can hold, each with who says it", () => {
  const w = (text: string, start: number, end: number, speaker = "a") => ({ text, start, end, speaker }) as any;
  const l = linesOf([w("You", 0, 0.2), w("drink,", 0.3, 0.5), w("bro?", 0.6, 0.9), w("Yeah,", 1.0, 1.2), w("bro.", 1.3, 1.5), w("Why?", 1.6, 2, "b"), w("So", 4, 4.2, "b")], (s) => (s === "a" ? 0 : null));
  assert.deepEqual(l.map((x) => [x.who, x.text]), [[0, "You drink, bro?"], [0, "Yeah, bro."], [null, "Why?"], [null, "So"]]); assert.deepEqual([l[1].from, l[1].to], [1, 1.5]);
  const long = linesOf(Array.from({ length: 60 }, (_x, i) => w("word", i * 0.3, i * 0.3 + 0.25)), () => 0); assert.ok(long.length >= 4 && long.every((x) => x.to - x.from <= 4.6), JSON.stringify(long.map((x) => x.to - x.from))); assert.equal(long.map((x) => x.text).join(" ").split(" ").length, 60, "no word lost");
});

test("the clip staged again says exactly the clip's lines, in order, by who says them", () => {
  const lines = [{ who: 0, from: 0, to: 1, text: "You drink, bro?" }, { who: 1, from: 1.2, to: 2, text: "Why are you telling me this?" }], names = [{ id: "m1" }, { id: "m2" }], B = (...t: Array<[string, string] | null>) => t.map((x) => (x ? { line: { who: x[0], text: x[1], how: "sly" } } : {})) as any[];
  const good = B(["m1", "you drink bro"], null, ["m1", "Why are you telling me this"]); assert.deepEqual(sayExactly(good, lines, names), []); assert.deepEqual([good[0].line.text, good[2].line.who, good[2].line.text, good[2].line.how], ["You drink, bro?", "m2", "Why are you telling me this?", "sly"]);
  assert.match(sayExactly(B(["m1", "You drink, bro?"]), lines, names)[0], /1 lines and the clip has 2/); const bad = B(["m1", "Do you drink alcohol?"], ["m2", "Why are you telling me this?"]); assert.match(sayExactly(bad, lines, names)[0], /line 1 must be "You drink, bro\?"/); assert.equal(bad[0].line.text, "Do you drink alcohol?", "nothing touched when it is wrong");
  assert.deepEqual(sayExactly([{}, {}], [], names), []); assert.equal(sayExactly(B(["m1", "Hey"]), [], names).length, 1, "a silent clip stays silent");
});

test("someone named after what they wear can be described by it; a real name still never reaches the engine", () => {
  const c = { id: "m1", describe: "A man in a pale blue knit cap and a checked shirt", person: true, role: "the one in the blue beanie" };
  assert.deepEqual(screenplayNames([{ ...c, name: "Blue beanie" }]).written, []); assert.ok(screenplayNames([{ ...c, name: "Mehdi" }]).written.includes("Mehdi")); assert.ok(screenplayNames([{ ...c, name: "Blue beanie", person: false }]).written.length, "someone invented is unchanged");
});

// (Dec 26 2026: a character called "The Blond Warrior": three films thrown away because their hair was called blond)
test("a character named after their looks can have those looks; the famous name behind them is still caught", () => {
  const cast: any = [{ id: "m1", name: "The Blond Warrior", fan: "Naruto Uzumaki", describe: "golden-blond hair", canon: { source: "Naruto Uzumaki (naruto.fandom.com)", moves: [{ name: "Rasengan" }] } }], names = screenplayNames(cast);
  const sp = (what: string): any => ({ premise: "The blond fighter meets the dark-haired swordsman.", world: "a canyon", cast: [{ id: "m1", label: "the golden-blond fighter", look: "spiky blond hair" }], beats: [{ camera: "low", what, sound: "wind" }] });
  assert.deepEqual(screenplayNameFaults(sp("the blond fighter leaps, freckled and fanged"), names), []);
  for (const bad of ["then Naruto leaps", "naruto leaps", "he throws a rasengan", "the Blond Warrior leaps", "Uzumaki falls"]) assert.equal(screenplayNameFaults(sp(bad), names).length, 1, bad);
});

test("whole clip in anime: a film like the others, with the clip's lines, its length and its own recording; everyone who talks is in it", async () => {
  const { sb } = db({ studio_assets: [clip()] }), raw = { kind: "same", asset_id: CLIP, look: "sakuga", consent: true }, me = [{ id: "m1", name: "Blue", photo: { asset_id: PIC } }];
  const r = await toonFilmOf(sb, "u1", raw, "", me); assert.equal(r.keep.said?.length, 2); assert.deepEqual([r.same?.seconds, r.same?.talks], [10, true]); assert.match(r.words, /id m1 is the one in the blue hat[\s\S]*1\. 0\.4-1\.6 s, id m1: "Why are you telling me this\?"/); assert.doesNotMatch(r.words, /WINNING BLOW|GIVEN PICTURE/);
  await assert.rejects(toonFilmOf(sb, "u1", raw, "", []), /talks in this clip, so they have to be in it/); assert.equal((await toonFilmOf(sb, "u1", { ...raw, who: [{ index: 0, id: "m9" }] }, "", [{ id: "m9", name: "Other" }])).words.includes("id m9 is"), true, "someone picked to play them");
  const quiet = await toonFilmOf(db({ studio_assets: [clip({ probe: { toonshift: read({ lines: [], said: [] }) } })] }).sb, "u1", raw, "", me); assert.equal(quiet.same?.talks, false); assert.match(quiet.words, /NOBODY TALKS/); assert.equal(quiet.keep.said, undefined);
});

test("real people: action and comedy go through, sexual or degrading words do not", () => {
  for (const ok of ["he tips him over the edge and they fight in Antarctica", "they strip the engine", "a shirt flies off the line", "he slaves away", "he powers up and punches the car"]) assert.equal(screenRealPeople(ok), null, ok);
  for (const no of ["they kiss", "he is stripped naked", "she twerks", "he urinates on him"]) assert.match(String(screenRealPeople(no)), /real people/, no);
});

test("real, then anime: the writer is told where the film starts, and nothing is kept that the page should not have", async () => {
  const { sb } = db({ studio_assets: [clip()] }), raw = { kind: "after", asset_id: CLIP, look: "sakuga", consent: true };
  const r = await toonFilmOf(sb, "u1", raw, "they fight in Antarctica"); assert.deepEqual(r.keep, { kind: "after", asset_id: CLIP, from: 2, to: 11, look: "sakuga" });
  assert.match(r.words, /STARTS ON A GIVEN PICTURE[\s\S]*A car at night[\s\S]*why are you telling me this/); assert.match(r.words, /talks fast and leans in/);
  const fresh = await toonFilmOf(sb, "u1", { ...raw, kind: "new" }, "x"); assert.doesNotMatch(fresh.words, /GIVEN PICTURE/); assert.match(screenplayAsk({ cast: [], start: r.words, note: "they fight", seconds: 15 }), /GIVEN PICTURE[\s\S]*What the person wants: they fight/);
  await assert.rejects(toonFilmOf(sb, "u1", { ...raw, consent: false }, "x"), /Tick that/); await assert.rejects(toonFilmOf(sb, "u1", raw, "they kiss"), /real people/); await assert.rejects(toonFilmOf(sb, "someone", raw, "x"), /not in your library/);
});

test("real, then anime, ordered: the real part goes to the worker and is in the price; a film without it is unchanged", async () => {
  const outline = (toon?: any) => ({ title: "T", scenes: [], seconds: 15, look_id: "sakuga", screenplay: { v: 1, cast: [{ id: "m1", label: "the man", look: "x" }], beats: [] }, ...(toon ? { toon } : {}) });
  const show = { id: SHOW, user_id: "u1", name: "One-off films", look: "anime", studio: "anime", state: "live", created_at: "x", updated_at: "x", cast: [{ id: "m1", name: "Blue", describe: "a man", asset_id: PIC, drawn: true, added_at: "x", photo: { asset_id: PIC, look: "sakuga" } }], bible: { oneoff: true, logline: "", world: "", rules: [], characters: [], anime: { genre: "shonen_action", proposed: [], places: [], season: [], voices: "characters" } } };
  const ask = (toon: any, env: any = ENV, probe: any = {}) => { forgetBibleColumn(); return quoteAnimeEpisode(db({ studio_shows: [structuredClone(show)], studio_assets: [clip({ probe: { toonshift: read(probe) } }), { id: PIC, user_id: "u1", kind: "image", status: "ready", object_key: "u1/p.jpg", probe: { views: ["u1/p-v2.jpg", "u1/p-v3.jpg"] } }], studio_jobs: [], studio_episodes: [{ id: EP, user_id: "u1", show_id: SHOW, number: 1, title: "T", mode: "acted", tier: "standard", minutes: null, seconds: 15, kind: "short", aspect: "9:16", language: "en", state: "outline", outline: outline(toon) }] }).sb, "u1", { show_id: SHOW, episode_id: EP }, PLANS, { admin: false, env, plan: "creator" as any }) as any; };
  const same = await ask({ kind: "same", asset_id: CLIP, from: 2, to: 11, look: "sakuga", said: read().said }), S = same.options.anime_episode; assert.deepEqual([S.toon, S.real.clip_key, S.real.from, S.real.seconds, S.real.words.length], ["same", "u1/clip.mp4", 2, 9, 2]); assert.deepEqual(S.opening.people, [{ id: "m1", keys: ["u1/p.jpg", "u1/p-v2.jpg"] }]); assert.ok(S.opening.look.sheet); assert.match(same.summary, /your clip's own sound/);
  assert.equal(same.credits, screenplayCredits("standard", 15, FLOOR, true) + creditsForCost(toonExtraUsd("same", true), FLOOR)); const fresh = (await ask({ kind: "new", asset_id: CLIP, from: 2, to: 11, look: "sakuga" })).options.anime_episode; assert.ok(fresh.opening && !fresh.real && !fresh.lead);
  const keep = { kind: "after", asset_id: CLIP, from: 2, to: 11, look: "sakuga" }, plain = await ask(undefined), q = await ask(keep), lead = q.options.anime_episode.lead;
  assert.equal(plain.credits, screenplayCredits("standard", 15, FLOOR, true)); assert.equal(plain.options.anime_episode.lead, undefined); assert.equal(q.credits, plain.credits + creditsForCost(TOON_USD.lead, FLOOR)); assert.ok(Math.abs(q.options.usd - plain.options.usd - TOON_USD.lead) < 0.011);
  assert.deepEqual([lead.clip_key, lead.from, lead.seconds, lead.bands, lead.look.id], ["u1/clip.mp4", 2, 9, true, "sakuga"]); assert.match(q.summary, /^9 s of your real clip, then/);
  const long = await ask({ ...keep, from: 0, to: 30 }); assert.deepEqual([long.options.anime_episode.lead.from, long.options.anime_episode.lead.seconds], [15, 15], "a long part: its last 15 s"); assert.equal((await ask({ ...keep, kind: "new" })).options.anime_episode.lead, undefined);
  await assert.rejects(ask(keep, { ...ENV, STUDIO_TOONSHIFT: "" }), /opens soon/);
});

test("how each person sounds goes to the writer, so someone who says too little to copy still gets a voice like theirs", () => {
  const p = { role: "the one in grey", looks: "", does: "stares", sounds: "a young man, higher and slightly nasal, deadpan" }, w = toonWriterWords("new", { place: "", story: "", words: "", people: [p, { ...p, role: "the one in blue", sounds: "" }] } as any);
  assert.match(w, /How they SOUND[^\n]*the one in grey: a young man, higher/); assert.doesNotMatch(w, /SOUND[^\n]*the one in blue/); assert.match(w, /THE WINNING BLOW is the WINNER'S moment[\s\S]*WHEN THEY TRADE BLOWS[\s\S]*WHOEVER LOSES is a real person too/); assert.doesNotMatch(toonWriterWords("new", { place: "", story: "", words: "", people: [{ ...p, sounds: undefined }] } as any), /SOUND/);
});

test("a clip read: the bands are found, each person is cut out and kept, a second read costs nothing, and someone under 18 is left out", async () => {
  const dir = mkdtempSync(join(tmpdir(), "toon-")), file = join(dir, "c.mp4"); forgetToonReads();
  try {
    execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=360x480:r=24:d=4", "-f", "lavfi", "-i", "sine=f=300:d=4", "-vf", "pad=360:640:0:80:black,format=yuv420p", "-c:v", "libx264", "-c:a", "aac", "-shortest", file]);
    const asks: any[] = [], person1 = { role: "the one in blue", looks: "a man, blue shirt, short hair", does: "talks", under_18: false, face: "clear", at: 1, box: [0.1, 0.1, 0.5, 0.8], voice: "speaker_0" };
    const fetch: any = async (_u: string, init: any) => { const b = JSON.parse(init.body), name = b.response_format.json_schema.name; asks.push([name, b]); const a = name === "people" ? { people: [person1, { ...person1, role: "a kid", under_18: true, voice: "speaker_1" }], story: "They talk.", place: "A room.", captions: false, animated: false, sexual: false } : { people: [] }; return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(a) } }], usage: { cost: 0.01 } }), { status: 200 }); };
    const words = [0, 1, 2, 3].map((i) => ({ text: "hello", start: i, end: i + 0.8, speaker: "speaker_0" })), d: any = { env: { ...ENV }, fetch, log: () => undefined, hear: async () => words, layout: async () => null };
    const x = db({ studio_assets: [clip({ probe: { duration: 4, poster_key: "keep" } })], studio_costs: [] }, () => file), r = await readToonClip(x.sb, d, "u1", { asset_id: CLIP });
    assert.equal(r.people.length, 1); assert.equal(r.said.length, 4); assert.ok(r.lines.length >= 1 && r.lines.every((l) => l.who === 0), JSON.stringify(r.lines)); assert.equal(r.minors, 1); assert.match(r.notes.join(" "), /looks under 18, so we left them out/); assert.ok(r.inside && Math.abs(r.inside.y - 0.125) < 0.02, JSON.stringify(r.inside)); assert.ok(r.people[0].voice_key && r.people[0].talk_s >= 3);
    const pic = x.t.studio_assets.find((a) => a.kind === "image"); assert.equal(pic.id, r.people[0].asset_id); assert.equal(pic.probe.toonshift_of, CLIP); assert.ok(x.files.has(`studio-uploads:${pic.object_key}`)); assert.equal(x.t.studio_assets[0].probe.poster_key, "keep");
    const n = asks.length; await readToonClip(x.sb, d, "u1", { asset_id: CLIP }); assert.equal(asks.length, n, "kept on the upload"); assert.match(JSON.stringify(asks[0][1].messages), /Never say who anyone is/);
    const page: any = await toonForPage(x.sb, r); for (const k of ["words", "cuts", "inside", "lines", "said"]) assert.equal(k in page, false, k); assert.equal("crop_key" in page.people[0] || "voice_key" in page.people[0], false); assert.equal(page.people[0].index, 0);
    forgetToonReads(); const kid: any = async () => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ people: [{ ...person1, under_18: true }], story: "", place: "", captions: false, animated: false, sexual: false }) } }] }), { status: 200 });
    await assert.rejects(readToonClip(db({ studio_assets: [clip({ probe: { duration: 4 } })] }, () => file).sb, { ...d, fetch: kid }, "u1", { asset_id: CLIP }), /look under 18/); assert.ok(readFileSync(file).length);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a person picked just after a cut is never cut out of the shot before it (the owner's clip, Dec 23 2026)", async () => {
  assert.deepEqual(sameShot(7, [6.93], 9.1), [7, 7.06, 7.12]); assert.deepEqual(sameShot(6.9, [6.93], 9.1).includes(6.96), false); assert.deepEqual(sameShot(3, [6.93], 9.1).length, 5); assert.deepEqual(sameShot(7, [], 9.1).length, 5);
  const dir = mkdtempSync(join(tmpdir(), "toon-")), file = join(dir, "c.mp4"); forgetToonReads();
  try {
    // two seconds of a busy red picture (the sharper one), then two of a plain blue one: the person is in the blue one
    execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "color=c=red:s=360x640:r=24:d=2,drawgrid=w=12:h=12:t=2:c=black", "-f", "lavfi", "-i", "color=c=blue:s=360x640:r=24:d=2", "-filter_complex", "[0:v][1:v]concat=n=2:v=1,format=yuv420p", "-c:v", "libx264", file]);
    const p = { role: "the one in blue", looks: "a man in a blue shirt", does: "sits", under_18: false, face: "clear", at: 2.04, box: [0, 0, 1, 1], voice: "" };
    const fetch: any = async (_u: string, init: any) => { const name = JSON.parse(init.body).response_format.json_schema.name; return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(name === "people" ? { people: [p], story: "He sits.", place: "A room.", captions: false, animated: false, sexual: false } : { people: [] }) } }] }), { status: 200 }); };
    const x = db({ studio_assets: [clip({ probe: { duration: 4 } })], studio_costs: [] }, () => file), r = await readToonClip(x.sb, { env: { ...ENV }, fetch, log: () => undefined, hear: async () => [], layout: async () => null } as any, "u1", { asset_id: CLIP });
    assert.deepEqual(r.cuts, [2]); const cut = join(dir, "p.jpg"); (await import("node:fs")).writeFileSync(cut, x.files.get(`studio-outputs:${r.people[0].crop_key}`)!);
    const px = execFileSync("ffmpeg", ["-v", "error", "-i", cut, "-vf", "scale=1:1:flags=area,format=rgb24", "-f", "rawvideo", "-"]); assert.ok(px[2] > px[0], `cut out of the shot before: ${[...px]}`); assert.ok(r.people[0].at >= 2);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("several frames of one person: the best face first, other moments beside it, all of them kept for the drawing", async () => {
  const t = [0, 1, 1.2, 2, 3], b = [0.1, 0.1, 0.4, 0.6], P = (character: number, frame: number) => ({ character, frame, box: b, clear: true });
  const v = viewsFrom({ picks: [P(1, 2), P(2, 5), P(1, 3), P(1, 4), P(1, 5), P(1, 1), P(9, 1)] }, t, 3); assert.deepEqual(v.map((x) => x.map((y) => y.at)), [[1, 2, 3], [3], []], "not one 0.2 s from another, three at most"); assert.deepEqual(viewsFrom(null, t, 1), [[]]);
  const dir = mkdtempSync(join(tmpdir(), "toon-")), file = join(dir, "c.mp4"); forgetToonReads();
  try {
    execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=360x640:r=24:d=4", "-pix_fmt", "yuv420p", "-c:v", "libx264", file]);
    const p = { role: "the one in blue", looks: "a man in a blue shirt", does: "sits", under_18: false, face: "clear", at: 1, box: [0, 0, 1, 1], voice: "" };
    const fetch: any = async (_u: string, init: any) => { const name = JSON.parse(init.body).response_format.json_schema.name; return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(name === "people" ? { people: [p], story: "He sits.", place: "A room.", captions: false, animated: false, sexual: false } : { picks: [P(1, 2), P(1, 6), P(1, 9)] }) } }] }), { status: 200 }); };
    const x = db({ studio_assets: [clip({ probe: { duration: 4 } })], studio_costs: [] }, () => file), r = await readToonClip(x.sb, { env: { ...ENV }, fetch, log: () => undefined, hear: async () => [], layout: async () => null } as any, "u1", { asset_id: CLIP });
    assert.equal(r.people[0].view_keys?.length, 2); const row = x.t.studio_assets.find((a) => a.kind === "image"); assert.equal(row.probe.views.length, 2); for (const k of row.probe.views) assert.ok(x.files.has(`studio-uploads:${k}`)); assert.equal(x.t.studio_assets.filter((a) => a.kind === "image").length, 1, "one picture in the library, not three");
    const page: any = await toonForPage(x.sb, r); assert.equal(page.people[0].views.length, 2); assert.equal("view_keys" in page.people[0], false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// (Dec 27 2026: UTSUSHI, a copied character nobody knows is called by their part, "Elderly man": a 60 s script was written three times)
test("someone copied from a clip and called by their part can be described by it; a name they were given still never reaches the engine", () => {
  const copied = (name: string, describe: string) => ({ id: "m1", name, describe, copied: true }) as any, sp = (what: string): any => ({ premise: "Two neighbours.", world: "a courtyard", cast: [{ id: "m1", label: "the aproned elder", look: "Slender elderly man, olive apron" }], beats: [{ camera: "low", what, sound: "wind" }] });
  const man = screenplayNames([copied("Elderly man", "Slender elderly man with short white hair and an olive-green apron")]);
  assert.deepEqual(screenplayNameFaults(sp("the elderly man sweeps the bricks"), man), []);
  assert.deepEqual(screenplayNames([copied("Dark warrior", "A tall figure in black plate")]).written.filter((n) => n.includes(" ")), [], "ordinary words together are no name, even when the look says it otherwise");
  assert.equal(screenplayNameFaults(sp("Kenji sweeps the bricks"), screenplayNames([copied("Kenji", "Slender elderly man")])).length, 1, "a given name is caught");
  assert.equal(screenplayNameFaults(sp("Santa Claus sweeps"), screenplayNames([copied("Muscular Santa Claus", "Bulky elderly man, muscular")])).length, 1, "a known name inside the part is caught");
  assert.equal(screenplayNameFaults(sp("he throws a black flash at Gojo"), screenplayNames([{ ...copied("Gojo", "a tall man"), fan: "Satoru Gojo", canon: { source: "Satoru Gojo", moves: [{ name: "Black Flash" }] } }])).length, 1, "a famous one is unchanged");
  assert.ok(screenplayNames([{ id: "m1", name: "Elderly man", describe: "an elderly man" } as any]).written.includes("Elderly man"), "someone invented is unchanged");
});
