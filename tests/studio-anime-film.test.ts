// Anime Studio, Dec 16 2026 (docs/anime/BUILD.md): the Astra director, shorts, Japanese lines, storyboard edits, the
// order that makes a film and the film's state read from its job.
import test from "node:test";
import assert from "node:assert/strict";
import { askDirector, astraAnswer, astraBody, ASTRA_URL } from "../src/studio-anime-director.js";
import { EPISODE_WRITER, editOutline, episodeSchema, forgetEpisodes, outlineFrom, writeEpisode } from "../src/studio-anime-episode.js";
import { shownView, filmInput, filmsOf, quoteAnimeEpisode, SEX_VOICE, styleRefs, voiceSex } from "../src/studio-anime-order.js";
import { forgetBibleColumn } from "../src/studio-cartoon.js";
import { PLANS } from "../src/studio.js";

const SHOW = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", EP = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const ENV = { STUDIO_ANIME_ENABLED: "true", STUDIO_ANIME_STORY_CHECK: "off", HIGGSFIELD_API_KEY: "h", ANTHROPIC_API_KEY: "a", FAL_KEY: "f" };
const show: any = { id: SHOW, user_id: "u1", name: "Lantern Courier", look: "anime", studio: "anime", state: "live",
  cast: [{ id: "m1", name: "Sora Ito", describe: "white hair, one black lock, yellow jacket", asset_id: "a1", drawn: true, voice: { key: "v/sora.mp3", ref_key: "v/sora6.mp3", seconds: 9, describe: "a bright, determined young hero voice", made_at: "x" } },
    { id: "m2", name: "Mika Tan", describe: "short dark hair, glasses, apron", asset_id: "a2", drawn: true, anime_voices: { ja: "VJA2" } }],
  bible: { logline: "A courier fights lantern spirits.", world: "A harbour city.", rules: ["Spirits fear running water"], tone: "", relationships: "", places: [], running_gags: [], banned: [],
    characters: [{ id: "m2", want: "w", flaw: "f", fear: "x", filter: "y", voice: ["quick", "warm"], samples: [], poses: [], never: [] }],
    anime: { genre: "shonen_action", idea: "i", arc: ["He loses a package", "He wins it back"], places: [{ id: "p1", name: "Mika's ramen street", describe: "wet street", layout: "x", set: { parts: [] } }, { id: "p2", name: "The harbour gate", describe: "stone arch", layout: "y" }],
      proposed: [{ name: "Sora Ito", describe: "d", personality: "p", role: "hero", part: {} }] } } };
const shot = (seconds: number, extra: any = {}) => ({ seconds, kind: "motion", camera: "mid", cast: ["Sora Ito"], action: "Sora braces in the rain", narration: "", narration_ja: "", line: null, impact: false, effort: null, ...extra });
const SHORT = { title: "Take Back the Light", logline: "Sora rips the lantern back.", previously: "ignored for a short", cliffhanger: "The eye opens again.", hook: "A chain snaps taut",
  props: [{ name: "the red lantern", look: "a red paper lantern with a brass ring on top" }, { name: "Goku's staff", look: "red" }, { name: "", look: "no name" }],
  scenes: [{ place: "Mika's ramen street", summary: "the snap", shots: [shot(4, { impact: true, effort: { who: "Sora Ito", kind: "cry", text: "[one single battle cry] Haaah!" } }), shot(5, { line: { who: "Mika Tan", text: "Sora, now!", text_ja: "ソラ、今だ！" }, cast: ["Sora Ito"] }), shot(6)] },
    { place: "The harbour gate", summary: "dropped: a short is one scene", shots: [shot(10)] }] };

test("director: Astra through fal's OpenRouter route, held to the schema; an empty answer is no answer", () => {
  const b = astraBody({ system: "S", user: "U", schema: { type: "object" }, max_tokens: 100 });
  assert.equal(b.model, "openai/gpt-6.3-astra");
  assert.deepEqual(b.messages.map((m) => m.role), ["system", "user"]);
  assert.equal(b.response_format.type, "json_schema");
  assert.deepEqual(astraAnswer({ choices: [{ message: { content: '{"a":1}' } }] }), { a: 1 });
  assert.deepEqual(astraAnswer({ choices: [{ message: { content: '```json\n{"a":2}\n```' } }] }), { a: 2 });
  assert.equal(astraAnswer({ choices: [{ message: { content: null } }] }), null, "content None never counts as an answer (R&D, Dec 16)");
  assert.equal(astraAnswer({ choices: [{ message: { content: "{cut off" } }] }), null);
});

