// Toonshift (owner, Dec 23 2026): a clip of real people becomes animation. No real engine is called; ffmpeg is real.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { aloneParts, forgetToonReads, insideOf, partOf, quoteToonshift, readToonClip, sameShot, screenRealPeople, TOON_LEAD, toonFilmOf, toonForPage, toonPrices, toonSameUsd, toonshiftOpen, toonWriterWords, turnsOf, viewsFrom } from "../src/studio-toonshift.js";
import { quoteAnimeEpisode } from "../src/studio-anime-order.js";
import { screenplayAsk } from "../src/studio-anime-screenplay.js";
import { forgetBibleColumn } from "../src/studio-cartoon.js";
import { screenplayCredits } from "../src/studio-anime.js";
import { PLANS } from "../src/studio.js";
import { creditValueFloor, creditsForCost } from "../src/studio-pricing.js";

const CLIP = "11111111-1111-4111-8111-111111111111", SHOW = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", EP = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", PIC = "22222222-2222-4222-8222-222222222222", FLOOR = creditValueFloor(PLANS);
const ENV: any = { STUDIO_ANIME_ENABLED: "true", STUDIO_ANIME_OPEN: "true", FAL_KEY: "f", HIGGSFIELD_API_KEY: "h", ANTHROPIC_API_KEY: "a", STUDIO_TOONSHIFT: "open" };
const get = (o: any, path: string) => path.split(/->>?/).reduce((a, k) => a?.[k], o);
function db(t: Record<string, any[]>, link = (k: string) => k) {
  const files = new Map<string, Buffer>();
  const from = (name: string) => { let rows = (t[name] ??= []).slice(), patch: any = null; const run = () => { if (patch) for (const r of rows) Object.assign(r, structuredClone(patch)); return structuredClone(rows); };
    const q: any = { select: () => q, order: () => q, limit: () => q, eq: (c: string, v: any) => { rows = rows.filter((r) => get(r, c) === v); return q; }, neq: (c: string, v: any) => { rows = rows.filter((r) => get(r, c) !== v); return q; }, in: (c: string, v: any[]) => { rows = rows.filter((r) => v.includes(get(r, c))); return q; }, is: () => q, not: () => q,
      update: (v: any) => { patch = v; return q; }, insert: (v: any) => { t[name].push(v); rows = [v]; return q; }, maybeSingle: async () => ({ data: run()[0] ?? null, error: null }), single: async () => ({ data: run()[0] ?? null, error: null }), then: (f: any, g: any) => Promise.resolve({ data: run(), error: null }).then(f, g) }; return q; };
  return { t, files, sb: { from, storage: { from: (b: string) => ({ upload: async (k: string, v: any) => { files.set(`${b}:${k}`, Buffer.from(v)); return { error: null }; }, createSignedUrl: async (k: string) => ({ data: { signedUrl: link(k) }, error: null }) }) } } as any };
}
const person = (o: any = {}) => ({ role: "the one in the blue hat", looks: "a man of about 30, blue hat, checked shirt", does: "talks fast and leans in", face: "clear", at: 1, box: [0, 0, 1, 1], crop_key: "u1/toonshift/c/p1.jpg", asset_id: PIC, talk_s: 6, voice_key: "u1/toonshift/c/p1-voice.mp3", ...o });
const read = (o: any = {}): any => ({ v: 1, asset_id: CLIP, from: 2, to: 11, clip_s: 20, shape: "9:16", cam: null, inside: { x: 0, y: 0.1, w: 1, h: 0.8 }, cuts: [1, 4], animated: false, story: "Two men argue in a car.", place: "A car at night.", captions: true, words: "why are you telling me this", minors: 0, people: [person()], notes: [], ...o });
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

test("the price: our cost at list, at the 50% floor; more shots and more pieces cost more", () => {
  assert.ok(Math.abs(toonSameUsd(9.08, 3) - (10 * 0.14 + 4 * 0.17 + 0.0908 + 0.12)) < 0.001); assert.ok(toonSameUsd(9, 0) < toonSameUsd(9, 3)); assert.ok(toonSameUsd(30, 20) > toonSameUsd(15, 20) * 1.9);
  const p = toonPrices(read(), FLOOR); assert.equal(p.same.credits, creditsForCost(toonSameUsd(9, 2), FLOOR)); assert.equal(p.same.marked, Math.ceil(p.same.credits * 0.8)); assert.ok(p.same.credits * FLOOR >= 2 * toonSameUsd(9, 2) - 0.02); assert.equal(p.lead, creditsForCost(TOON_LEAD.usd, FLOOR)); assert.equal(p.lead_s, 9); assert.ok(p.person > 0);
});

