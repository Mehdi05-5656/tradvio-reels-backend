// A storyboard's settings changed after it was written (Dec 26 2026): quality on the row, the rest by writing the same
// story again in the same storyboard.
import test from "node:test";
import assert from "node:assert/strict";
import { againAsk, againRefused, againWords, boardRev, inJapanese, settingsOf, switched } from "../src/studio-anime-again.js";
import { forgetEpisodes, writeEpisode } from "../src/studio-anime-episode.js";
import { screenplayAsk, SCREENPLAY_WRITER } from "../src/studio-anime-screenplay.js";
import { registerAnime } from "../src/studio-anime-show.js";
import { screenplayCredits } from "../src/studio-anime.js";
import { PLANS } from "../src/studio.js";
import { creditValueFloor } from "../src/studio-pricing.js";

const FLOOR = 0.01609, SHOW = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", EP = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", OTHER = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const ENV = { STUDIO_ANIME_ENABLED: "true", STUDIO_ANIME_OPEN: "true", HIGGSFIELD_API_KEY: "h", ANTHROPIC_API_KEY: "a", FAL_KEY: "f" };
const cast = [{ id: "m1", name: "Sora Ito", describe: "lean, white hair, yellow rain jacket", asset_id: "a1", drawn: true }, { id: "m3", name: "Mika Tan", describe: "short dark hair, glasses, white apron", asset_id: "a3", drawn: true }];
const show = (): any => ({ id: SHOW, user_id: "u1", name: "Lantern Courier", look: "anime", studio: "anime", state: "live", created_at: "2026-12-01", updated_at: "2026-12-02", cast,
  bible: { logline: "A courier fights lantern spirits.", world: "A harbour city.", rules: [], tone: "", relationships: "", places: [], running_gags: [], banned: [], characters: [],
    anime: { genre: "shonen_action", idea: "i", arc: ["a"], places: [{ id: "p1", name: "Gate", describe: "stone arch", layout: "x" }], proposed: [], style: { id: "sakuga", jp: "x", name: "Sakuga Battle", bible: "STYLE: hand-drawn shonen sakuga.", sheet: "s", frame: "f" } } } });
const beats = (total: number, len: number, line = false) => Array.from({ length: total / len }, (_v, i) => ({ from: i * len, to: (i + 1) * len, camera: "races alongside", what: "the white-haired courier dashes across the wet rooftops, coat snapping", ...(i === 1 ? { hit: true } : {}), sound: "wind", ...(line && i === 1 ? { line: { who: "m1", text: "Give it back!", how: "shouting" } } : {}) }));
const CAST = [{ id: "m1", label: "the white-haired courier", look: "Lean build. White hair. Yellow rain jacket." }];
const SP = (total: number, line = false) => ({ title: "A New Title", logline: "Written again.", plot: { setup: "a", development: "b", turn: "c", payoff: "d" }, premise: "a white-haired courier races across the rooftops", world: "harbour rooftops at dusk", cast: CAST, beats: beats(total, 3, line) });
const row = (o: any = {}): any => ({ id: EP, user_id: "u1", show_id: SHOW, number: 2, title: "Rooftop Run", logline: "A courier outruns the rain.", mode: "action", minutes: null, tier: "standard", state: "outline", kind: "short", seconds: 60, aspect: "16:9", language: "en", credits_quoted: 505, created_at: "2026-12-26", updated_at: "2026-12-26",
  ...o, outline: { title: "Rooftop Run", logline: "x", previously: "", cliffhanger: "", hook: "h", props: [], scenes: [], seconds: 60, motion_seconds: 60, asked: "Sora runs from the rain", screenplay: { v: 1, premise: "a courier races the rain", world: "rooftops", cast: CAST, art: "a", sound: "s", beats: [{ ...beats(60, 3)[0], what: "the white-haired courier leaps the SIGNAL FIRE" }, ...beats(60, 3).slice(1)] }, ...(o.outline ?? {}) } });