test("director: asks Astra twice, then falls back to Claude; never asks Astra without a fal key or when switched to Claude", async () => {
  const urls: string[] = [];
  const answers = [new Response("{}", { status: 503 }), new Response(JSON.stringify({ choices: [{ message: { content: "" } }] }), { status: 200 }),
    new Response(JSON.stringify({ model: "claude-sonnet-5-5", stop_reason: "end_turn", content: [{ type: "text", text: '{"ok":true}' }], usage: {} }), { status: 200 })];
  const fetch = async (u: string) => { urls.push(u); return answers.shift()!; };
  const out = await askDirector({ env: ENV, fetch: fetch as any, log: () => undefined }, { system: "S", user: "U", schema: {}, max_tokens: 10 }, "anime_test", "u1");
  assert.deepEqual(out, { ok: true });
  assert.deepEqual(urls, [ASTRA_URL, ASTRA_URL, "https://api.anthropic.com/v1/messages"]);
  const only: string[] = [];
  const claude = async (u: string) => { only.push(u); return new Response(JSON.stringify({ model: "m", stop_reason: "end_turn", content: [{ type: "text", text: '{"x":1}' }], usage: {} }), { status: 200 }); };
  await askDirector({ env: { ...ENV, STUDIO_ANIME_DIRECTOR: "claude" }, fetch: claude as any, log: () => undefined }, { system: "S", user: "U", schema: {}, max_tokens: 10 }, "t", null);
  await askDirector({ env: { ...ENV, FAL_KEY: "" }, fetch: claude as any, log: () => undefined }, { system: "S", user: "U", schema: {}, max_tokens: 10 }, "t", null);
  assert.deepEqual(only, ["https://api.anthropic.com/v1/messages", "https://api.anthropic.com/v1/messages"]);
});

