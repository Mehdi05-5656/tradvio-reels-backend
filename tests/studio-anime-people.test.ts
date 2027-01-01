// The person's own things in SEKAI (owner, Dec 22 2026): a photo drawn as an anime character, a character in the voice
// of a clip, and the Clone8 watermark for 20 % less. Nothing here calls a real engine.
import test from "node:test";
import assert from "node:assert/strict";
import { peopleOpen, watermarkedCredits, watermarkedFloor } from "../src/studio-anime-people.js";
import { bestDrawing, forgetPhotos, photoNotes, photoPrices, photoUsd, quotePhotoCharacter, readPhoto } from "../src/studio-anime-photo.js";
import { addOwnVoice, dropOwnVoice, forgetOwnVoices, measureVoice, voiceNotes } from "../src/studio-anime-own-voice.js";
import { addDrawnMember, forgetBibleColumn, quoteCast, readShow, runCastJob, viewShow } from "../src/studio-cartoon.js";
import { forgetEpisodes, writeEpisode } from "../src/studio-anime-episode.js";
import { filmInput, quoteAnimeEpisode } from "../src/studio-anime-order.js";
import { waitingPhotos, dismissPhoto } from "../src/studio-anime-photo.js";
import { screenplayCredits } from "../src/studio-anime.js";
import { underFloor } from "../src/margin-watch.js";
import { PLANS } from "../src/studio.js";
import { creditValueFloor, creditsForCost } from "../src/studio-pricing.js";

const SHOW = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", EP = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", JOB = "dddddddd-dddd-4ddd-8ddd-dddddddddddd", PIC = "11111111-1111-4111-8111-111111111111";
const ENV = { STUDIO_ANIME_ENABLED: "true", STUDIO_ANIME_STORY_CHECK: "off", STUDIO_ANIME_OPEN: "true", HIGGSFIELD_API_KEY: "h", ANTHROPIC_API_KEY: "a", FAL_KEY: "f" }, OPEN = { ...ENV, STUDIO_ANIME_PHOTO: "open", STUDIO_ANIME_OWN_VOICE: "open", STUDIO_ANIME_WATERMARK: "open", STUDIO_ANIME_PHOTO_FACE: "off" }, SEEN = { ...ENV, STUDIO_ANIME_PHOTO: "open" };
// (the tests written before Dec 28 2026 hold the way back: drawn from the words alone)
process.env.STUDIO_ANIME_PHOTO_FACE = "off";
const FLOOR = creditValueFloor(PLANS);
const oneoff = (cast: any[] = []): any => ({ id: SHOW, user_id: "u1", name: "One-off films", look: "anime", studio: "anime", state: "live", created_at: "x", updated_at: "x", cast, bible: { oneoff: true, logline: "", world: "", rules: [], characters: [], anime: { genre: "shonen_action", idea: "", arc: [], places: [], proposed: [] } } });
const series = (style: any): any => ({ ...oneoff(), name: "Rooftops", bible: { ...oneoff().bible, oneoff: undefined, anime: { ...oneoff().bible.anime, style } } });
const get = (o: any, path: string) => path.split(/->>?/).reduce((a, k) => a?.[k], o);
/** a small in-memory database and file store */
function db(t: Record<string, any[]>) {
  const files = new Map<string, Buffer>(), removed: string[] = [], rpc: any[] = [];
  const from = (name: string) => { let rows = (t[name] ??= []).slice(), patch: any = null; const run = () => { if (patch) for (const r of rows) Object.assign(r, structuredClone(patch)); return structuredClone(rows); };
    const q: any = { select: () => q, eq: (c: string, v: any) => { rows = rows.filter((r) => get(r, c) === v); return q; }, neq: (c: string, v: any) => { rows = rows.filter((r) => get(r, c) !== v); return q; }, in: (c: string, v: any[]) => { rows = rows.filter((r) => v.includes(get(r, c))); return q; }, not: (c: string) => { rows = rows.filter((r) => get(r, c) != null); return q; }, gt: () => q, order: () => q, limit: () => q,
      update: (v: any) => { patch = v; return q; }, insert: (v: any) => { const r = { id: EP, ...v }; t[name].push(r); rows = [r]; return q; }, maybeSingle: async () => ({ data: run()[0] ?? null, error: null }), single: async () => ({ data: run()[0] ?? null, error: null }), then: (a: any, b: any) => Promise.resolve({ data: run(), error: null }).then(a, b) }; return q; };
  const bucket = (b: string) => ({ upload: async (k: string, v: any) => { files.set(`${b}:${k}`, Buffer.from(v)); return { error: null }; }, download: async (k: string) => ({ data: new Blob([new Uint8Array(files.get(`${b}:${k}`) ?? Buffer.from(k))]), error: null }), createSignedUrl: async (k: string) => ({ data: { signedUrl: `https://s/${b}/${k}` }, error: null }), createSignedUrls: async (ks: string[]) => ({ data: ks.map((k) => ({ path: k, signedUrl: `https://s/${b}/${k}` })), error: null }), remove: async (ks: string[]) => { removed.push(...ks); return { error: null }; } });
  return { sb: { from, storage: { from: bucket }, rpc: async (n: string, a: any) => { rpc.push([n, a]); return { data: true, error: null }; } } as any, t, files, removed, rpc };
}
const asset = (o: any = {}) => ({ id: PIC, user_id: "u1", kind: "image", status: "ready", object_key: "u1/me.jpg", bytes: 1000, name: "me.jpg", probe: { width: 900 }, ...o });
const READ = { ok: true, reason: "", photo: true, people: 1, main: "", face: "clear", filter: false, legs: false, covered: true, looks: "a man in his twenties, light skin, dark wavy hair under a black cap worn backwards, stubble, olive sweatshirt with long sleeves" };
const GOOD = { one_figure: true, clean: true, dressed: true, blank: true, fault: "" };
const MAN = { ok: true, reason: "", build: "broad", who: "man", age: "about 24", body: "thick neck, wide shoulders", face: "oval, straight jaw", skin: "fair", hair: "dark brown, wavy, short, up off the forehead, no fringe", brows: "dark, straight", eyes: "brown, almond", nose: "straight", mouth: "full", beard: "clean-shaven with a faint shadow", headwear: "black baseball cap worn back to front, the brim behind his neck, small white logo", glasses: "", marks: "", clothes: "olive sweatshirt, crew neck, long sleeves, a small microphone on the collar", first: "a broad young man in a backwards cap", never: "never thin, never a fringe" };
/** the photos are read as a design (three answers that differ by a word), then each drawing is looked at */
const LOOKS = "A grown anime man, about 24, big-framed: thick neck. Wears: olive sweatshirt. Below the waist: dark trousers.";
const reads = (n = 3) => Array.from({ length: n }, (_v, i) => ({ ...MAN, nose: ["straight", "long", "wide"][i] }));
/** Claude (reads and checks, in order) and the drawing engine */
function engines(answers: any[], o: { nsfw?: (prompt: string) => boolean; designs?: any[] } = {}) {
  const asks: any[] = [], draws: any[] = [];
  const fetch: any = async (url: string, init: any = {}) => { const u = String(url);
    if (u.includes("api.anthropic.com")) { const b = JSON.parse(init.body); asks.push(b); const design = /are the character designer|Two character designers/.test(b.system); if (design && o.designs !== undefined && !o.designs.length) return new Response("{}", { status: 400 }); const a = design ? (o.designs && o.designs.length > 1 ? o.designs.shift() : o.designs?.[0] ?? MAN) : answers.length > 1 ? answers.shift() : answers[0]; return new Response(JSON.stringify({ model: b.model, content: [{ type: "text", text: JSON.stringify(a) }], usage: {} }), { status: 200 }); }
    if (init.method === "POST" && u.includes("queue.fal.run")) { const b = JSON.parse(init.body), n = draws.push(b) - 1; return new Response(JSON.stringify({ request_id: `r${n}`, status_url: `https://queue.fal.run/x/requests/r${n}/status`, response_url: `https://queue.fal.run/x/requests/r${n}` }), { status: 200 }); }
    if (u.endsWith("/status")) return new Response(JSON.stringify({ status: "COMPLETED" }), { status: 200 });
    const m = /requests\/r(\d+)$/.exec(u); if (m) return o.nsfw?.(draws[Number(m[1])].prompt) ? new Response(JSON.stringify({ detail: "content policy" }), { status: 422 }) : new Response(JSON.stringify({ images: [{ url: `https://cdn/d${m[1]}.jpg` }] }), { status: 200 });
    return new Response(Buffer.from("picture"), { status: 200 }); };
  return { fetch, asks, draws };
}
const deps = (fetch: any, env: any = OPEN) => ({ env, fetch, log: () => undefined, sleep: async () => undefined, small: async (b: Buffer) => b });
const job = (q: any, o: any = {}) => ({ id: JOB, user_id: "u1", tool: "instrument", status: "running", lease_token: "L", options: q.options, credits_reserved: q.credits, progress: null, attempts: 1, created_at: "2026-12-23T00:00:00Z", ...o });
const hooks = () => { const fails: any[] = [], kept: any[] = []; return { fails, kept, h: { renew: async (p: any) => { kept.push(structuredClone(p)); }, fail: async (code: string, retry: boolean) => { fails.push([code, retry]); return `failed:${code}`; } } }; };