/** The tables the routes read, with what is written kept. */
function db(o: { row?: any; jobs?: any[] } = {}) {
  const eps = [row({ id: OTHER, number: 1, title: "The First One", logline: "Already told." }), o.row ?? row()], saved: any[] = [], inserted: any[] = [];
  const tables: Record<string, any[]> = { studio_episodes: eps, studio_shows: [show()], studio_jobs: o.jobs ?? [], studio_assets: [{ id: "a1", user_id: "u1", object_key: "k1", status: "ready" }], studio_customers: [{ user_id: "u1", plan_id: "creator", status: "active" }] };
  const sb: any = { storage: { from: () => ({ createSignedUrl: async () => ({ data: { signedUrl: "https://x/y" }, error: null }), createSignedUrls: async (k: string[]) => ({ data: k.map((x) => ({ path: x, signedUrl: "https://x/y" })), error: null }) }) },
    from: (t: string) => { let rows = [...(tables[t] ?? [])], patch: any = null; const run = () => { if (patch) { for (const r of rows) Object.assign(r, patch); if (rows.length) saved.push(patch); } return rows; };
      const q: any = { select: () => q, order: () => q, limit: () => q, or: () => q, gte: () => q, gt: () => q, lt: () => q, not: () => q, is: () => q, contains: () => q, filter: () => q,
        eq: (c: string, v: any) => { if (!c.includes(">") && rows.some((r) => c in r)) rows = rows.filter((r) => r[c] === v); return q; }, neq: (c: string, v: any) => { rows = rows.filter((r) => r[c] !== v); return q; }, in: (c: string, v: any[]) => { if (rows.some((r) => c in r)) rows = rows.filter((r) => v.includes(r[c])); return q; },
        update: (v: any) => { patch = v; return q; }, insert: (v: any) => { inserted.push([t, v]); return q; }, upsert: () => q, maybeSingle: async () => { const r = run()[0]; return { data: r ? { ...r } : null, error: null }; }, single: async () => ({ data: run()[0] ?? null, error: null }), then: (res: any, rej: any) => Promise.resolve({ data: run(), error: null }).then(res, rej) };
      return q; }, rpc: async () => ({ data: null, error: null }) };
  return { sb, saved, inserted, eps };
}
const writer = (answer: any, during?: () => void) => { const calls: any[] = []; return { calls, d: { env: ENV, log: () => undefined, sleep: async () => undefined, planOf: async () => "creator" as const, fetch: (async (_u: string, init: any) => { calls.push(JSON.parse(init.body)); during?.(); return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(answer) } }], usage: { cost: 0.05 } }), { status: 200 }); }) as any } as any }; };