test("short: one scene, 9:16 wording, a hook; Japanese lines kept beside the English; the speaker is in the shot; efforts by id", () => {
  const w = EPISODE_WRITER("Shonen action", "acted", 0, { kind: "short", seconds: 15, language: "ja" });
  assert.match(w, /ONE scene/); assert.match(w, /HOOK/); assert.match(w, /9:16/); assert.match(w, /text_ja/); assert.match(w, /SAY-SEE/);
  const sch: any = episodeSchema(true);
  assert.ok(sch.properties.scenes.items.properties.shots.items.required.includes("narration_ja"));
  const o = outlineFrom(SHORT, show, 0, { kind: "short", seconds: 15, language: "ja" });
  assert.equal(o.scenes.length, 1, "a short is one scene");
  assert.equal(o.seconds, 15);
  assert.equal(o.previously, "");
  assert.equal(o.hook, "A chain snaps taut");
  assert.deepEqual(o.props, [{ name: "the red lantern", look: "a red paper lantern with a brass ring on top" }], "props kept with their look; someone else's or nameless dropped");
  assert.match(w, /SPEAKER'S FACE/); assert.match(w, /`props`/);
  const [a, b] = o.scenes[0].shots;
  assert.deepEqual(a.effort, { who: "m1", kind: "cry", text: "[one single battle cry] Haaah!" });
  assert.deepEqual(b.line, { who: "m2", text: "Sora, now!", text_ja: "ソラ、今だ！" });
  assert.ok(b.cast.includes("m2"), "whoever speaks is in the shot, so the mouth moves (say-see rule 6)");
  assert.throws(() => outlineFrom({ ...SHORT, scenes: [{ ...SHORT.scenes[0], shots: [shot(4)] }] }, show, 0, { kind: "short", seconds: 30 }), /add up to 4 s, not 30 s/);
  // English films drop the Japanese
  assert.equal(outlineFrom(SHORT, show, 0, { kind: "short", seconds: 15, language: "en" }).scenes[0].shots[1].line?.text_ja, undefined);
});

// (SEKAI v3: the film is written as a screenplay by the named-character writer, Gemini; priced on the screenplay method)
const SP15 = { title: "Take Back the Light", logline: "A courier rips a lantern back.", plot: { setup: "a", development: "b", turn: "c", payoff: "d" }, premise: "a white-haired courier pulls a lantern back from a thief", world: "a wet ramen street at night",
  cast: [{ id: "m1", label: "the white-haired courier", look: "white hair, one black lock, yellow jacket" }, { id: "m2", label: "the cook in glasses", look: "short dark hair, glasses, apron" }],
  beats: [0, 3, 6, 9, 12].map((f) => ({ from: f, to: f + 3, camera: "orbits", what: "the white-haired courier braces in the rain", sound: "rain", hit: f === 6, line: f === 3 ? { who: "m2", text: "Now!", text_ja: "今だ！", how: "shout" } : null })) };
test("writer: a short is allowed on Starter; an episode is not; nothing is asked without a plan", async () => {
  forgetEpisodes();
  const calls: any[] = [], inserted: any[] = [];
  const fetch = async (_u: string, init: any) => { calls.push(JSON.parse(init.body)); return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(SP15) } }], usage: { cost: 0.07 } }), { status: 200 }); };
  const sb: any = { from: () => { const q: any = { select: () => q, eq: () => q, neq: () => q, order: async () => ({ data: [], error: null }), insert: (v: any) => { inserted.push(v); return { select: () => ({ maybeSingle: async () => ({ data: { id: "e1", ...v }, error: null }) }) }; } }; return q; } };
  const d = { env: ENV, fetch: fetch as any, log: () => undefined };
  await assert.rejects(writeEpisode(sb, d, "u1", show, null, { kind: "short", seconds: 15 }, 0.01609), /needs a plan/);
  await assert.rejects(writeEpisode(sb, d, "u1", show, "starter", { kind: "short", seconds: 5 }, 0.01609), /10 to 60 seconds/);
  await assert.rejects(writeEpisode(sb, d, "u1", show, "starter", { kind: "episode", minutes: 3 }, 0.01609), /Starter makes shorts/);
  assert.equal(calls.length, 0);
  const ep = await writeEpisode(sb, d, "u1", show, "starter", { kind: "short", seconds: 15, mode: "acted", language: "ja" }, 0.01609);
  assert.equal(calls[0].model, "google/gemini-4-hydrogen", "the screenplay writer is the named-character writer (SEKAI v3)");
  assert.match(calls[0].messages[1].content, /Write the 15-second screenplay/);
  assert.deepEqual([inserted[0].kind, inserted[0].seconds, inserted[0].aspect, inserted[0].language, inserted[0].minutes, ep.credits_quoted], ["short", 15, "9:16", "ja", null, 166]);
});

test("storyboard: change a shot's action, narration or line, take shots out; screened; what is said must fit the shot", () => {
  const o = outlineFrom(SHORT, show, 0, { kind: "short", seconds: 15, language: "ja" });
  const [a, b, c] = o.scenes[0].shots; a.holds = ["Sora is inside the circle"]; b.holds = ["the lantern is lit"];
  const e = editOutline(o, { shots: [{ id: a.id, action: "Sora plants his feet and pulls" }, { id: b.id, line: { text: "Pull, Sora!" } }], remove: [c.id] });
  assert.equal(e.scenes[0].shots.length, 2);
  assert.equal(e.scenes[0].shots[0].action, "Sora plants his feet and pulls");
  assert.deepEqual([e.scenes[0].shots[0].holds, e.scenes[0].shots[1].holds], [[], ["the lantern is lit"]], "a shot whose action the person changed loses the director's facts (live re-test 7 follow-up); the others keep theirs");
  assert.deepEqual(e.scenes[0].shots[1].line, { who: "m2", text: "Pull, Sora!" }, "a changed line loses its old Japanese: the worker translates the new one");
  assert.equal(e.seconds, 9);
  assert.throws(() => editOutline(o, { shots: [{ id: a.id, action: "Goku appears" }] }), /belongs to someone else/);
  assert.throws(() => editOutline(o, { shots: [{ id: a.id, narration: "word ".repeat(40) }] }), /too long for a 4 s shot/);
  assert.throws(() => editOutline(o, { shots: [{ id: c.id, line: { text: "Hi" } }] }), /Nobody speaks/);
  assert.throws(() => editOutline(o, { remove: [a.id, b.id, c.id] }), /at least one shot/);
});