test("who has it: admins until its switch says open; off means nobody", () => {
  assert.equal(peopleOpen("photo", {}, false), false); assert.equal(peopleOpen("photo", {}, true), true); assert.equal(peopleOpen("photo", { STUDIO_ANIME_PHOTO: "open" }, false), true);
  assert.equal(peopleOpen("watermark", { STUDIO_ANIME_WATERMARK: "off" }, true), false); assert.equal(peopleOpen("own_voice", { STUDIO_ANIME_PHOTO: "open" }, false), false, "each has its own switch");
});

test("the watermark: 20% fewer credits on a film, said in the summary and sent to the worker; not on when not open, not asked, or only truthy; the margin watch holds it to its own floor", async () => {
  assert.deepEqual([497, 100, 5, 1].map(watermarkedCredits), [398, 80, 4, 1]); assert.equal(Number(watermarkedFloor(0.5).toFixed(3)), 0.375);
  const outline = { title: "T", scenes: [], seconds: 30, screenplay: { v: 1, cast: [{ id: "m1", label: "the man", look: "x" }], beats: [] } };
  const t = { studio_shows: [oneoff([{ id: "m1", name: "Mark", describe: "a man", asset_id: PIC, drawn: true, added_at: "x" }])], studio_assets: [asset()], studio_jobs: [], studio_episodes: [{ id: EP, user_id: "u1", show_id: SHOW, number: 1, title: "T", mode: "acted", tier: "standard", minutes: null, seconds: 30, kind: "short", aspect: "16:9", language: "en", state: "outline", outline }] };
  const ask = (raw: any, env: any = OPEN, admin = false) => { forgetBibleColumn(); return quoteAnimeEpisode(db(structuredClone(t)).sb, "u1", { show_id: SHOW, episode_id: EP, ...raw }, PLANS, { admin, env, plan: "creator" as any }); };
  const full = screenplayCredits("standard", 30, FLOOR), plain = await ask({}), marked: any = await ask({ watermark: true });
  assert.equal(plain.credits, full); assert.equal((plain.options.anime_episode as any).watermark, undefined); assert.doesNotMatch(plain.summary, /watermark/);
  assert.equal(marked.credits, watermarkedCredits(full)); assert.equal(marked.options.anime_episode.watermark, true); assert.match(marked.summary, /with the Clone8 watermark, 20% less/); assert.equal(marked.options.usd, plain.options.usd, "our cost is the same");
  assert.equal((await ask({ watermark: "true" })).credits, full); assert.equal((await ask({ watermark: true }, ENV)).credits, full, "not open: the full price, and no mark");
  assert.equal((await ask({ watermark: true }, ENV, true)).credits, watermarkedCredits(full), "an admin");
  const run = (watermark: boolean, usd: number) => underFloor([{ id: "j", tool: "kage_motion", options: { anime_episode: { watermark } }, credits_charged: 100 }], [{ job_id: "j", provider: "fal", usd }], 0.5, 0.01);
  assert.equal(run(false, 0.6).length, 1); assert.equal(run(true, 0.6).length, 0); assert.equal(run(true, 0.7).length, 1);
});