test("the same clip, ordered: from the person's own upload as it was read; refused without the tick, a look, a read, or while it is being made", async () => {
  const ask = (raw: any = {}, t: any = {}, o: any = {}) => quoteToonshift(db({ studio_assets: [clip()], studio_jobs: [], ...t }).sb, "u1", { kind: "same", asset_id: CLIP, look: "sakuga", consent: true, ...raw }, PLANS, { admin: false, env: ENV, ...o });
  const q: any = await ask(), s = q.options.toonshift; assert.equal(q.tool, "kage_motion"); assert.equal(q.credits, toonPrices(read(), FLOOR).same.credits);
  assert.deepEqual([s.clip_key, s.from, s.seconds, s.bands, s.captions, s.watermark], ["u1/clip.mp4", 2, 9, true, true, false]); assert.ok(s.look.sheet.length > 40); assert.ok(s.consent_at); assert.match(q.summary, /your own sound/);
  assert.equal(s.shape, "16:9", "wide unless they pick tall, also for a tall clip"); assert.match(q.summary, /horizontal/); assert.equal((await ask({ shape: "9:16" }) as any).options.toonshift.shape, "9:16");
  const m: any = await ask({ watermark: true }, {}, { env: { ...ENV, STUDIO_ANIME_WATERMARK: "open" } }); assert.equal(m.credits, Math.ceil(q.credits * 0.8)); assert.equal(m.options.toonshift.watermark, true); assert.equal((await ask({ watermark: true })).credits, q.credits, "not open to them: the full price");
  const cam: any = await ask({}, { studio_assets: [clip({ probe: { toonshift: read({ cam: { x: 0.7, y: 0, w: 0.3, h: 0.3 } }) } })] }); assert.equal(cam.options.toonshift.bands, false); assert.equal(cam.options.toonshift.box.x, 0.7, "a stream: the camera only");
  await assert.rejects(ask({}, {}, { env: { ...ENV, STUDIO_TOONSHIFT: "" } }), /opens soon/); await assert.rejects(ask({ kind: "after" }), /Pick what happens/); await assert.rejects(ask({ look: "nope" }), /Pick a look/); await assert.rejects(ask({ consent: "true" }), /Tick that this is you/);
  await assert.rejects(ask({}, { studio_assets: [clip({ user_id: "someone" })] }), /not in your library/); await assert.rejects(ask({}, { studio_assets: [clip({ probe: {} })] }), /look at the clip first/);
  await assert.rejects(ask({}, { studio_jobs: [{ id: "j", user_id: "u1", status: "running", options: q.options }] }), /being made in that look already/); await ask({ look: "hero" }, { studio_jobs: [{ id: "j", user_id: "u1", status: "running", options: q.options }] });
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
  const ask = (toon: any, env: any = ENV, probe: any = {}) => { forgetBibleColumn(); return quoteAnimeEpisode(db({ studio_shows: [structuredClone(show)], studio_assets: [clip({ probe: { toonshift: read(probe) } }), { id: PIC, user_id: "u1", kind: "image", status: "ready", object_key: "u1/p.jpg" }], studio_jobs: [], studio_episodes: [{ id: EP, user_id: "u1", show_id: SHOW, number: 1, title: "T", mode: "acted", tier: "standard", minutes: null, seconds: 15, kind: "short", aspect: "9:16", language: "en", state: "outline", outline: outline(toon) }] }).sb, "u1", { show_id: SHOW, episode_id: EP }, PLANS, { admin: false, env, plan: "creator" as any }) as any; };
  const keep = { kind: "after", asset_id: CLIP, from: 2, to: 11, look: "sakuga" }, plain = await ask(undefined), q = await ask(keep), lead = q.options.anime_episode.lead;
  assert.equal(plain.credits, screenplayCredits("standard", 15, FLOOR, true)); assert.equal(plain.options.anime_episode.lead, undefined); assert.equal(q.credits, plain.credits + creditsForCost(TOON_LEAD.usd, FLOOR)); assert.ok(Math.abs(q.options.usd - plain.options.usd - TOON_LEAD.usd) < 0.011);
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
    assert.equal(r.people.length, 1); assert.equal(r.minors, 1); assert.match(r.notes.join(" "), /looks under 18, so we left them out/); assert.ok(r.inside && Math.abs(r.inside.y - 0.125) < 0.02, JSON.stringify(r.inside)); assert.ok(r.people[0].voice_key && r.people[0].talk_s >= 3);
    const pic = x.t.studio_assets.find((a) => a.kind === "image"); assert.equal(pic.id, r.people[0].asset_id); assert.equal(pic.probe.toonshift_of, CLIP); assert.ok(x.files.has(`studio-uploads:${pic.object_key}`)); assert.equal(x.t.studio_assets[0].probe.poster_key, "keep");
    const n = asks.length; await readToonClip(x.sb, d, "u1", { asset_id: CLIP }); assert.equal(asks.length, n, "kept on the upload"); assert.match(JSON.stringify(asks[0][1].messages), /Never say who anyone is/);
    const page: any = await toonForPage(x.sb, r); for (const k of ["words", "cuts", "inside"]) assert.equal(k in page, false, k); assert.equal("crop_key" in page.people[0] || "voice_key" in page.people[0], false); assert.equal(page.people[0].index, 0);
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