const R1 = "11111111-1111-4111-8111-111111111111", R2 = "22222222-2222-4222-8222-222222222222", R3 = "33333333-3333-4333-8333-333333333333", R4 = "44444444-4444-4444-8444-444444444444";
const REFS = [{ id: R1, object_key: "u1/ref-a.jpg", status: "ready", kind: "image" }, { id: R2, object_key: "u1/ref-clip.mp4", status: "ready", kind: "video" },
  { id: R3, object_key: "u1/ref-up.jpg", status: "uploading", kind: "image" }, { id: R4, object_key: "u1/voice.mp3", status: "ready", kind: "audio" }];
/** A database with the show, its film row, cast pictures and jobs. */
function db(o: { episode?: any; jobs?: any[]; customer?: any } = {}) {
  const updates: any[] = [];
  const tables: Record<string, any[]> = { studio_shows: [show], studio_episodes: [o.episode].filter(Boolean), studio_jobs: o.jobs ?? [],
    studio_assets: [{ id: "a1", object_key: "u1/sora.png", status: "ready" }, { id: "a2", object_key: "u1/mika.png", status: "ready" }, ...REFS], studio_customers: [o.customer ?? { plan_id: "creator", status: "active" }] };
  const sb: any = { storage: { from: () => ({ createSignedUrl: async (k: string) => ({ data: { signedUrl: `https://s/${k}` } }) }) },
    from: (t: string) => { let rows = [...(tables[t] ?? [])]; const q: any = {
      select: () => q, eq: (c: string, v: any) => { if (c.includes("->")) { const [, a, b] = c.split(/->>?/); rows = rows.filter((r) => r.options?.[a]?.[b] === v); } else if (!["user_id"].includes(c)) rows = rows.filter((r) => r[c] === undefined || r[c] === v); return q; },
      neq: () => q, in: (c: string, v: any[]) => { rows = rows.filter((r) => r[c] === undefined || v.includes(r[c])); return q; }, order: () => q, limit: () => q,
      maybeSingle: async () => ({ data: rows[0] ?? null, error: null }), then: (res: any) => res({ data: rows, error: null }),
      update: (v: any) => { updates.push({ t, v }); const w: any = { eq: () => w, in: () => w, then: (res: any) => res({ error: null }) }; return w; } }; return q; } };
  return { sb, updates };
}
const row = (extra: any = {}) => ({ id: EP, user_id: "u1", show_id: SHOW, number: 2, title: "Take Back the Light", logline: "l", mode: "acted", minutes: null, tier: "standard", kind: "short", seconds: 15, aspect: "9:16", language: "ja", state: "outline",
  outline: outlineFrom(SHORT, show, 0, { kind: "short", seconds: 15, language: "ja" }), credits_quoted: 203, credits_charged: 0, project_id: null, created_at: "c", updated_at: "u", ...extra });

test("order: the worker gets the contract (sheets, voices per language, places with set or look, the storyboard); tool kage_motion; priced", async () => {
  forgetBibleColumn();
  const { sb } = db({ episode: row(), jobs: [{ id: "j0", status: "done", options: { anime_episode: { show_id: SHOW, episode_id: "older" } }, outputs: [{ kind: "image", look: true, place_id: "p2", key: "looks/p2.jpg" }] }] });
  const q = await quoteAnimeEpisode(sb, "u1", { show_id: SHOW, episode_id: EP }, PLANS as any, { admin: true, env: ENV, plan: "starter" });
  assert.equal(q.tool, "kage_motion");
  assert.ok(q.credits > 0);
  const a = q.options.anime_episode;
  assert.deepEqual([a.kind, a.shape, a.language, a.seconds, a.mode], ["short", "9:16", "ja", 15, "acted"]);
  assert.deepEqual(a.cast.map((c: any) => [c.id, c.sheet_key]), [["m1", "u1/sora.png"], ["m2", "u1/mika.png"]]);
  assert.deepEqual(a.cast[0].voice, { describe: "a bright, determined young hero voice", sample_key: "v/sora.mp3" });
  assert.equal(a.cast[1].voice.ja, "VJA2", "a voice made for an earlier film is reused");
  assert.match(a.cast[1].voice.describe, /quick; warm/, "no voice yet: described from the genre and the part");
  assert.deepEqual(a.places.map((p: any) => p.id), ["p1"], "only the places the film uses");
  assert.ok(a.places[0].set, "a built set goes to the worker");
  assert.equal(a.scenes[0].shots.length, 3);
  assert.equal(a.narrator, null, "acted: no narrator");
  assert.deepEqual(a.props, [{ name: "the red lantern", look: "a red paper lantern with a brass ring on top" }], "the worker gets the props");
  assert.match(q.summary, /Japanese, English subtitles/);
});