test("a photo is read once: what will not work is said, never blocks; a child, nudity or nobody in it is refused, and stays refused", async () => {
  forgetPhotos();
  const { sb, t } = db({ studio_assets: [asset()] }), e = engines([{ ...READ, people: 2, main: "the man on the left", face: "covered", filter: true }]);
  const r = await readPhoto(sb, deps(e.fetch), "u1", PIC); assert.equal(r.key, "u1/me.jpg"); await readPhoto(sb, deps(e.fetch), "u1", PIC); assert.equal(e.asks.length, 1, "kept on the upload"); assert.equal(t.studio_assets[0].probe.width, 900);
  const notes = photoNotes(r); assert.equal(notes.length, 4); assert.match(notes[0], /2 people in it\. We draw the man on the left/); assert.match(notes[1], /Part of the face is hidden/); assert.match(notes[3], /plain trousers and shoes/);
  assert.deepEqual(photoNotes({ ...r, people: 1, face: "clear", filter: false, legs: true }), []); assert.match(photoNotes({ ...r, photo: false })[0], /looks like a drawing already/);
  assert.match(e.asks[0].system, /Never say who a real person is/); assert.match(e.asks[0].system, /looks under 18/);
  const no = db({ studio_assets: [asset()] }), n = engines([{ ...READ, ok: false, reason: "This photo is of a child. Use a photo of an adult." }]);
  for (let i = 0; i < 2; i++) await assert.rejects(readPhoto(no.sb, deps(n.fetch), "u1", PIC), /photo is of a child/); assert.equal(n.asks.length, 1);
  await assert.rejects(readPhoto(db({ studio_assets: [asset({ user_id: "someone" })] }).sb, deps(n.fetch), "u1", PIC), /no longer in your library/, "only the person's own files");
});

test("the price of a photo character: per look, at the 50% floor; the tick, a name and a look are needed; a show is drawn in its own look", async () => {
  forgetBibleColumn(); forgetPhotos();
  assert.deepEqual(photoPrices(FLOOR), [1, 2].map(() => creditsForCost(photoUsd(2), FLOOR)), "one price, two drawings, whichever way"); assert.ok(photoPrices(FLOOR)[0] * FLOOR >= photoUsd() * 2 - 0.02);
  const { sb } = db({ studio_shows: [oneoff()], studio_assets: [asset()] }), e = engines([READ]), o = { admin: false, env: OPEN as any, deps: deps(e.fetch) as any };
  const raw = (x: any = {}) => ({ studio: "anime", show_id: SHOW, name: "Mark", photo: { asset_id: PIC, looks: ["sakuga", "hero"], consent: true, ...x } });
  await assert.rejects(quoteCast(sb, "u1", raw({ consent: false }), PLANS, o), /Tick that this is you/); await assert.rejects(quoteCast(sb, "u1", raw({ looks: [] }), PLANS, o), /at least one look/); await assert.rejects(quoteCast(sb, "u1", raw({ looks: ["sakuga", "hero", "ronin", "dark"] }), PLANS, o), /up to 2 looks/); await assert.rejects(quoteCast(sb, "u1", raw({ looks: ["nope"] }), PLANS, o), /not one of ours/);
  assert.equal(e.asks.length, 0, "refused before anything is asked"); await assert.rejects(quoteCast(sb, "u1", raw(), PLANS, { ...o, env: ENV as any }), /opens soon/);
  const q: any = await quoteCast(sb, "u1", raw(), PLANS, o); assert.equal(q.credits, photoPrices(FLOOR)[1]); assert.deepEqual(q.options.cartoon_cast.photo.looks.map((l: any) => l.id), ["sakuga", "hero"]); assert.equal(q.options.cartoon_cast.photo.key, "u1/me.jpg"); assert.match(q.options.cartoon_cast.photo.consent_at, /^20/);
  forgetBibleColumn(); const own = db({ studio_shows: [series({ id: "own", jp: "", name: "Your own look", bible: "b", sheet: "Character sheet in soft pencil", frame: "f", refs: [{ id: "r", key: "u1/ref.png", kind: "image" }] })], studio_assets: [asset()] });
  const s: any = await quotePhotoCharacter(own.sb, "u1", raw({ looks: ["hero"] }), PLANS, o); assert.deepEqual([s.credits, s.options.cartoon_cast.photo.looks[0].id, s.options.cartoon_cast.photo.looks[0].ref_key], [photoPrices(FLOOR)[0], "own", "u1/ref.png"]);
});

test("the better of two drawings is kept, and one that is not a dressed, single, clean person is never shown", () => {
  const d = (key: string, ...wrong: string[]) => ({ key, wrong, fault: "" });
  assert.equal(bestDrawing([d("a", "blank"), d("b")])!.key, "b"); assert.equal(bestDrawing([d("a", "blank"), d("b", "dressed")])!.key, "a"); assert.equal(bestDrawing([d("a", "dressed"), d("b", "clean")]), null); assert.equal(bestDrawing([]), null);
});