test("what the writer is asked: what they first wanted, the characters in it, the settings asked for; the rest as it is", () => {
  assert.deepEqual(settingsOf(row()), { kind: "short", seconds: 60, shape: "wide", mode: "action", language: "en" });
  assert.deepEqual(againAsk(row(), { seconds: 30, aspect: "9:16", kind: "short" }, { oneoff: false, live: ["m1", "m3"] }), { kind: "short", seconds: 30, aspect: "9:16", mode: "action", language: "en", tier: "standard", note: "Sora runs from the rain", cast_ids: ["m1"] });
  assert.deepEqual(againAsk(row(), { kind: "episode", minutes: 3, mode: "acted", language: "ja", tier: "best" }, { oneoff: false, live: ["m1"] }), { kind: "episode", minutes: 3, aspect: "16:9", mode: "acted", language: "ja", tier: "best", note: "Sora runs from the rain", cast_ids: ["m1"] });
  const own = againAsk(row({ outline: { asked: undefined, script: "He runs.", ref_ids: ["r1"], ref_use: "follow" } }), {}, { oneoff: true, live: ["m1"] }) as any;
  assert.deepEqual([own.script, own.note, own.ref_ids, own.ref_use], ["He runs.", undefined, ["r1"], "follow"]);
  assert.equal((againAsk(row({ outline: { asked: undefined } }), {}, { oneoff: true, live: [] }) as any).note, "A courier outruns the rain.", "a one-off always has something to go on");
});
test("a film made from their clip keeps the clip's length and shape; an old storyboard is planned again", () => {
  assert.equal(againRefused(row()), null);
  for (const o of [{ copy: { characters: "same" } }, { toon: { kind: "after" } }]) { assert.match(againRefused(row({ outline: o }))!, /follows your clip/); assert.throws(() => againAsk(row({ outline: o }), { seconds: 30 }, { oneoff: true, live: ["m1"] }), /follows your clip/); }
  assert.match(againRefused(row({ outline: { screenplay: undefined } }))!, /older version/);
});
test("the writer reads the storyboard as it stands and what changes about it", () => {
  const w = againWords(row(), { kind: "short", seconds: 30, shape: "tall", mode: "acted", language: "en" });
  assert.match(w, /SIGNAL FIRE/); assert.match(w, /the white-haired courier \(id m1\)/); assert.match(w, /It was 60 seconds and is now 30: keep the opening/); assert.match(w, /now upright/); assert.match(w, /The characters now speak/);
  const same = againWords(row(), { ...settingsOf(row()), language: "ja" }); assert.doesNotMatch(same, /It was/); assert.doesNotMatch(same, /Sora/, "nobody is named where the engine reads");
});
test("a film written the first time is asked for exactly as before", () => {
  const o = { cast: [], note: "a fight", seconds: 30 }; assert.equal(screenplayAsk(o), screenplayAsk({ ...o, before: undefined })); assert.doesNotMatch(screenplayAsk(o), /STORYBOARD THE PERSON HAS/);
  assert.doesNotMatch(SCREENPLAY_WRITER({ seconds: 30, shape: "wide", mode: "action", language: "en", genre: "x", lessons: [] } as any), /STORYBOARD THE PERSON HAS/);
});
test("written again in its place: same film, number and title, new script, settings and price; no second film", async () => {
  forgetEpisodes(); const { sb, saved, inserted, eps } = db(), { d, calls } = writer(SP(30, true)), ep = eps[1];
  const r = await writeEpisode(sb, d, "u1", show(), "creator", againAsk(ep, { seconds: 30, aspect: "9:16", mode: "acted" }, { oneoff: false, live: ["m1", "m3"] }), FLOOR, Date.now(), ep);
  assert.deepEqual([r.id, r.number, r.title, r.seconds, r.aspect, r.mode, r.state], [EP, 2, "Rooftop Run", 30, "9:16", "acted", "outline"]);
  assert.equal(r.outline.title, "Rooftop Run"); assert.equal(r.outline.asked, "Sora runs from the rain"); assert.equal(r.outline.screenplay!.beats.at(-1)!.to, 30);
  assert.equal(r.credits_quoted, screenplayCredits("standard", 30, FLOOR, true)); assert.equal(saved.length, 1); assert.equal(inserted.filter(([t]) => t === "studio_episodes").length, 0);
  const said = JSON.stringify(calls[0]); assert.match(said, /SIGNAL FIRE/); assert.match(said, /The First One/); assert.doesNotMatch(said, /2\. Rooftop Run/, "it is not told to avoid its own story");
});
test("started, or thrown away, while it is written: left as it is", async () => {
  for (const [name, during] of [["started", (x: any) => x.jobs.push({ id: "j", user_id: "u1", status: "queued", options: { anime_episode: { show_id: SHOW, episode_id: EP } } })], ["thrown away", (x: any) => { x.eps[1].state = "removed"; }]] as const) {
    forgetEpisodes(); const jobs: any[] = [], x = { ...db({ jobs }), jobs }, { d } = writer(SP(30), () => during(x)), ep = { ...x.eps[1] };
    await assert.rejects(writeEpisode(x.sb, d, "u1", show(), "creator", againAsk(ep, { seconds: 30 }, { oneoff: false, live: ["m1"] }), FLOOR, Date.now(), ep), /left as it is/, name); assert.equal(x.saved.length, 0, name);
  }
});
test("the plan and the lengths are checked before anything is written", async () => {
  forgetEpisodes(); const { sb, eps } = db(), { d, calls } = writer(SP(30)), again = (raw: any, plan: any) => writeEpisode(sb, d, "u1", show(), plan, againAsk(eps[1], raw, { oneoff: false, live: ["m1"] }), FLOOR, Date.now(), eps[1]);
  await assert.rejects(again({ aspect: "9:16", seconds: 90 }, "creator"), /10 to 60 seconds/); await assert.rejects(again({ kind: "episode", minutes: 3 }, "starter"), /Starter makes shorts/); await assert.rejects(again({ kind: "episode" }, "creator"), /3 or 5 minutes/); assert.equal(calls.length, 0);
});
function routes(x: ReturnType<typeof db>, d: any) {
  const h: Record<string, any> = {}, app: any = { use: () => undefined }; for (const m of ["get", "post", "patch", "delete"]) app[m] = (p: string, f: any) => { h[`${m.toUpperCase()} ${p}`] = f; };
  registerAnime(app, () => x.sb, d);
  return async (k: string, body: any, episode = EP) => { let status = 200, out: any; const res: any = { status: (n: number) => { status = n; return res; }, json: (v: any) => { out = v; return res; }, setHeader: () => undefined, set: () => res }; await h[k]({ params: { id: SHOW, episode }, body, query: {}, headers: {}, auth: { user_id: "u1" } }, res); return { status, out }; };
}
const PATCH = "PATCH /api/studio/anime/shows/:id/episodes/:episode", AGAIN = "POST /api/studio/anime/shows/:id/episodes/:episode/again", TRUE_FLOOR = creditValueFloor(PLANS);
test("the page's requests: quality switches at once with its price and leaves the script; a script edit leaves the quality", async () => {
  const x = db(), { d, calls } = writer(SP(30)), call = routes(x, d), before = JSON.stringify(x.eps[1].outline.screenplay);
  const r = await call(PATCH, { tier: "best" }); assert.equal(r.status, 200, JSON.stringify(r.out)); assert.equal(x.eps[1].tier, "best"); assert.equal(x.eps[1].credits_quoted, screenplayCredits("best", 60, TRUE_FLOOR, true)); assert.equal(JSON.stringify(x.eps[1].outline.screenplay), before); assert.equal(calls.length, 0);
  await call(PATCH, { beats: [{ i: 0, what: "the white-haired courier waits" }] }); assert.equal(x.eps[1].tier, "best"); assert.equal(x.eps[1].outline.screenplay.beats[0].what, "the white-haired courier waits");
  await call(PATCH, { tier: "platinum" }); assert.equal(x.eps[1].tier, "best");
});
test("the page's requests: written again; refused once made or for a film that follows a clip", async () => {
  forgetEpisodes(); const x = db(), { d } = writer(SP(30)), call = routes(x, d);
  const r = await call(AGAIN, { kind: "short", seconds: 30, aspect: "9:16", mode: "action", language: "en", tier: "standard" }); assert.equal(r.status, 200, JSON.stringify(r.out)); assert.equal(r.out.show.films.find((f: any) => f.id === EP).seconds, 30);
  x.eps[1].state = "making"; const made = await call(AGAIN, { seconds: 15 }); assert.equal(made.status, 409);
  x.eps[1].state = "outline"; x.eps[1].outline = { ...x.eps[1].outline, copy: { characters: "same" } }; const clip = await call(AGAIN, { seconds: 15 }); assert.equal(clip.status, 400); assert.match(JSON.stringify(clip.out), /follows your clip/);
});