test("order: a place's kept look says whether it was painted from the place's set", async () => {
  forgetBibleColumn();
  const film = (outputs: any[]) => ({ id: "j0", status: "done", options: { anime_episode: { show_id: SHOW, episode_id: "older" } }, outputs });
  // a look an earlier film painted from words (live re-test 10: a cut-away): the worker gets it without the mark
  let q = await quoteAnimeEpisode(db({ episode: row(), jobs: [film([{ kind: "image", look: true, place_id: "p1", key: "looks/p1.jpg" }])] }).sb, "u1", { show_id: SHOW, episode_id: EP }, PLANS as any, { admin: true, env: ENV, plan: "starter" });
  assert.deepEqual([q.options.anime_episode.places[0].look_key, q.options.anime_episode.places[0].look_set], ["looks/p1.jpg", undefined]);
  // a look a film painted from the set's own view
  q = await quoteAnimeEpisode(db({ episode: row(), jobs: [film([{ kind: "image", look: true, set: true, place_id: "p1", key: "looks/p1-set.jpg" }])] }).sb, "u1", { show_id: SHOW, episode_id: EP }, PLANS as any, { admin: true, env: ENV, plan: "starter" });
  assert.deepEqual([q.options.anime_episode.places[0].look_key, q.options.anime_episode.places[0].look_set], ["looks/p1-set.jpg", true]);
  // no look at all
  q = await quoteAnimeEpisode(db({ episode: row() }).sb, "u1", { show_id: SHOW, episode_id: EP }, PLANS as any, { admin: true, env: ENV, plan: "starter" });
  assert.equal(q.options.anime_episode.places[0].look_key, undefined);
});

test("order: refused while it is being made, once it is made, and for an episode on Starter", async () => {
  const making = db({ episode: row(), jobs: [{ id: "j1", status: "running", options: { anime_episode: { show_id: SHOW, episode_id: EP } } }] });
  await assert.rejects(quoteAnimeEpisode(making.sb, "u1", { show_id: SHOW, episode_id: EP }, [], { admin: true, env: ENV }), /being made already/);
  const made = db({ episode: row({ state: "ready" }) });
  await assert.rejects(quoteAnimeEpisode(made.sb, "u1", { show_id: SHOW, episode_id: EP }, [], { admin: true, env: ENV }), /already made/);
  const ep = db({ episode: row({ kind: "episode", minutes: 3, seconds: 180, aspect: "16:9" }) });
  await assert.rejects(quoteAnimeEpisode(ep.sb, "u1", { show_id: SHOW, episode_id: EP }, [], { admin: true, env: ENV, plan: "starter" }), /Starter makes shorts/);
  await assert.rejects(quoteAnimeEpisode(ep.sb, "u1", { show_id: SHOW, episode_id: EP }, [], { admin: false, env: ENV }), /not open yet/, "admins only until STUDIO_ANIME_OPEN");
});

test("narrated: the hero narrates", async () => {
  const { sb } = db({ episode: row({ mode: "narrated" }) });
  const a = await filmInput(sb, "u1", show, row({ mode: "narrated" }) as any);
  assert.equal(a.narrator, "m1");
});