test("the job: a faulty look is drawn again with the fault named; the person taps one, it joins with its look; the rest stay to pick from until put away", async () => {
  forgetBibleColumn(); forgetPhotos();
  const x = db({ studio_shows: [oneoff()], studio_assets: [asset()], studio_jobs: [] }), e = engines([READ]), o = { admin: false, env: OPEN as any, deps: deps(e.fetch) as any };
  const q: any = await quoteCast(x.sb, "u1", { studio: "anime", show_id: SHOW, name: "Mark", photo: { asset_id: PIC, looks: ["sakuga", "hero"], consent: true } }, PLANS, o);
  const run = engines([{ ...GOOD, one_figure: false, fault: "There are two heads: draw one person" }, { ...GOOD, one_figure: false, fault: "There are two heads: draw one person" }, GOOD]), k = hooks(), j = job(q);
  assert.equal(await runCastJob(x.sb, deps(run.fetch) as any, j, k.h), "done", JSON.stringify(k.fails)); assert.equal(run.draws.length, 4); assert.match(run.draws[2].prompt, /THE LAST DRAWING WAS WRONG: There are two heads/); assert.deepEqual(run.draws[0].image_size, { width: 1152, height: 1536 });
  const done = x.rpc.find(([n]) => n === "studio_complete")![1]; assert.equal(done.p_credits_charged, q.credits); assert.deepEqual(done.p_outputs.map((y: any) => [y.photo_look.id, y.key]), [["sakuga", `u1/${JOB}/photo/sakuga-2.jpg`], ["hero", `u1/${JOB}/photo/hero-2.jpg`]]);
  assert.equal(x.t.studio_shows[0].cast.length, 0, "several looks wait for the tap");
  const finished = { ...j, status: "done", outputs: done.p_outputs.map((y: any) => ({ ...y, asset_id: "99999999-9999-4999-8999-99999999999" + y.index })) }; x.t.studio_jobs.push(structuredClone(finished));
  const show = await readShow(x.sb, "u1", SHOW, "anime"), wait = await waitingPhotos(x.sb, "u1", show); assert.deepEqual(wait.map((w) => [w.job_id, w.name, w.looks.length]), [[JOB, "Mark", 2]]);
  await assert.rejects(addDrawnMember(x.sb, "u1", show, finished, {}), /Tap the drawing/); await assert.rejects(addDrawnMember(x.sb, "u1", show, finished, { look: "ronin" }), /could not be found/);
  const got = await addDrawnMember(x.sb, "u1", show, finished, { look: "hero" }), m = got.cast[0]; assert.deepEqual([m.photo!.asset_id, m.photo!.look, m.photo!.design!.build, m.drawn], [PIC, "hero", "broad", true]);
  assert.match(m.describe, /^A grown anime man, about 24, big-framed and broad-shouldered/); assert.match(m.describe, /Below the waist: plain dark straight trousers/); assert.doesNotMatch(m.describe, /logo|microphone/, "what the clip put on them is not theirs"); assert.ok(run.draws[0].prompt.includes("up off the forehead, no fringe"), "drawn from the words the film gets, never from the photo"); assert.equal(run.draws[0].image_urls, undefined);
  assert.equal((await addDrawnMember(x.sb, "u1", got, finished, { look: "hero" })).cast.length, 1, "tapped twice: once"); assert.equal((await waitingPhotos(x.sb, "u1", got)).length, 0);
  await dismissPhoto(x.sb, "u1", SHOW, JOB); assert.equal((await waitingPhotos(x.sb, "u1", show)).length, 0);
});

test("the job: a look that never comes out dressed is left out and not charged; none at all fails with the credits back; a restart does not pay twice", async () => {
  const setup = async (looks: string[]) => { forgetBibleColumn(); forgetPhotos(); const x = db({ studio_shows: [oneoff()], studio_assets: [asset()], studio_jobs: [] }); const q: any = await quoteCast(x.sb, "u1", { studio: "anime", show_id: SHOW, name: "Mark", photo: { asset_id: PIC, looks, consent: true } }, PLANS, { admin: false, env: OPEN as any, deps: deps(engines([READ]).fetch) as any }); return { x, q }; };
  { const { x, q } = await setup(["sakuga", "hero"]), run = engines([GOOD], { nsfw: (p) => /Western superhero/.test(p) }), k = hooks(); assert.equal(await runCastJob(x.sb, deps(run.fetch) as any, job(q), k.h), "done"); const c = x.rpc.find(([n]) => n === "studio_complete")![1]; assert.deepEqual(c.p_outputs.map((y: any) => [y.photo_look?.id ?? null, y.pose === true]), [["sakuga", false], [null, true]], "the only one that came out joins at once, with its pose"); assert.equal(c.p_credits_charged, Math.ceil(q.credits * photoUsd(1) / photoUsd(2))); assert.ok(c.p_credits_charged < q.credits); }
  { const { x, q } = await setup(["hero"]), run = engines([{ ...GOOD, dressed: false, fault: "bare chest" }], { designs: reads() }), k = hooks(); assert.equal(await runCastJob(x.sb, deps(run.fetch) as any, job(q), k.h), "failed:photo_not_drawn"); assert.deepEqual(k.fails, [["photo_not_drawn", false]]); assert.equal(run.draws.length, 4, "two readings, each drawn twice"); assert.equal(x.rpc.length, 0); }
  { const { x, q } = await setup(["hero"]); let n = 0; const run = engines([GOOD], { designs: reads(), nsfw: () => n++ === 0 }), k = hooks(); assert.equal(await runCastJob(x.sb, deps(run.fetch) as any, job(q), k.h), "done"); assert.equal(x.rpc.find(([m]) => m === "studio_complete")![1].p_credits_charged, Math.ceil(q.credits * photoUsd(1) / photoUsd(2)), "one look, one of its two drawings: the other is not charged"); }
  { const { x, q } = await setup(["hero"]), run = engines([GOOD], { nsfw: () => true }), k = hooks(); assert.equal(await runCastJob(x.sb, deps(run.fetch) as any, job(q), k.h), "failed:photo_engine_refused"); }
  { const { x, q } = await setup(["sakuga", "hero"]), run = engines([GOOD]), k = hooks(), had = (l: string) => ({ draws: [{ key: `k-${l}`, wrong: [], fault: "" }] }); assert.equal(await runCastJob(x.sb, deps(run.fetch) as any, job(q, { progress: { designs: [MAN], photo: { sakuga: had("s"), hero: had("h") } } }), k.h), "done"); assert.equal(run.draws.length, 0); }
});