/** answers the translator; keeps what it was asked */
const translator = (say: (id: string, n: number) => string | null, during?: () => void) => { const asked: any[][] = []; return { asked, d: { env: ENV, log: () => undefined, sleep: async () => undefined, planOf: async () => "creator" as const, fetch: (async (url: string, init: any) => {
  assert.match(String(url), /anthropic/, "only the translator is asked, never the writer"); const items = JSON.parse(JSON.parse(init.body).messages[0].content); asked.push(items); during?.();
  const lines = Object.fromEntries(items.map((x: any) => [x.id, say(x.id, asked.length)]).filter((x: any) => x[1])); return { ok: true, status: 200, json: async () => ({ model: "claude-haiku-5-5", stop_reason: "end_turn", usage: {}, content: [{ type: "text", text: JSON.stringify({ lines }) }] }) }; }) as any } }; };
const TALKS = (o: any = {}) => { const r = row({ mode: "acted", ...o }), sp = r.outline.screenplay; sp.beats = sp.beats.map((b: any, i: number) => (i === 1 || i === 4 ? { ...b, line: { who: "m1", text: `Line ${i}.`, how: "grinning" } } : b)); return r; };
const actions = (r: any) => JSON.stringify(r.outline.screenplay.beats.map((b: any) => [b.from, b.to, b.camera, b.what, b.line?.text]));
test("the shape switches at once: the script is not touched and nobody is asked to write", async () => {
  const x = db(), { d, calls } = writer(SP(30)), call = routes(x, d), before = JSON.stringify(x.eps[1].outline.screenplay), cost = x.eps[1].credits_quoted;
  const r = await call(PATCH, { aspect: "9:16" }); assert.equal(r.status, 200, JSON.stringify(r.out)); assert.equal(x.eps[1].aspect, "9:16"); assert.equal(JSON.stringify(x.eps[1].outline.screenplay), before); assert.equal(x.eps[1].credits_quoted, cost, "the shape does not change the price"); assert.equal(calls.length, 0);
  await call(PATCH, { aspect: "16:9", tier: "best" }); assert.deepEqual([x.eps[1].aspect, x.eps[1].tier], ["16:9", "best"]);
});
test("a tall film is at most a minute, and a film that follows a clip keeps its shape and voice", async () => {
  for (const long of [{ seconds: 90 }, { kind: "episode", seconds: 180, minutes: 3 }]) assert.throws(() => switched(row(long), { aspect: "9:16" }), /up to 60 seconds/);
  const clip = row({ outline: { copy: { characters: "same" } } }); assert.throws(() => switched(clip, { aspect: "9:16" }), /follows your clip/); assert.throws(() => switched(clip, { language: "ja" }), /follows your clip/); assert.deepEqual(switched(clip, { tier: "best" }), { tier: "best" });
  assert.deepEqual(switched(row(), { aspect: "16:9", tier: "standard", language: "en" }), {}, "what is asked for as it is changes nothing"); assert.deepEqual(switched(row(), { beats: [] }), {});
});
test("the voice: only the lines are translated; back to English asks nobody and keeps the Japanese", async () => {
  const x = db({ row: TALKS() }), t = translator((id) => `行くぞ${id}！`), call = routes(x, t.d), before = actions(x.eps[1]);
  const r = await call(PATCH, { language: "ja" }); assert.equal(r.status, 200, JSON.stringify(r.out)); assert.equal(x.eps[1].language, "ja"); assert.equal(actions(x.eps[1]), before); assert.deepEqual(x.eps[1].outline.screenplay.beats.filter((b: any) => b.line).map((b: any) => b.line.text_ja), ["行くぞ1！", "行くぞ4！"]); assert.match(x.eps[1].outline.screenplay.sound, /Japanese/);
  assert.equal(t.asked.length, 1); assert.equal(t.asked[0][0].who, "the white-haired courier"); assert.doesNotMatch(JSON.stringify(t.asked), /Sora/);
  await call(PATCH, { language: "en" }); assert.equal(x.eps[1].language, "en"); assert.match(x.eps[1].outline.screenplay.sound, /English/); await call(PATCH, { language: "ja" }); assert.equal(t.asked.length, 1, "already translated");
  // a line the person changes in a Japanese film is said in Japanese too (it went out in English before)
  await call(PATCH, { beats: [{ i: 1, line: { text: "Not today." } }] }); assert.deepEqual(t.asked[1].map((q: any) => [q.id, q.text]), [["1", "Not today."]]); assert.equal(x.eps[1].outline.screenplay.beats[1].line.text_ja, "行くぞ1！");
});
test("a line the translator leaves out, or answers in English, is asked for again; then nothing is changed", async () => {
  const ok = translator((id, n) => (id === "4" && n === 1 ? "Let's go" : "行くぞ")); const sp = await inJapanese(ok.d as any, TALKS().outline.screenplay, "u1"); assert.equal(ok.asked.length, 2); assert.equal(ok.asked[1].length, 1); assert.equal(sp.beats[4].line!.text_ja, "行くぞ");
  const x = db({ row: TALKS() }), bad = translator((id) => (id === "4" ? null : "行くぞ")), before = JSON.stringify(x.eps[1]); const r = await routes(x, bad.d)(PATCH, { language: "ja" }); assert.equal(r.status, 502); assert.match(JSON.stringify(r.out), /nothing was changed/); assert.equal(JSON.stringify(x.eps[1]), before);
});
test("a film started while its lines are translated is left as it is", async () => {
  const jobs: any[] = [], x = db({ row: TALKS(), jobs }), t = translator(() => "行くぞ", () => jobs.push({ id: "j", user_id: "u1", status: "queued", options: { anime_episode: { show_id: SHOW, episode_id: EP } } }));
  const r = await routes(x, t.d)(PATCH, { language: "ja" }); assert.equal(r.status, 409); assert.equal(x.saved.length, 0);
});
test("a line edited while the lines are translated is kept, and so is the voice", async () => {
  const x = db({ row: TALKS() }); let once = true; const t = translator((id) => `行くぞ${id}`, () => { if (!once) return; once = false; const ep = x.eps[1], sp = ep.outline.screenplay; ep.outline = { ...ep.outline, screenplay: { ...sp, beats: sp.beats.map((b: any, i: number) => (i === 0 ? { ...b, what: "the white-haired courier trips" } : b)) } }; ep.updated_at = "2026-12-26T10:00:00Z"; });
  const r = await routes(x, t.d)(PATCH, { language: "ja" }); assert.equal(r.status, 200, JSON.stringify(r.out)); assert.equal(x.eps[1].language, "ja"); assert.equal(x.eps[1].outline.screenplay.beats[0].what, "the white-haired courier trips"); assert.ok(x.eps[1].outline.screenplay.beats[1].line.text_ja);
});
test("the translator down: an unrelated change in a Japanese film goes through, a changed line says so and changes nothing", async () => {
  const x = db({ row: TALKS({ language: "ja" }) }), t = translator(() => null), call = routes(x, t.d);
  const a = await call(PATCH, { beats: [{ i: 0, what: "the white-haired courier waits" }] }); assert.equal(a.status, 200, JSON.stringify(a.out)); assert.equal(x.eps[1].outline.screenplay.beats[0].what, "the white-haired courier waits");
  const q = await call(PATCH, { tier: "best" }); assert.equal(q.status, 200); assert.equal(x.eps[1].tier, "best");
  const before = JSON.stringify(x.eps[1]), l = await call(PATCH, { beats: [{ i: 1, line: { text: "Not today." } }] }); assert.equal(l.status, 502); assert.equal(JSON.stringify(x.eps[1]), before);
});
test("what the worker is sent after a switch: the new shape, the Japanese lines, the same moments", async () => {
  const { filmInput } = await import("../src/studio-anime-order.js"); const x = db({ row: TALKS() }), t = translator((id) => `行くぞ${id}`), was = JSON.parse(JSON.stringify(x.eps[1]));
  await routes(x, t.d)(PATCH, { language: "ja", aspect: "9:16", tier: "best" }); const send = (ep: any) => (filmInput as any)(x.sb, "u1", show(), ep);
  const before = await send(was), after = await send(x.eps[1]); assert.deepEqual([before.shape, before.language, before.tier], ["16:9", "en", "standard"]); assert.deepEqual([after.shape, after.language, after.tier], ["9:16", "ja", "best"]);
  const bare = (i: any) => ({ ...i, shape: 0, language: 0, tier: 0, screenplay: { ...i.screenplay, sound: 0, beats: i.screenplay.beats.map((b: any) => (b.line ? { ...b, line: { ...b.line, text_ja: undefined } } : b)) } }); assert.deepEqual(JSON.parse(JSON.stringify(bare(after))), JSON.parse(JSON.stringify(bare(before))), "nothing else about the film changes");
  assert.deepEqual(after.screenplay.beats.filter((b: any) => b.line).map((b: any) => b.line.text_ja), ["行くぞ1", "行くぞ4"]);
});
const queued = (id = EP) => ({ id: "j", user_id: "u1", status: "queued", options: { anime_episode: { show_id: SHOW, episode_id: id } } });
test("a film is made only as the person saw it: changed in another tab, nothing is ordered", async () => {
  const { quoteAnimeEpisode } = await import("../src/studio-anime-order.js"), x = db(), call = routes(x, writer(SP(30)).d), saw = boardRev(x.eps[1]);
  const order = (seen?: string) => quoteAnimeEpisode(x.sb, "u1", { show_id: SHOW, episode_id: EP, ...(seen ? { seen } : {}) }, PLANS as any, { admin: true, env: ENV, plan: "creator" });
  const as60 = await order(saw); await call(PATCH, { tier: "best" }); await assert.rejects(order(saw), (e: any) => e.code === "storyboard_changed" && /Nothing was changed or charged/.test(e.message + e.detail));
  const now = await order(boardRev(x.eps[1])); assert.ok(now.credits > as60.credits); assert.equal((await order()).credits, now.credits, "a client that sends nothing is as before"); assert.equal("seen" in now.options.anime_episode, false, "the worker is not sent it");
  const r = await call(PATCH, { tier: "standard" }); assert.equal(r.out.show.films.find((f: any) => f.id === EP).rev, saw, "the page reads it with the film");
});
test("a moment is changed only in the script they were reading; a switch, or the voice, does not get in its way", async () => {
  const x = db({ row: TALKS() }), t = translator(() => "行くぞ"), call = routes(x, t.d), saw = boardRev(x.eps[1]);
  await call(PATCH, { language: "ja", aspect: "9:16", seen: saw }); assert.equal((await call(PATCH, { beats: [{ i: 0, what: "the white-haired courier waits" }], seen: saw })).status, 200);
  const before = JSON.stringify(x.eps[1].outline.screenplay.beats);
  for (const stale of [{ beats: [{ i: 0, what: "the white-haired courier falls" }] }, { remove_beats: [2] }]) { const r = await call(PATCH, { ...stale, seen: saw }); assert.equal(r.status, 409); assert.match(JSON.stringify(r.out), /storyboard_changed/); }
  assert.equal(JSON.stringify(x.eps[1].outline.screenplay.beats), before); assert.equal((await call(PATCH, { tier: "best", seen: saw })).status, 200);
});
test("a change saved while the new script is written is never written over; one made on an old view is not written at all", async () => {
  forgetEpisodes(); const x = db(), { d, calls } = writer(SP(30), () => { const ep = x.eps[1]; ep.outline = { ...ep.outline, screenplay: { ...ep.outline.screenplay, beats: ep.outline.screenplay.beats.map((b: any, i: number) => (i === 0 ? { ...b, what: "the white-haired courier trips" } : b)) } }; }), call = routes(x, d), saw = boardRev(x.eps[1]);
  const r = await call(AGAIN, { kind: "short", seconds: 30, seen: saw }); assert.equal(r.status, 409, JSON.stringify(r.out)); assert.equal(x.eps[1].seconds, 60); assert.equal(x.eps[1].outline.screenplay.beats[0].what, "the white-haired courier trips");
  const asked = calls.length; forgetEpisodes(); assert.equal((await call(AGAIN, { kind: "short", seconds: 30, seen: saw })).status, 409); assert.equal(calls.length, asked, "nobody is asked to write");
});
test("the page reading the show while a script is written (its row touched, nothing changed) does not lose the script", async () => {
  forgetEpisodes(); const x = db(), { d } = writer(SP(30), () => { x.eps[1].updated_at = "2026-12-26T11:00:00Z"; });
  assert.equal((await routes(x, d)(AGAIN, { kind: "short", seconds: 30, seen: boardRev(x.eps[1]) })).status, 200); assert.equal(x.eps[1].seconds, 30);
});
test("a film being made keeps its settings, before the show was read again too", async () => {
  const x = db({ jobs: [queued()] }), call = routes(x, writer(SP(30)).d); for (const b of [{ tier: "best" }, { aspect: "9:16" }, { beats: [{ i: 0, what: "the white-haired courier waits" }] }]) assert.equal((await call(PATCH, b)).status, 409);
  assert.equal(x.saved.filter((s) => s.tier || s.aspect || s.outline).length, 0);
});
test("what happens is changed beside a spoken line: the line keeps its Japanese and nobody is asked to translate it", async () => {
  const x = db({ row: TALKS() }), t = translator((id) => `行くぞ${id}`), call = routes(x, t.d); await call(PATCH, { language: "ja" });
  const down = routes(x, translator(() => null).d), r = await down(PATCH, { beats: [{ i: 1, what: "the white-haired courier trips on a cable", line: { text: "Line 1." } }] }); assert.equal(r.status, 200, JSON.stringify(r.out));
  const b = x.eps[1].outline.screenplay.beats[1]; assert.equal(b.what, "the white-haired courier trips on a cable"); assert.equal(b.line.text_ja, "行くぞ1"); assert.equal(b.line.how, "grinning"); assert.equal(t.asked.length, 1);
});
test("the database not answering for a moment does not lose the new script", async () => {
  forgetEpisodes(); const x = db(); let fail = 0; const { d } = writer(SP(30), () => { fail = 1; }), from = x.sb.from;
  x.sb.from = (t: string) => { const q = from(t); if (t !== "studio_episodes") return q; const one = q.maybeSingle; q.maybeSingle = async () => (fail-- > 0 ? { data: null, error: new Error("timeout") } : one()); return q; };
  const r = await routes(x, d)(AGAIN, { kind: "short", seconds: 30, seen: boardRev(x.eps[1]) }); assert.equal(r.status, 200, JSON.stringify(r.out)); assert.equal(x.eps[1].seconds, 30);
});