test("films: state read from the job; the film's address when made; a failed film says nothing was charged", async () => {
  const jobs = [{ id: "j2", status: "done", progress: {}, credits_charged: 203, options: { anime_episode: { show_id: SHOW, episode_id: EP } }, outputs: [{ index: 1, kind: "video", key: "f/ep.mp4", poster_key: "f/ep.jpg", duration: 15, width: 1080, height: 1920 }, { index: 2, kind: "file", key: "f/ep.srt" }] }];
  const ok = db({ episode: row({ state: "making" }), jobs });
  const [f] = await filmsOf(ok.sb, "u1", show);
  assert.equal(f.state, "ready");
  assert.deepEqual(f.film, { url: "https://s/f/ep.mp4", poster: "https://s/f/ep.jpg", seconds: 15, width: 1080, height: 1920, changed: [], left_out: [] });
  // what a film was made without is said on its page (owner, Dec 21 2026: "never silently done")
  const lessJobs = [{ ...jobs[0], outputs: [{ ...jobs[0].outputs[0], left_out: ["its music track", "burned-in subtitles"] }, ...jobs[0].outputs.slice(1)] }];
  const [lf] = await filmsOf(db({ episode: row({ state: "making" }), jobs: lessJobs }).sb, "u1", show);
  assert.deepEqual(lf.film?.left_out, ["its music track", "burned-in subtitles"]);
  assert.equal(f.subtitles, "https://s/f/ep.srt");
  assert.ok(ok.updates.some((x) => x.t === "studio_episodes" && x.v.state === "ready" && x.v.credits_charged === 203), "the row is brought up to date");
  const running = db({ episode: row(), jobs: [{ ...jobs[0], status: "running", progress: { note: "Filming 3 of 5" }, outputs: [] }] });
  const [g] = await filmsOf(running.sb, "u1", show);
  assert.deepEqual([g.state, g.job?.note, g.film], ["making", "Filming 3 of 5", null]);
  const failed = db({ episode: row({ state: "making" }), jobs: [{ ...jobs[0], status: "failed", outputs: [] }] });
  const [h] = await filmsOf(failed.sb, "u1", show);
  assert.deepEqual([h.state, h.job?.error], ["failed", "It could not be made. Nothing was charged."]);
  // it waits for its person (Dec 24 2026): the question, the prices and until when; then what a stop left them with
  const hold = { n: 2, made_s: 39, total_s: 90, offer: true, more: true, stop_credits: 311, own_credits: 311, asked_at: "2026-12-24T00:00:00Z", who: [{ id: "m1", name: "Sora Ito", look: "ours", pic: "u1/j2/ask/own-2-1.jpg" }] };
  const [w] = await filmsOf(db({ episode: row({ state: "making" }), jobs: [{ ...jobs[0], user_id: "u1", status: "queued", credits_reserved: 717, progress: { parked: true, note: "Waiting for your choice", hold }, outputs: [] }] }).sb, "u1", show);
  assert.equal(w.state, "making"); assert.deepEqual([w.job?.hold?.n, w.job?.hold?.stop_credits, w.job?.hold?.reserved, w.job?.hold?.until, w.job?.hold?.who[0].url], [2, 311, 717, "2026-12-25T00:00:00.000Z", "https://s/u1/j2/ask/own-2-1.jpg"]);
  const [st] = await filmsOf(db({ episode: row({ state: "making" }), jobs: [{ ...jobs[0], credits_reserved: 717, credits_charged: 311, outputs: [{ ...jobs[0].outputs[0], anime: { stopped: { made_s: 39, of_s: 90 } } }] }] }).sb, "u1", show);
  assert.deepEqual((st.film as any)?.stopped, { made_seconds: 39, seconds: 90, credits: 311, back: 406 });
  const [no] = await filmsOf(db({ episode: row({ state: "making" }), jobs: [{ ...jobs[0], status: "canceled", progress: { hold_answer: { n: 1, choice: "stop" } }, outputs: [] }] }).sb, "u1", show);
  assert.deepEqual([no.state, (no.job as any)?.why?.title], ["failed", "You stopped this film"]);
});

test("a voice is designed as a woman's or a man's, from how the character is written (live test Dec 16 2026)", () => {
  assert.equal(voiceSex(["Tall and long-limbed, with silver-gray hair in a high knot and narrow green eyes. Her fitted dark teal raincoat falls to her knees."]), "female");
  assert.equal(voiceSex(["Lean and springy, with uneven black hair. He wears a sunflower-yellow rain cape; his boots are brown."]), "male");
  assert.equal(voiceSex(["A tall figure in a grey cloak, a lantern in hand."]), null, "nothing to tell from: left to the voice writer");
  assert.equal(SEX_VOICE.female, "A woman's voice");
});