test("one look: two readings are drawn to pick from; none right: more photos and a note, once without a charge, and the old drawings go; a character in the cast is put right in its own place", async () => {
  forgetBibleColumn(); forgetPhotos(); const PIC2 = "22222222-2222-4222-8222-222222222222", JOB2 = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
  const x = db({ studio_shows: [oneoff()], studio_assets: [asset(), asset({ id: PIC2, object_key: "u1/two.jpg" })], studio_jobs: [] }), o = { admin: false, env: OPEN as any, deps: deps(engines([READ]).fetch) as any };
  const ask = (photo: any) => quoteCast(x.sb, "u1", { studio: "anime", show_id: SHOW, name: "Mark", photo: { looks: ["hero"], consent: true, ...photo } }, PLANS, o) as Promise<any>;
  const q = await ask({ asset_id: PIC }); assert.match(q.summary, /two ways to pick from/);
  const run = engines([GOOD], { designs: reads() }); assert.equal(await runCastJob(x.sb, deps(run.fetch) as any, job(q), hooks().h), "done"); assert.equal(run.draws.length, 2); assert.equal(new Set(run.draws.map((d) => d.prompt)).size, 2);
  const out = x.rpc.at(-1)![1].p_outputs; assert.deepEqual(out.map((y: any) => y.photo_look.id), ["hero", "hero:2"]); assert.equal(x.rpc.at(-1)![1].p_credits_charged, q.credits); assert.equal(x.t.studio_shows[0].cast.length, 0, "waits for the tap");
  const with_ids = (list: any[]) => list.map((y) => ({ ...y, asset_id: "99999999-9999-4999-8999-99999999999" + y.index })); x.t.studio_jobs.push(structuredClone({ ...job(q), status: "done", outputs: with_ids(out) }));
  const wait = await waitingPhotos(x.sb, "u1", await readShow(x.sb, "u1", SHOW, "anime")); assert.deepEqual([wait[0].looks.length, wait[0].photo_id, wait[0].free], [2, PIC, true]);
  // neither of the two
  await assert.rejects(ask({ redo: JOB }), /Add a photo, or say what is not right/); await assert.rejects(ask({ redo: "99999999-9999-4999-8999-000000000000", more: [PIC2] }), /Only a character drawn from a photo/);
  const r = await ask({ redo: JOB, more: [PIC2], note: "My face is rounder" }), p = r.options.cartoon_cast.photo; assert.deepEqual([p.key, p.more, p.note, p.redo.free, p.redo.job], ["u1/me.jpg", [{ asset_id: PIC2, key: "u1/two.jpg" }], "My face is rounder", true, JOB]); assert.match(r.summary, /no charge this time/);
  const again = engines([GOOD], { designs: reads() }); assert.equal(await runCastJob(x.sb, deps(again.fetch) as any, job(r, { id: JOB2 }), hooks().h), "done"); assert.equal(x.rpc.at(-1)![1].p_credits_charged, 0, "the credits held go back");
  const first = again.asks.find((a) => /are the character designer|Two character designers/.test(a.system))!; assert.equal(first.messages[0].content.filter((c: any) => c.type === "image").length, 2); assert.match(JSON.stringify(first.messages), /My face is rounder/); assert.match(JSON.stringify(first.messages), /does not look right yet/);
  const j2 = { ...job(r, { id: JOB2 }), status: "done", outputs: with_ids(x.rpc.at(-1)![1].p_outputs) }; x.t.studio_jobs.push(structuredClone(j2));
  const left = await waitingPhotos(x.sb, "u1", await readShow(x.sb, "u1", SHOW, "anime")); assert.deepEqual(left.map((w) => [w.job_id, w.free]), [[JOB2, false]], "the old drawings are put away; the next try is paid");
  assert.equal((await ask({ redo: JOB2, note: "older" })).options.cartoon_cast.photo.redo.free, false);
  // in the cast already
  const got = await addDrawnMember(x.sb, "u1", await readShow(x.sb, "u1", SHOW, "anime"), j2, { look: "hero:2" }), m = got.cast[0]; assert.deepEqual([m.photo!.look, m.photo!.take, m.photo!.more], ["hero", "hero:2", [PIC2]]); assert.match(m.describe, /Nose: straight\./, "the words of the one tapped, not of the first");
  const f = await ask({ redo: m.id, note: "no shadow on the chin" }), JOB3 = "ffffffff-ffff-4fff-8fff-ffffffffffff"; assert.equal(f.options.cartoon_cast.photo.redo.id, m.id); await runCastJob(x.sb, deps(engines([GOOD], { designs: reads() }).fetch) as any, job(f, { id: JOB3 }), hooks().h);
  const back = await addDrawnMember(x.sb, "u1", got, { ...job(f, { id: JOB3 }), status: "done", outputs: with_ids(x.rpc.at(-1)![1].p_outputs) }, { look: "hero" }); assert.deepEqual([back.cast.length, back.cast[0].id, back.cast[0].job_id, back.cast[0].photo!.redone], [1, m.id, JOB3, 1]);
});

test("a one-off film with someone from a photo: made in the look they were drawn in and priced with it; their look kept word for word; the worker is told; a clip's look wins", async () => {
  forgetEpisodes(); forgetBibleColumn();
  const m = { id: "m1", name: "Mark", describe: LOOKS, asset_id: PIC, drawn: true, added_at: "x", photo: { asset_id: PIC, look: "watercolor" }, own_voice: { key: "u1/v.mp3", sample_key: null, seconds: 12, describe: "a low warm young man's voice", sex: "male", notes: [], permission_at: "x", made_at: "x" } };
  const x = db({ studio_shows: [oneoff([m])], studio_assets: [asset()], studio_episodes: [], studio_jobs: [] }), calls: any[] = [];
  const sp = { title: "Roof", logline: "l", plot: { setup: "a", development: "b", turn: "c", payoff: "d" }, premise: "a young man on a roof", world: "a roof at dusk", cast: [{ id: "m1", label: "the man in the cap", look: "a man in a red coat" }], beats: Array.from({ length: 10 }, (_v, i) => ({ from: i * 3, to: i * 3 + 3, camera: "close-up", what: "the man in the cap looks up", sound: "wind", hit: false, line: i === 1 ? { who: "m1", text: "You came back.", how: "quiet" } : null })) };
  const fetch: any = async (_u: string, init: any) => { calls.push(JSON.parse(init.body)); return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(sp) } }], usage: { cost: 0.05 } }), { status: 200 }); };
  const ep: any = await writeEpisode(x.sb, { env: OPEN, fetch, log: () => undefined } as any, "u1", oneoff([m]), "starter", { kind: "short", aspect: "16:9", seconds: 30, note: "he waits on a roof", cast_ids: ["m1"] }, FLOOR);
  assert.equal(ep.outline.look_id, "watercolor"); assert.match(ep.outline.screenplay.art, /painterly watercolor animation/); assert.equal(ep.credits_quoted, screenplayCredits("standard", 30, FLOOR, true)); assert.equal(ep.outline.screenplay.cast[0].look, LOOKS); assert.equal(ep.outline.screenplay.cast[0].person, true); assert.match(JSON.stringify(calls[0].messages), /This is a REAL PERSON/);
  const input: any = await filmInput(x.sb, "u1", oneoff([m]), ep); assert.equal(input.style_id, "watercolor"); assert.equal(input.style_ref_urls.length, 4); assert.equal(input.cast[0].person, true); assert.equal(input.cast[0].own_voice_key, "u1/v.mp3"); assert.equal(input.screenplay.cast[0].voice, "a low warm young man's voice");
  const silent: any = await filmInput(x.sb, "u1", oneoff([m]), { ...ep, mode: "action" }); assert.equal(silent.cast[0].own_voice_key, undefined, "a film without words has no voice to copy");
  const free: any = await filmInput(x.sb, "u1", oneoff([{ ...m, photo: null, own_voice: null }]), { ...ep, outline: { ...ep.outline, look_id: undefined } }); assert.equal(free.style_id, undefined); assert.equal(free.cast[0].person, undefined); assert.equal(free.screenplay.cast[0].voice, undefined);
  // (Dec 24 2026: what a copy keeps of its clip goes to the film server, which shows the engine that place and that moment; no copy, nothing said)
  assert.equal(free.keeps, undefined); const keeps = async (copy: any) => { const y: any = await filmInput(x.sb, "u1", oneoff([m]), { ...ep, outline: { ...ep.outline, ref_ids: [PIC], copy } }); return [y.keeps, y.copy]; };
  // (Dec 27 2026: a SEKAI film that follows its clip: the engine was told "their look, not their place", frames of any moment)
  const follows = async (more: any) => ((await filmInput(x.sb, "u1", oneoff([m]), { ...ep, outline: { ...ep.outline, ref_ids: [PIC], ref_use: "follow", ...more } })) as any).keeps;
  assert.deepEqual(await follows({ asked: undefined, script: undefined }), { place: true, story: true }); assert.deepEqual(await follows({ asked: "on the moon", script: undefined }), { place: false, story: true }, "their words may move it");
  assert.deepEqual(await follows({ asked: undefined, script: "He runs." }), { place: false, story: false }); assert.equal(await follows({ ref_use: "look" }), undefined, "only its look: its place is the story's own"); assert.equal(await follows({ ref_ids: [] }), undefined);
  assert.deepEqual(await keeps({ characters: "same", setting: "same", story: "same" }), [{ place: true, story: true }, true]); assert.deepEqual(await keeps({ characters: "mine", setting: "new", story: "new" }), [{ place: false, story: false }, undefined]);
});