test("order: the person's own style reference (pictures or a clip) goes to the worker, checked, only where it is offered", async () => {
  forgetBibleColumn();
  const ON = { ...ENV, STUDIO_ANIME_STYLE_REFS: "on" };
  const q = await quoteAnimeEpisode(db({ episode: row() }).sb, "u1", { show_id: SHOW, episode_id: EP, style_refs: [R2, R1, R1] }, PLANS as any, { admin: true, env: ON, plan: "starter" });
  assert.deepEqual(q.options.anime_episode.style_ref_keys, ["u1/ref-clip.mp4", "u1/ref-a.jpg"], "in order, each once");
  assert.deepEqual(q.options.anime_episode.style_ref_ids, [R2, R1]);
  assert.match(q.summary, /in the look of your 2 references/);
  const plain = await quoteAnimeEpisode(db({ episode: row() }).sb, "u1", { show_id: SHOW, episode_id: EP }, PLANS as any, { admin: true, env: ON, plan: "starter" });
  assert.equal(plain.options.anime_episode.style_ref_keys, undefined); assert.equal(plain.credits, q.credits, "the same price");
  await assert.rejects(quoteAnimeEpisode(db({ episode: row() }).sb, "u1", { show_id: SHOW, episode_id: EP, style_refs: [R1] }, PLANS as any, { admin: true, env: ENV, plan: "starter" }), /not open yet/);
  const { sb } = db();
  await assert.rejects(styleRefs(sb, "u1", [R3]), /still uploading/);
  await assert.rejects(styleRefs(sb, "u1", [R4]), /missing or still uploading/, "a sound file is not a look");
  await assert.rejects(styleRefs(sb, "u1", ["not-an-id"]), /missing/);
  await assert.rejects(styleRefs(sb, "u1", ["55555555-5555-4555-8555-555555555555"]), /missing/, "not the person's");
  await assert.rejects(styleRefs(sb, "u1", [R1, R2, R3, R4, "66666666-6666-4666-8666-666666666666"]), /At most 4/);
  assert.deepEqual(await styleRefs(sb, "u1", undefined), { ids: [], keys: [] });
});

test("order: a show's look goes to the worker with every film (its description; the person's own files when it is theirs)", async () => {
  forgetBibleColumn();
  const before = show.bible.anime.style;
  try {
    show.bible.anime.style = { id: "ronin", jp: "浪人シネマ", name: "Ronin Cinema", bible: "STYLE: a cinematic film. never 3D", sheet: "s", frame: "f" };
    let q = await quoteAnimeEpisode(db({ episode: row() }).sb, "u1", { show_id: SHOW, episode_id: EP }, PLANS as any, { admin: true, env: ENV, plan: "starter" });
    assert.deepEqual([q.options.anime_episode.style_id, q.options.anime_episode.style_name, q.options.anime_episode.style_bible, q.options.anime_episode.style_ref_keys], ["ronin", "Ronin Cinema", "STYLE: a cinematic film. never 3D", undefined]);
    show.bible.anime.style = { id: "own", jp: "自分のスタイル", name: "Your own look", bible: "STYLE (the person's own reference): thin lines", sheet: "s", frame: "f", refs: [{ id: R1, key: "u1/ref-a.jpg", kind: "image" }, { id: R2, key: "u1/ref-clip.mp4", kind: "video" }] };
    q = await quoteAnimeEpisode(db({ episode: row() }).sb, "u1", { show_id: SHOW, episode_id: EP }, PLANS as any, { admin: true, env: ENV, plan: "starter" });
    assert.deepEqual(q.options.anime_episode.style_ref_keys, ["u1/ref-a.jpg", "u1/ref-clip.mp4"]); assert.equal(q.options.anime_episode.style_id, "own");
  } finally { show.bible.anime.style = before; }
});