const HZ = 24000, talk = (s: number, o: { noise?: number; gap?: number; level?: number } = {}) => { const d = new Float32Array(Math.round(s * HZ)); for (let i = 0; i < d.length; i++) { const t = i / HZ, on = (t % 1) < (1 - (o.gap ?? 0.25)); d[i] = Math.max(-1, Math.min(1, (on ? (o.level ?? 0.3) * Math.sin(2 * Math.PI * 180 * t) : 0) + (o.noise ?? 0.001) * Math.sin(i * 7.3))); } return d; };
test("a clip measured: how much talking, long gaps closed up, noise, distortion; said, never blocking", () => {
  const h = measureVoice(talk(20)); assert.ok(h.talk > 13 && h.talk < 17, String(h.talk)); assert.ok(h.clear_db > 30); assert.equal(h.clipped, 0); assert.ok(h.kept.length / HZ <= 20.01);
  const gaps = new Float32Array(20 * HZ); gaps.set(talk(3), 0); gaps.set(talk(3), 14 * HZ); const g = measureVoice(gaps); assert.ok(g.kept.length / HZ < 8, `long gaps closed: ${g.kept.length / HZ}`); assert.ok(measureVoice(talk(45)).kept.length <= 30 * HZ);
  assert.ok(measureVoice(new Float32Array(5 * HZ)).talk < 0.1, "silence is no talking"); assert.equal(measureVoice(new Float32Array(0)).talk, 0);
  const l: any = { talking: true, child: false, speakers: 1, music: false, noise: "none", echo: false, sex: "male", accent: "", voice: "v" };
  assert.deepEqual(voiceNotes(h, l), []); assert.match(voiceNotes(measureVoice(talk(5)), l)[0], /^Only \d seconds of talking/); assert.equal(voiceNotes(h, { ...l, speakers: 2, music: true, noise: "loud", echo: true }).length, 4); assert.match(voiceNotes(measureVoice(talk(20, { level: 1.6 })), l).join(), /distorted/); assert.match(voiceNotes(measureVoice(talk(20, { noise: 0.12 })), null).join(), /a lot of noise/);
});

test("a clip becomes a character's voice: the tick is needed, a named character keeps the engine's, a child or nobody talking is refused; a line to hear; a new one or none deletes the old clip", async () => {
  forgetBibleColumn(); forgetOwnVoices();
  const cast = [{ id: "m1", name: "Mark", describe: "a man", asset_id: PIC, drawn: true, added_at: "x" }, { id: "m2", name: "Naruto", describe: "x", asset_id: "a2", drawn: true, fan: "Naruto", added_at: "x" }];
  const x = db({ studio_shows: [oneoff(cast)] }), e = engines([{}]), L: any = { talking: true, child: false, speakers: 1, music: true, noise: "none", echo: false, sex: "male", accent: "Australian", voice: "A man in his twenties, warm, mid-low pitch, Australian accent, slightly raspy texture, easy pace, friendly energy, words that trail off at the end of nearly every sentence he says to you" };
  const spoken: any[] = [], d: any = { ...deps(async (u: string, i: any) => (/requests\/r\d+$/.test(u) ? new Response(JSON.stringify({ audio: { url: "https://cdn/v.wav" } }), { status: 200 }) : e.fetch(u, i))), decode: async () => talk(14), encode: async (p: Float32Array) => Buffer.from(`mp3 ${p.length}`), toMp3: async (b: Buffer) => b, listen: async () => L, speak: async (t: string, l: any) => { spoken.push([t, l.accent]); return Buffer.from("line"); } };
  const add = async (id: string, o: any = {}, dd = d) => addOwnVoice(x.sb, dd, "u1", await readShow(x.sb, "u1", SHOW, "anime"), id, { audio: Buffer.from("snd"), permission: true, ...o });
  await assert.rejects(add("m1", { permission: false }), /Tick that this is your voice/); await assert.rejects(add("m2"), /Naruto keeps the voice the video engine gives/); await assert.rejects(add("m1", { audio: Buffer.alloc(0) }), /No sound arrived/); await assert.rejects(add("m1", {}, { ...d, listen: async () => ({ ...L, child: true }) }), /sounds like a child/); await assert.rejects(add("m1", {}, { ...d, listen: async () => ({ ...L, talking: false }) }), /could not hear anyone/); await assert.rejects(add("m1", {}, { ...d, decode: async () => new Float32Array(10 * HZ) }), /almost no talking/); await assert.rejects(add("m1", {}, { ...d, decode: async () => { throw new Error("x"); } }), /no sound we can read/);
  assert.equal(x.files.size, 0, "nothing is kept of a clip that was refused");
  const v = (await add("m1")).cast[0].own_voice!; assert.ok(v.describe.length <= 190 && /Australian accent/.test(v.describe) && !/\s$/.test(v.describe)); assert.deepEqual([v.sex, v.seconds > 8, v.notes.length], ["male", true, 1]); assert.match(v.sample_key!, /-sample\.mp3$/); assert.equal(spoken[0][1], "Australian"); assert.deepEqual(Object.keys(e.draws[0]).sort(), ["source_audio_url", "target_voice_audio_url"]);
  const seen: any = await viewShow(x.sb, await readShow(x.sb, "u1", SHOW, "anime"), []); assert.match(seen.cast[0].own_voice.sample, /^https:/); assert.equal(seen.cast[0].own_voice.key, undefined); assert.equal(seen.cast[1].own_voice, null);
  // a sample that cannot be made never loses the voice
  const w = (await add("m1", {}, { ...d, speak: async () => { throw new Error("down"); } })).cast[0].own_voice!; assert.equal(w.sample_key, null); assert.ok(x.removed.includes(v.key) && x.removed.includes(v.sample_key!), "the clip before it is deleted");
  assert.equal((await dropOwnVoice(x.sb, "u1", await readShow(x.sb, "u1", SHOW, "anime"), "m1")).cast[0].own_voice, undefined); assert.ok(x.removed.includes(w.key));
  // the hour's limit says when there is room again
  forgetOwnVoices(); const from = Date.UTC(2026, 11, 31, 9), clip = async (now: number) => addOwnVoice(x.sb, d, "u1", await readShow(x.sb, "u1", SHOW, "anime"), "m1", { audio: Buffer.from("snd"), permission: true }, now);
  for (let k = 0; k < 12; k++) await clip(from + k * 60_000);
  await assert.rejects(clip(from + 20 * 60_000), (e: any) => e.code === "voices_many" && e.status === 429 && e.message === "You've used all 12 tries for this hour. You can add another in 40 minutes.");
  await clip(from + 3600_000); forgetOwnVoices();
});

test("a voice from one second of talking is said over until there is enough to copy; a longer one is left alone", async () => {
  const { filled } = await import("../src/studio-anime-own-voice.js"), one = new Float32Array(24000).fill(0.5), long = new Float32Array(24000 * 4);
  assert.ok(filled(one).length >= 24000 * 6); assert.equal(filled(one)[24000 + 100], 0, "a breath between"); assert.equal(filled(one)[24000 + 3600 + 10], 0.5); assert.equal(filled(long), long); assert.equal(filled(new Float32Array(0)).length, 0);
  const { OWN_VOICE_LIMITS } = await import("../src/studio-anime-own-voice.js"), { TOON_LIMITS } = await import("../src/studio-toonshift.js");
  // (the owner's clip: 1 s by the words, 0.6 s by the measure of talking; a voice Toonshift offers is never turned down here)
  assert.ok(OWN_VOICE_LIMITS.least_s <= TOON_LIMITS.voice_least_s * 0.55);
});

test("real people: their words are ours, only their clothes may change; each is seen in the first three beats, or it is sent back", async () => {
  const { screenplayAsk, screenplayCraftFaults } = await import("../src/studio-anime-screenplay.js"), { dressedAs } = await import("../src/studio-anime-likeness.js");
  const person = (id: string, name: string) => ({ id, name, describe: "a man in a beanie", person: true }) as any, two = [person("a", "Ana"), person("b", "Ben")];
  assert.match(screenplayAsk({ cast: two, seconds: 30, note: "a fight" }), /AS DESCRIBED[\s\S]*WEARS: [\s\S]*\(each of the real people\)/); assert.doesNotMatch(screenplayAsk({ cast: [two[0]], seconds: 30, note: "a fight" }), /each of the real people/);
  const sp: any = (...what: string[]) => ({ cast: [{ id: "a", label: "the man in the cream beanie", look: "x" }, { id: "b", label: "the man in the blue beanie", look: "x" }], beats: what.map((w, i) => ({ from: i * 2, to: i * 2 + 2, camera: "close-up", what: w })) });
  const late = ["The man in the cream beanie sits alone.", "He looks up.", "The door opens.", "The man in the blue beanie walks in."];
  assert.match(screenplayCraftFaults(sp(...late), 8, two).join(), /first three beats leave out the man in the blue beanie/);
  assert.doesNotMatch(screenplayCraftFaults(sp(late[0], late[3], late[1], late[2]), 8, two).join(), /leave out/);
  assert.doesNotMatch(screenplayCraftFaults(sp(...late), 8, two.map((x) => ({ ...x, person: false }))).join(), /leave out/, "drawn characters: as before");
  assert.equal(dressedAs(LOOKS, "WEARS: black steel armour, black boots."), "A grown anime man, about 24, big-framed: thick neck. Wears: black steel armour, black boots."); assert.equal(dressedAs(LOOKS, ""), LOOKS);
});