test("order: a film with someone else's character gets the heads-up first; a refusal by the film engine says so and names them", async () => {
  forgetBibleColumn();
  const before = show.cast[0].fan;
  try {
    show.cast[0].fan = "Naruto";
    await assert.rejects(quoteAnimeEpisode(db({ episode: row() }).sb, "u1", { show_id: SHOW, episode_id: EP }, PLANS as any, { admin: true, env: ENV, plan: "starter" }), (e: any) => e.code === "fan_notice" && e.message === "Naruto");
    const q = await quoteAnimeEpisode(db({ episode: row() }).sb, "u1", { show_id: SHOW, episode_id: EP, fan_ok: true }, PLANS as any, { admin: true, env: ENV, plan: "starter" });
    assert.equal(q.tool, "kage_motion");
    // who it is and its own moves go to the worker; the film is priced on the named-character engines
    const c0 = (q.options.anime_episode as any).cast.find((c: any) => c.id === "m1");
    assert.equal(c0.fan, "Naruto"); assert.match(c0.canon, /never invent/);
    (show.cast[0] as any).canon = { source: "Naruto Uzumaki", moves: [{ name: "Rasengan", looks: "a blue sphere" }], forms: [], style: "", personality: "", catchphrases: [] };
    const q2 = await quoteAnimeEpisode(db({ episode: row() }).sb, "u1", { show_id: SHOW, episode_id: EP, fan_ok: true }, PLANS as any, { admin: true, env: ENV, plan: "starter" });
    assert.match((q2.options.anime_episode as any).cast.find((c: any) => c.id === "m1").canon, /Rasengan: a blue sphere/);
    delete (show.cast[0] as any).canon; show.cast[0].fan = before;
    const normal = await quoteAnimeEpisode(db({ episode: row() }).sb, "u1", { show_id: SHOW, episode_id: EP }, PLANS as any, { admin: true, env: ENV, plan: "starter" });
    assert.equal(q.credits, normal.credits, "every film's pictures are on Nano Banana Pro now: a named character costs no more to film"); show.cast[0].fan = "Naruto";
    const films = await filmsOf(db({ episode: row(), jobs: [{ id: "j1", status: "failed", error_code: "anime_engine_refused", options: { anime_episode: { show_id: SHOW, episode_id: EP } }, outputs: [] }] }).sb, "u1", show);
    assert.match(films[0].job.error, /refused a character that belongs to someone else/); assert.deepEqual(films[0].job.refused, [{ id: "m1", name: "Sora Ito", fan: "Naruto" }]);
  } finally { show.cast[0].fan = before; }
});

test("films: a film's link stays the same between reads for an hour (owner, Dec 21 2026: the player restarted every few seconds)", async () => {
  const { signedOnce } = await import("../src/studio-anime-order.js");
  let n = 0; const sb: any = { storage: { from: () => ({ createSignedUrl: async (k: string) => ({ data: { signedUrl: `https://s/${k}?token=${++n}` } }) }) } };
  const t0 = 1_000_000_000;
  const a = await signedOnce(sb, "u/f/once.mp4", t0), b = await signedOnce(sb, "u/f/once.mp4", t0 + 50 * 60_000);
  assert.equal(a, b, "the same link while it has over an hour left");
  const c = await signedOnce(sb, "u/f/once.mp4", t0 + 61 * 60_000);
  assert.notEqual(c, a, "a fresh one before it runs short"); assert.equal(await signedOnce(sb, null), null);
});

test("a film being made: what is finished reaches its page, with links to the person's own files only", async () => {
  const signed: string[] = [], sign = async (k?: string | null) => { signed.push(String(k)); return `https://x/${k}`; };
  const shown = { plan: [[0, 10], [10, 20]], parts: [{ n: 1, from: 0, to: 10, seconds: 10.04, clip: "u1/j/p1-show.mp4", strip: "u1/j/p1-show.jpg", shots: [{ at: 0, t: 0 }, { at: 4.5, t: 4.52 }] }, { n: 2, from: 10, to: 20, seconds: 10, clip: "u2/j/p2.mp4", strip: "u1/j/../../u2/p2.jpg", shots: [{ at: 10, t: 0 }] }], cast: [{ id: "a", pic: "u1/j/who-1.jpg", how: "filmed" }, { id: "b", pic: "u2/secret.jpg", how: "drawn" }] };
  const v: any = await shownView({ progress: { again: 2, shown } }, "u1", sign);
  assert.deepEqual(v, { again: 2, shown: { plan: [[0, 10], [10, 20]], parts: [{ n: 1, from: 0, to: 10, seconds: 10.04, clip: "https://x/u1/j/p1-show.mp4", strip: "https://x/u1/j/p1-show.jpg", shots: [{ at: 0, t: 0 }, { at: 4.5, t: 4.52 }] }], cast: [{ id: "a", how: "filmed", url: "https://x/u1/j/who-1.jpg" }] } });
  assert.ok(signed.every((k) => k.startsWith("u1/") && !k.includes("..")), "someone else's file is never even asked for");
  assert.deepEqual(await shownView({ progress: { step: 2 } }, "u1", sign), {}, "an older worker"); assert.deepEqual(await shownView({}, "u1", sign), {});
  const broken: any = await shownView({ progress: { shown: { parts: "x", cast: [null] } } }, "u1", sign); assert.deepEqual(broken.shown, { plan: [], parts: [], cast: [] });
  const down: any = await shownView({ progress: { shown } }, "u1", async () => { throw new Error("storage away"); }); assert.deepEqual(down.shown.parts, [], "storage away: the page still opens");
});