test("drawn from the photo: the face from the photo and the look's frames, then the show's hand; a restart pays for neither twice; a refused photo is not sent another way; an engine that is down falls back to the words", async () => {
  const setup = async (photo: any = {}) => { forgetBibleColumn(); forgetPhotos(); const x = db({ studio_shows: [oneoff()], studio_assets: [asset(), asset({ id: "22222222-2222-4222-8222-222222222222", object_key: "u1/two.jpg" })], studio_jobs: [] }); const q: any = await quoteCast(x.sb, "u1", { studio: "anime", show_id: SHOW, name: "Mark", photo: { asset_id: PIC, looks: ["sakuga"], consent: true, ...photo } }, PLANS, { admin: false, env: SEEN as any, deps: deps(engines([READ]).fetch, SEEN) as any }); return { x, q }; };
  const step = (d: any) => (/^Image 1 is a photo of a real person\. Image 2 is the approved design/.test(d.prompt) ? "hand" : /^Image 1 is a photo of a real person/.test(d.prompt) ? "face" : "words");
  { const { x, q } = await setup(); assert.equal(q.options.cartoon_cast.photo.face, true); assert.equal(q.credits, creditsForCost(photoUsd(2, true), FLOOR)); assert.ok(q.credits * FLOOR >= photoUsd(2, true) * 2 - 0.03, "half is left");
    const run = engines([GOOD], { designs: reads() }), k = hooks(); assert.equal(await runCastJob(x.sb, deps(run.fetch, SEEN) as any, job(q), k.h), "done", JSON.stringify(k.fails));
    const face = run.draws.filter((d) => step(d) === "face"), hand = run.draws.filter((d) => step(d) === "hand"); assert.deepEqual([face.length, hand.length, run.draws.length], [2, 2, 4]);
    assert.match(face[0].image_urls[0], /^data:image\/jpeg;base64,/); assert.deepEqual(face[0].image_urls.slice(1).map((u: string) => u.split("/").pop()), ["sakuga-close.jpg", "sakuga-day.jpg"]); assert.equal(hand[0].image_urls.length, 4); assert.match(hand[0].image_urls[1], /studio-outputs\/u1\/.*-face\.jpg$/);
    for (const d of run.draws) { assert.doesNotMatch(d.prompt, /cross-hatched|\bfair\b/, "no skin word, no hatching"); assert.match(d.prompt, /dark skin stays as dark/); }
    const out = x.rpc.at(-1)![1].p_outputs; assert.deepEqual(out.map((y: any) => y.photo_look.id), ["sakuga", "sakuga:2"]); assert.ok(out.every((y: any) => /photo\/sakuga(-\d)?-1\.jpg$/.test(y.key)), "never the first step's picture");
    // begun again after the first step: only the second is drawn
    const st = structuredClone(k.kept.at(-1)); for (const l of Object.values(st.photo) as any[]) { l.draws = []; delete l.request; } const rest = engines([GOOD]); await runCastJob(x.sb, deps(rest.fetch, SEEN) as any, job(q, { progress: st }), hooks().h); assert.deepEqual(rest.draws.map(step), ["hand", "hand"]); }
  { const { x, q } = await setup({ more: ["22222222-2222-4222-8222-222222222222"], note: "My nose is wider" }), run = engines([{ ...GOOD, blank: false, fault: "a logo on the chest" }, GOOD]); await runCastJob(x.sb, deps(run.fetch, SEEN) as any, job(q), hooks().h);
    const f = run.draws.filter((d) => step(d) === "face"); assert.equal(f[0].image_urls.length, 4); assert.match(f[0].prompt, /Image 4 is another photo of the same person/); assert.match(f[0].prompt, /My nose is wider/); assert.ok(f.some((d) => /THE LAST DRAWING WAS WRONG: a logo on the chest/.test(d.prompt))); }
  { const { x, q } = await setup(), run = engines([GOOD], { nsfw: () => true }), k = hooks(); assert.equal(await runCastJob(x.sb, deps(run.fetch, SEEN) as any, job(q), k.h), "failed:photo_engine_refused"); assert.ok(run.draws.every((d) => step(d) === "face"), "turned down: not sent in other words"); }
  { const { x, q } = await setup(), run = engines([GOOD], { nsfw: (p) => /approved design/.test(p) }), k = hooks(); assert.equal(await runCastJob(x.sb, deps(run.fetch, SEEN) as any, job(q), k.h), "done"); assert.ok(!run.draws.some((d) => step(d) === "words"), "the first drawing is used"); }
  { const { x, q } = await setup(), run = engines([GOOD]), down: any = async (u: string, i: any) => (i?.method === "POST" && /nano-banana/.test(String(u)) ? new Response("{}", { status: 400 }) : run.fetch(u, i)), k = hooks(); assert.equal(await runCastJob(x.sb, deps(down, SEEN) as any, job(q), k.h), "done", JSON.stringify(k.fails)); assert.deepEqual([...new Set(run.draws.map(step))], ["words"]); }
});

test("the film server is told to show photo people on their drawing: only then, and not with the switch off", async () => {
  const film = async (env: any, photo: boolean) => { forgetEpisodes(); forgetBibleColumn(); const m: any = { id: "m1", name: "Mark", describe: LOOKS, asset_id: PIC, drawn: true, added_at: "x", ...(photo ? { photo: { asset_id: PIC, look: "watercolor" } } : {}) }, x = db({ studio_shows: [oneoff([m])], studio_assets: [asset()], studio_episodes: [], studio_jobs: [] });
    const sp = { title: "Roof", logline: "l", plot: { setup: "a", development: "b", turn: "c", payoff: "d" }, premise: "a young man on a roof", world: "a roof at dusk", cast: [{ id: "m1", label: "the man in the cap", look: "a man in a red coat" }], beats: Array.from({ length: 10 }, (_v, i) => ({ from: i * 3, to: i * 3 + 3, camera: "close-up", what: "the man in the cap looks up", sound: "wind", hit: false, line: null })) };
    const fetch: any = async () => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(sp) } }], usage: { cost: 0.05 } }), { status: 200 });
    const ep: any = await writeEpisode(x.sb, { env, fetch, log: () => undefined } as any, "u1", oneoff([m]), "starter", { kind: "short", aspect: "16:9", seconds: 30, note: "he waits on a roof", cast_ids: ["m1"] }, FLOOR); if (!x.t.studio_episodes.some((e: any) => e.id === ep.id)) x.t.studio_episodes.push(ep);
    return ((await quoteAnimeEpisode(x.sb, "u1", { show_id: SHOW, episode_id: ep.id }, PLANS, { admin: true, env } as any)) as any).options.anime_episode; };
  assert.equal((await film(SEEN, true)).people_board, true); assert.equal("people_board" in (await film(SEEN, false)), false); assert.equal("people_board" in (await film(OPEN, true)), false);
});

test("photo people: the painter is told how deep the skin is, never a colour to paint", async () => {
  const { skinDepth, facePrompt, handPrompt } = await import("../src/studio-anime-likeness.js");
  assert.deepEqual(["fair with a warm pink tone", "light tan with a warm golden tone", "brown with a warm reddish undertone", "very dark, even", "very fair, freckled", ""].map(skinDepth), ["fair", "light tan", "brown", "very dark", "very fair", ""]);
  const d: any = { who: "man", age: "about 35", build: "average", headwear: "", glasses: "", beard: "", skin: "fair with a warm pink tone" };
  for (const make of [facePrompt, handPrompt]) { const p = make(d, "Character sheet in ink", { frames: 2 }); assert.match(p, /skin is FAIR: draw it light/); assert.doesNotMatch(p, /warm pink/); assert.match(make({ ...d, skin: "dark brown, even" }, "x", { frames: 1 }), /truly dark/); }
});
