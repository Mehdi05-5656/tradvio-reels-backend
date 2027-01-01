// SEKAI v3 (docs/anime/SEKAI_V3_PLAN.md, Dec 20 2026): lengths by shape, the action mode, the screenplay writer, the
// person's own script, beat edits, screenplay prices, one-off films and what the worker gets.
import test from "node:test";
import assert from "node:assert/strict";
import { ANIME_FORMATS, ANIME_LANGUAGES, animeLanguage, screenplayCredits, screenplayUsd } from "../src/studio-anime.js";
import { animeConfig, animePrices, registerAnime } from "../src/studio-anime-show.js";
import { editOutline, forgetEpisodes, keepEpisode, outlineFrom, writeEpisode } from "../src/studio-anime-episode.js";
import { beatTimingFaults, editScreenplay, retime, screenplayFrom, screenplayNameFaults, screenplayNames, SCREENPLAY_CRAFT, LOOK_CRAFT, LOOK_DRAMA_CRAFT, DRAMA_CRAFT, REFERENCE_CRAFT, screenplayArt, screenplayAsk, type Screenplay } from "../src/studio-anime-screenplay.js";
import { filmInput, quoteAnimeEpisode } from "../src/studio-anime-order.js";
import { copyIntoOneoff, ensureOneoff, isOneoff } from "../src/studio-anime-oneoff.js";
import { forgetBibleColumn } from "../src/studio-cartoon.js";
import { PLANS } from "../src/studio.js";
import { creditValueFloor } from "../src/studio-pricing.js";

const FLOOR = 0.01609;
const SHOW = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", EP = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", ONE = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const R1 = "11111111-1111-4111-8111-111111111111", R2 = "22222222-2222-4222-8222-222222222222";
const ENV = { STUDIO_ANIME_ENABLED: "true", STUDIO_ANIME_STORY_CHECK: "off", STUDIO_ANIME_OPEN: "true", HIGGSFIELD_API_KEY: "h", ANTHROPIC_API_KEY: "a", FAL_KEY: "f" };
const NARUTO_CANON = { source: "Naruto Uzumaki + Naruto Uzumaki + List of techniques (naruto.fandom.com)", moves: [{ name: "Rasengan", looks: "a spinning blue sphere in his palm" }], forms: [{ name: "Sage Mode", looks: "orange eye shadow, toad eyes" }], style: "", personality: "", catchphrases: [] };
const mkShow = (): any => ({ id: SHOW, user_id: "u1", name: "Lantern Courier", look: "anime", studio: "anime", state: "live", created_at: "2026-12-01", updated_at: "2026-12-02",
  cast: [{ id: "m1", name: "Sora Ito", describe: "lean, white hair with one black lock, yellow rain jacket, courier bag", asset_id: "a1", drawn: true, personality: "never stops running", voice: { key: "v/sora.mp3", ref_key: "v/s6.mp3", seconds: 9, describe: "a bright hero voice", made_at: "x" } },
    { id: "m2", name: "Naruto", describe: "spiky blond hair, orange tracksuit, whisker marks", asset_id: "a2", drawn: true, fan: "Naruto", canon: NARUTO_CANON },
    { id: "m3", name: "Mika Tan", describe: "short dark hair, glasses, white apron", asset_id: "a3", drawn: true }],
  bible: { logline: "A courier fights lantern spirits.", world: "A harbour city.", rules: ["Spirits fear running water"], tone: "", relationships: "", places: [], running_gags: [], banned: [], characters: [{ id: "m3", want: "w", flaw: "f", fear: "x", filter: "y", voice: ["quick"], samples: [], poses: [], never: [] }],
    anime: { genre: "shonen_action", idea: "i", arc: ["a"], places: [{ id: "p1", name: "The harbour gate", describe: "stone arch", layout: "x" }], proposed: [],
      style: { id: "sakuga", jp: "作画バトル", name: "Sakuga Battle", bible: "STYLE: hand-drawn shonen sakuga.", sheet: "s", frame: "f" } } } });
const reply = (body: any) => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(body) } }], usage: { cost: 0.05 } }), { status: 200 });
const beatsOf = (total: number, len: number, extra: (i: number) => any = () => ({})) => Array.from({ length: Math.round(total / len) }, (_v, i) => ({ from: i * len, to: (i + 1) * len, camera: "races alongside", what: "the white-haired courier dashes across the rooftops", sound: "wind", hit: false, line: null, ...extra(i) }));
const SP = (total: number, o: { len?: number; extra?: (i: number) => any; cast?: any[]; premise?: string } = {}) => ({ title: "Rooftop Run", logline: "A courier outruns a blond brawler.", plot: { setup: "a", development: "b", turn: "c", payoff: "d" },
  premise: o.premise ?? "a white-haired courier races a spiky-haired brawler across the rooftops", world: "harbour rooftops at dusk, orange light",
  cast: o.cast ?? [{ id: "m1", label: "the white-haired courier", look: "Lean build. White hair with one black lock. Yellow rain jacket. Keep on model in extreme foreshortening." }, { id: "m2", label: "the spiky-haired brawler", look: "Spiky blond hair, orange tracksuit.\nMore lines that must go." }],
  beats: beatsOf(total, o.len ?? 3, o.extra) });
/** A database the episode writer reads (no earlier films) and writes to. */
function writerDb(assets: any[] = []) {
  const inserted: any[] = [];
  const sb: any = { from: (t: string) => { let rows = t === "studio_assets" ? [...assets] : []; const q: any = { select: () => q, eq: () => q, neq: () => q, in: (_c: string, v: any[]) => { rows = rows.filter((r) => v.includes(r.id)); return q; },
    order: async () => ({ data: [], error: null }), then: (res: any) => res({ data: rows, error: null }),
    insert: (v: any) => { inserted.push(v); return { select: () => ({ maybeSingle: async () => ({ data: { id: EP, ...v }, error: null }) }) }; } }; return q; } };
  return { sb, inserted };
}
// (a kept script is read once more for shots nobody could stage: studio-anime-staging.ts, its own test)
const isStaging = (b: any) => typeof b.system === "string" && /continuity supervisor of an animated film/.test(b.system);
const noFixes = () => new Response(JSON.stringify({ model: "m", usage: {}, stop_reason: "end_turn", content: [{ type: "text", text: '{"fixes":[]}' }] }), { status: 200 });
const writer = (answers: any[]) => { const calls: any[] = []; const fetch = async (_u: string, init: any) => { const b = JSON.parse(init.body); if (isStaging(b)) return noFixes(); calls.push(b); return reply(answers.length > 1 ? answers.shift() : answers[0]); }; return { calls, d: { env: ENV, fetch: fetch as any, log: () => undefined } }; };

test("lengths by shape: tall 15/30/60 s, wide 30/60/90 s and 3/5 min; English first and by default, named in English", () => {
  assert.deepEqual(ANIME_FORMATS, { wide: { seconds: [30, 60, 90], minutes: [3, 5] }, tall: { seconds: [15, 30, 60] } });
  assert.deepEqual(ANIME_LANGUAGES.map((l) => [l.id, l.name]), [["en", "English"], ["ja", "Japanese"]]);
  assert.equal(animeLanguage(undefined), "en"); assert.equal(animeLanguage("ja"), "ja"); assert.equal(animeLanguage("fr"), "en");
  const c: any = animeConfig("starter", FLOOR);
  assert.deepEqual(c.formats, { wide: { seconds: [30, 60, 90], minutes: [3, 5] }, tall: { seconds: [15, 30, 60] } });
  assert.equal(c.default_language, "en");
  assert.deepEqual(c.modes, ["acted", "narrated", "action"]);
  assert.deepEqual(c.episode_minutes, [3, 5], "10 minutes is no longer offered");
  assert.equal(c.limits.script_max, 12000);
});

test("screenplay prices: seconds x (draft + upscale or finalize) + $0.45, credits at the 50 % floor; every shape, length, mode and tier", () => {
  assert.equal(Number(screenplayUsd("standard", 60).toFixed(4)), 3.99);
  assert.equal(Number(screenplayUsd("best", 60).toFixed(4)), 15.21);
  assert.deepEqual([15, 30, 60].map((s) => screenplayCredits("standard", s, FLOOR)), [166, 276, 496]);
  assert.deepEqual([15, 30, 60].map((s) => screenplayCredits("best", s, FLOOR)), [515, 974, 1891]);
  assert.deepEqual([90, 180, 300].map((s) => screenplayCredits("standard", s, FLOOR)), [716, 1377, 2257]);
  assert.deepEqual([90, 180, 300].map((s) => screenplayCredits("best", s, FLOOR)), [2808, 5560, 9230]);
  for (const s of [15, 60, 300]) for (const t of ["standard", "best"] as const) assert.ok(screenplayCredits(t, s, FLOOR) * FLOOR >= screenplayUsd(t, s) * 2 - 0.02, "covers twice our cost at the floor");
  const p = animePrices("starter", FLOOR);
  assert.equal(p.length, (3 + 3 + 2) * 3 * 2);
  const w90 = p.find((x) => x.shape === "wide" && x.seconds === 90 && x.mode === "action" && x.tier === "standard")!;
  assert.deepEqual([w90.kind, w90.aspect, w90.minutes, w90.credits, w90.ok], ["short", "16:9", null, 716, true]);
  const e5 = p.find((x) => x.kind === "episode" && x.minutes === 5 && x.tier === "best" && x.mode === "acted")!;
  assert.deepEqual([e5.seconds, e5.credits, e5.ok, e5.needs], [300, 9230, false, "creator"], "Starter sees the episode with the plan it needs");
  assert.ok(animePrices("studio", FLOOR).every((x) => x.ok));
  assert.ok(animePrices(null, FLOOR).every((x) => !x.ok), "no plan: every option shows what it needs");
  assert.equal(new Set(p.filter((x) => x.seconds === 60 && x.tier === "standard").map((x) => x.credits)).size, 1, "the same length costs the same in either shape and mode");
});

test("writer: a wide 90 s short in the action mode; the screenplay is kept with an empty scene list; no words; the show's look in its art", async () => {
  forgetEpisodes();
  const { sb, inserted } = writerDb();
  const { calls, d } = writer([SP(90, { extra: (i) => (i === 3 ? { line: { who: "m1", text: "Catch me!", how: "laugh" } } : {}) })]);
  // (a length of one's own, Dec 21 2026: tall 10-60 s, wide 10-300 s; past 90 s it needs Creator or Studio)
  await assert.rejects(writeEpisode(sb, d, "u1", mkShow(), "starter", { kind: "short", aspect: "9:16", seconds: 90 }, FLOOR), /A tall film is 10 to 60 seconds/);
  await assert.rejects(writeEpisode(sb, d, "u1", mkShow(), "starter", { kind: "short", aspect: "16:9", seconds: 5 }, FLOOR), /A wide film is 10 to 300 seconds/);
  await assert.rejects(writeEpisode(sb, d, "u1", mkShow(), "starter", { kind: "short", aspect: "16:9", seconds: 45.5 }, FLOOR), /A wide film is 10 to 300 seconds/, "whole seconds only");
  await assert.rejects(writeEpisode(sb, d, "u1", mkShow(), "starter", { kind: "short", aspect: "16:9", seconds: 120 }, FLOOR), /Creator or Studio\. Starter makes films up to 90 seconds/);
  assert.equal(calls.length, 0);
  const ep = await writeEpisode(sb, d, "u1", mkShow(), "starter", { kind: "short", aspect: "16:9", seconds: 90, mode: "action" }, FLOOR);
  assert.equal(calls[0].model, "google/gemini-4-hydrogen");
  assert.match(calls[0].messages[0].content, /EXACTLY 90 seconds, widescreen 16:9/);
  assert.match(calls[0].messages[0].content, /WORDS: NONE/);
  assert.match(calls[0].messages[0].content, /NEVER write the NAME of any character/); assert.match(calls[0].messages[0].content, /INTENSITY: as hard as a top studio's action anime/); assert.match(calls[0].messages[0].content, /CONSEQUENCES STAY/);
  assert.match(calls[0].messages[0].content, /HOOK in the first 2 seconds/); assert.match(calls[0].messages[0].content, /TURN every 10 to 15 seconds/); assert.match(calls[0].messages[0].content, /ONE HUSHED BEAT.*never total silence/); assert.match(calls[0].messages[0].content, /What a line asks for, boasts of or sums up is SEEN/); assert.match(calls[0].messages[0].content, /PAYOFF at the end/);
  assert.match(calls[0].messages[0].content, /FAMOUS character: ONE short line of plain look only/);
  const row = inserted[0], sp: Screenplay = row.outline.screenplay;
  assert.deepEqual([row.kind, row.aspect, row.seconds, row.minutes, row.mode, row.language, row.outline.scenes.length, row.outline.seconds, ep.credits_quoted], ["short", "16:9", 90, null, "action", "en", 0, 90, screenplayCredits("standard", 90, FLOOR, true)], "the show has a look: its first frame is priced in");
  assert.equal(sp.v, 1); assert.equal(sp.beats.length, 30); assert.equal(sp.beats[0].from, 0); assert.equal(sp.beats.at(-1)!.to, 90);
  assert.ok(sp.beats.every((b) => !b.line), "an action film has no words");
  assert.match(sp.sound, /Sound design only/); assert.match(sp.art, /^STYLE: hand-drawn shonen sakuga\. /); assert.ok(sp.art.endsWith(LOOK_CRAFT), "a show's look leads: the look-led craft, never the house line and shading after it"); assert.ok(!sp.art.includes(SCREENPLAY_CRAFT));
  assert.equal(sp.cast.find((c) => c.id === "m2")!.look, "Spiky blond hair, orange tracksuit.", "a famous character's note is one line");
  assert.match(sp.cast.find((c) => c.id === "m1")!.look, /Keep on model/, "an original keeps its full notes");
});

test("writer: names are never sent to the engine; a screenplay that names someone, or whose beats leave a gap, is written once more; twice is a failure", async () => {
  forgetEpisodes();
  const named = SP(30, { extra: (i) => (i === 2 ? { what: "Naruto forms a Rasengan" } : {}) });
  const { sb, inserted } = writerDb();
  const { calls, d } = writer([named, SP(30)]);
  await writeEpisode(sb, d, "u1", mkShow(), "creator", { kind: "short", seconds: 30, mode: "acted", language: "ja" }, FLOOR);
  assert.equal(calls.length, 2);
  assert.match(calls[1].messages[1].content, /not usable: beat 3 names "Naruto", "Rasengan"/);
  assert.match(calls[0].messages[1].content, /FAMOUS character \(for you only, never written anywhere: Naruto\)/);
  assert.match(calls[0].messages[1].content, /ORIGINAL character \(their name, for you only, never written: Sora Ito\)/);
  assert.doesNotMatch(calls[0].messages[1].content, /ONLY characters/, "nobody tagged: the writer picks from the whole cast");
  assert.equal(calls[0].response_format.json_schema.schema.properties.beats.items.properties.line.anyOf[1].required.includes("text_ja"), true, "Japanese films carry the Japanese line");
  assert.match(calls[0].messages[0].content, /JAPANESE: write every line's `text` in English/);
  assert.equal(inserted.length, 1);
  // twice wrong: nothing is kept
  forgetEpisodes();
  const gap = SP(30); gap.beats[4] = { ...gap.beats[4], from: 13 };
  const w2 = writer([gap, named]), db2 = writerDb();
  await assert.rejects(writeEpisode(db2.sb, w2.d, "u1", mkShow(), "creator", { kind: "short", seconds: 30 }, FLOOR), /did not come out right/);
  assert.match(w2.calls[1].messages[1].content, /beat 5 starts at 13 s but beat 4 ends at 12 s/);
  assert.equal(db2.inserted.length, 0);
});

test("names: whole names, given names, a famous character's work and moves; originals may be called by name in a line, famous ones never", () => {
  const show = mkShow(), names = screenplayNames(show.cast);
  assert.ok(names.written.includes("Sora Ito") && names.written.includes("Sora") && !names.written.includes("Ito"), "a short surname alone is not looked for");
  assert.ok(names.spoken.includes("Naruto") && names.spoken.includes("Rasengan") && names.spoken.includes("Sage Mode") && !names.spoken.includes("Sora"));
  const sp: any = { premise: "a courier on a roof", world: "dusk", cast: [{ id: "m1", label: "the white-haired courier", look: "white hair" }], beats: [{ from: 0, to: 3, camera: "orbit", what: "the courier leaps", sound: "wind", hit: false, line: { who: "m1", text: "Mika, now!" } }] };
  assert.deepEqual(screenplayNameFaults(sp, names), [], "an original's name in a line is fine (the engine does not know them)");
  assert.match(screenplayNameFaults({ ...sp, beats: [{ ...sp.beats[0], line: { who: "m1", text: "Believe it, Naruto!" } }] }, names)[0], /line names "Naruto"/);
  assert.match(screenplayNameFaults({ ...sp, premise: "a fight from One Piece" }, names)[0], /premise names "One Piece"/i, "a famous work from our list is caught even when no cast member is from it");
  assert.match(screenplayNameFaults({ ...sp, cast: [{ id: "m1", label: "Sora the courier", look: "x" }] }, names)[0], /cast label "Sora the courier" names "Sora"/);
  assert.deepEqual(screenplayNameFaults({ ...sp, beats: [{ ...sp.beats[0], sound: "a wolf's howl" }] }, names), [], "ordinary words in the known list are not names");
});

test("beats: contiguous from 0 to the length; small slips closed; each 0.5 to 6 s", () => {
  const b: any[] = [{ from: 0.2, to: 3 }, { from: 3.1, to: 6 }, { from: 6, to: 9.8 }];
  assert.deepEqual(beatTimingFaults(b, 10), []);
  assert.deepEqual(b.map((x) => [x.from, x.to]), [[0, 3], [3, 6], [6, 10]]);
  assert.match(beatTimingFaults([{ from: 0, to: 8 } as any], 8)[0], /lasts 8 s/);
  assert.match(beatTimingFaults([{ from: 0, to: 3 } as any, { from: 3, to: 6 } as any], 15)[0], /end at 6 s, not 15 s/);
  const r = retime([{ from: 0, to: 2 }, { from: 4, to: 6 }, { from: 6, to: 10 }] as any, 10);
  assert.deepEqual(r.map((x) => [x.from, x.to]), [[0, 2.5], [2.5, 5], [5, 10]], "stretched in proportion, the total kept");
});

test("the person's own script: kept as written and filled to the length; too long is refused before any model call; cast_ids pick who is in it", async () => {
  forgetEpisodes();
  const script = "The courier steals the cook's last lantern.\nThe cook chases him over the rooftops.\nCOOK: Give it back!\nHe trips; she catches the lantern.";
  const { sb, inserted } = writerDb();
  const { calls, d } = writer([SP(60, { cast: [{ id: "m1", label: "the white-haired courier", look: "white hair" }, { id: "m3", label: "the cook in glasses", look: "glasses, apron" }] })]);
  await assert.rejects(writeEpisode(sb, d, "u1", mkShow(), "creator", { kind: "short", seconds: 60, script: "x".repeat(12_001) }, FLOOR), /up to 12,000 characters/);
  await assert.rejects(writeEpisode(sb, d, "u1", mkShow(), "creator", { kind: "short", seconds: 60, cast_ids: ["nobody"] }, FLOOR), /not in this show/);
  assert.equal(calls.length, 0);
  await writeEpisode(sb, d, "u1", mkShow(), "creator", { kind: "short", seconds: 60, mode: "acted", script, cast_ids: ["m1", "m3"] }, FLOOR);
  assert.match(calls[0].messages[0].content, /THE PERSON'S OWN SCRIPT[\s\S]*keep EVERY event it has, in its order, and every line it gives, word for word[\s\S]*Never add an event[\s\S]*fill exactly 60 seconds by adding DETAIL only/);
  assert.ok(calls[0].messages[1].content.includes(script), "the script reaches the writer as given");
  assert.match(calls[0].messages[1].content, /id m1:[\s\S]*id m3:/); assert.doesNotMatch(calls[0].messages[1].content, /id m2:/, "only the characters picked");
  assert.match(calls[0].messages[1].content, /The person chose these 2 characters for the film: they are its ONLY characters, and every one of them appears\. Add no other character/, "picked: only them");
  assert.equal(inserted[0].outline.script, script);
});

test("storyboard edits: a beat's words or line changed, beats taken out and the rest retimed to the same total; screened; a film without words takes none", () => {
  const show = mkShow();
  const sp: Screenplay = { v: 1, premise: "p", world: "w", art: "a", sound: "s", cast: [{ id: "m1", label: "the white-haired courier", look: "x" }, { id: "m3", label: "the cook in glasses", look: "y" }],
    beats: [0, 3, 6, 9].map((f, i) => ({ from: f, to: f + 3, camera: "c", what: `beat ${i}`, sound: "wind", hit: false, ...(i === 1 ? { line: { who: "m3", text: "Stop!", text_ja: "止まれ！", how: "shout" } } : {}) })) };
  const o: any = { title: "t", logline: "l", previously: "", cliffhanger: "", props: [], scenes: [], seconds: 12, motion_seconds: 12, screenplay: sp };
  const e = editOutline(o, { beats: [{ i: 0, what: "the courier vaults the rail" }, { i: 1, line: { text: "Give it back!" } }, { i: 2, line: { who: "m1", text: "Never!" } }], remove_beats: [3] }, { mode: "acted", show }).screenplay!;
  assert.deepEqual(e.beats.map((b) => [b.from, b.to]), [[0, 4], [4, 8], [8, 12]], "contiguous, the total kept");
  assert.equal(e.beats[0].what, "the courier vaults the rail");
  assert.deepEqual(e.beats[1].line, { who: "m3", text: "Give it back!", how: "shout" }, "a changed line loses its old Japanese");
  assert.deepEqual(e.beats[2].line, { who: "m1", text: "Never!" });
  assert.equal(sp.beats.length, 4, "the stored screenplay is not changed in place");
  assert.throws(() => editScreenplay(sp, { beats: [{ i: 0, what: "Sora leaps over the rail" }] }, { mode: "acted", cast: show.cast }), /by how they look \("the white-haired courier"/);
  assert.throws(() => editScreenplay(sp, { beats: [{ i: 0, what: "Naruto leaps" }] }, { mode: "acted", cast: show.cast }), /belongs to someone else|by how they look/);
  assert.throws(() => editScreenplay(sp, { beats: [{ i: 0, what: "a close-up of the dismembered arm" }] }, { mode: "acted", cast: show.cast }), /no gore/);
  assert.throws(() => editScreenplay(sp, { beats: [{ i: 0, line: { who: "m1", text: "Go!" } }] }, { mode: "action", cast: show.cast }), /no words/);
  assert.throws(() => editScreenplay(sp, { beats: [{ i: 0, line: { text: "Go!" } }] }, { mode: "acted", cast: show.cast }), /Say who says it/);
  assert.throws(() => editScreenplay(sp, { beats: [{ i: 1, line: { text: "word ".repeat(20) } }] }, { mode: "acted", cast: show.cast }), /too long for a 3 s beat/);
  assert.throws(() => editScreenplay(sp, { beats: [{ i: 9, what: "x y z w" }] }, { mode: "acted", cast: show.cast }), /not in the storyboard/);
  assert.throws(() => editScreenplay(sp, { remove_beats: [0, 1, 2, 3] }, { mode: "acted", cast: show.cast }), /at least one beat/);
  assert.throws(() => editOutline(o, { shots: [{ id: "x", action: "y" }] }), /written in beats/);
  // a film written before v3 keeps its shot edits and refuses beat edits
  const old = outlineFrom({ title: "Old", logline: "l", previously: "", cliffhanger: "c", hook: "h", scenes: [{ place: "The harbour gate", summary: "s", shots: [{ seconds: 15, kind: "motion", camera: "mid", cast: ["Sora Ito"], action: "Sora runs", narration: "", line: null, impact: false }] }] }, show, 0, { kind: "short", seconds: 15 });
  assert.throws(() => editOutline(old, { beats: [{ i: 0, what: "x" }] }), /written in shots/);
  assert.equal(editOutline(old, { shots: [{ id: old.scenes[0].shots[0].id, action: "Sora sprints hard" }] }).scenes[0].shots[0].action, "Sora sprints hard");
});

/** A database for the order: the show, the film row, cast pictures, reference uploads. */
function orderDb(show: any, episode: any) {
  const tables: Record<string, any[]> = { studio_shows: [show], studio_episodes: [episode], studio_jobs: [],
    studio_assets: [{ id: "a1", object_key: "u1/sora.png", status: "ready" }, { id: "a2", object_key: "u1/naruto.png", status: "ready" }, { id: "a3", object_key: "u1/mika.png", status: "ready" },
      { id: R1, object_key: "u1/ref.jpg", status: "ready", kind: "image" }, { id: R2, object_key: "u1/ref.mp4", status: "ready", kind: "video" }] };
  return { from: (t: string) => { let rows = [...(tables[t] ?? [])]; const q: any = { select: () => q, eq: (c: string, v: any) => { if (c.includes("->")) { const [, a, b] = c.split(/->>?/); rows = rows.filter((r) => r.options?.[a]?.[b] === v); } else if (c !== "user_id") rows = rows.filter((r) => r[c] === undefined || r[c] === v); return q; },
    neq: () => q, in: (c: string, v: any[]) => { rows = rows.filter((r) => v.includes(r[c])); return q; }, order: () => q, limit: () => q, maybeSingle: async () => ({ data: rows[0] ?? null, error: null }), then: (res: any) => res({ data: rows, error: null }) }; return q; } } as any;
}
test("order: the worker gets the screenplay, shape, seconds, mode, language, tier and the film's reference keys; priced on the screenplay method; an old film is made as before", async () => {
  forgetBibleColumn();
  const show = mkShow();
  const sp = screenplayFrom(SP(60), { seconds: 60, mode: "acted", language: "en", cast: show.cast, art: "a" }).screenplay;
  const ep = { id: EP, user_id: "u1", show_id: SHOW, number: 1, title: "Rooftop Run", logline: "l", mode: "acted", minutes: null, tier: "best", kind: "short", seconds: 60, aspect: "16:9", language: "en", state: "outline",
    outline: { title: "Rooftop Run", logline: "l", previously: "", cliffhanger: "", props: [], scenes: [], seconds: 60, motion_seconds: 60, screenplay: sp, ref_ids: [R2, R1] }, credits_quoted: 1872, credits_charged: 0, project_id: null, created_at: "c", updated_at: "u" };
  const a: any = await filmInput(orderDb(show, ep), "u1", show, ep as any);
  assert.deepEqual([a.v, a.shape, a.seconds, a.mode, a.language, a.tier, a.kind], [3, "16:9", 60, "acted", "en", "best", "short"]);
  assert.equal(a.screenplay.beats.length, 20);
  assert.deepEqual(a.style_ref_keys, ["u1/ref.mp4", "u1/ref.jpg"], "the film's references, in order");
  assert.deepEqual(a.cast.map((c: any) => [c.id, c.label, c.sheet_key]), [["m1", "the white-haired courier", "u1/sora.png"], ["m2", "the spiky-haired brawler", "u1/naruto.png"]]);
  assert.deepEqual([a.scenes, a.places], [[], []]);
  const q = await quoteAnimeEpisode(orderDb(show, ep), "u1", { show_id: SHOW, episode_id: EP, fan_ok: true }, PLANS as any, { admin: true, env: ENV, plan: "creator" });
  assert.equal(q.credits, screenplayCredits("best", 60, creditValueFloor(PLANS as any), true), "a film that follows a clip pays for its painted first frame");
  assert.equal(q.options.usd, 15.36, "15.21 + 0.15: its first frame painted in the clip's look"); assert.match(q.summary, /a 60 s wide short · English · 1080p best/);
  assert.equal((q.options as any).anime_episode.ask_first, true, "the worker asks before it changes a character (Dec 24 2026)");
  await assert.rejects(quoteAnimeEpisode(orderDb(show, ep), "u1", { show_id: SHOW, episode_id: EP }, PLANS as any, { admin: true, env: ENV, plan: "creator" }), /Naruto/, "the heads-up for a famous character still comes first");
});

// ---------------------------------------------------------------------------------------------------
// One-off films
// ---------------------------------------------------------------------------------------------------
/** An in-memory studio_shows / studio_episodes / studio_jobs / studio_assets with the filters the routes use. */
function memDb(seed: { shows?: any[] } = {}) {
  const t: Record<string, any[]> = { studio_shows: [...(seed.shows ?? [])], studio_episodes: [], studio_jobs: [], studio_assets: [{ id: "a1", object_key: "u1/sora.png", status: "ready" }, { id: "a3", object_key: "u1/mika.png", status: "ready" }], studio_customers: [{ plan_id: "creator", status: "active" }] };
  const val = (r: any, c: string) => { const m = c.match(/^(\w+)->>(\w+)$/); return m ? (r[m[1]]?.[m[2]] === undefined ? undefined : String(r[m[1]][m[2]])) : r[c]; };
  let n = 0;
  const sb: any = { storage: { from: () => ({ createSignedUrl: async (k: string) => ({ data: { signedUrl: `https://s/${k}` } }) }) },
    from: (name: string) => { const table = t[name] ?? (t[name] = []); let rows = [...table]; let up: any = null; let lim = Infinity;
      const q: any = { select: () => q, eq: (c: string, v: any) => { if (/^\w+->>\w+$/.test(c)) rows = rows.filter((r) => val(r, c) === v); else if (!/->/.test(c)) rows = rows.filter((r) => r[c] === undefined || r[c] === v); return q; },
        neq: (c: string, v: any) => { rows = rows.filter((r) => r[c] !== v); return q; }, in: (c: string, v: any[]) => { rows = /->/.test(c) ? [] : rows.filter((r) => v.includes(r[c])); return q; },
        order: (c: string, o: any = {}) => { rows.sort((a, b) => String(a[c]).localeCompare(String(b[c])) * (o.ascending === false ? -1 : 1)); return q; }, limit: (k: number) => { lim = k; return q; },
        maybeSingle: async () => { if (up) { for (const r of rows) Object.assign(r, up); } return { data: rows[0] ?? null, error: null }; },
        then: (res: any) => { if (up) { for (const r of rows) Object.assign(r, up); return res({ error: null }); } return res({ data: rows.slice(0, lim), error: null }); },
        insert: (v: any) => { const row = { id: name === "studio_shows" ? ONE : `id${++n}`, state: "live", created_at: `2026-12-2${n}`, updated_at: "u", ...v }; table.push(row); rows = [row]; return q; },
        update: (v: any) => { up = v; return q; } };
      return q; } };
  return { sb, t };
}
/** The routes, called without a server. */
function routes(sb: any) {
  const h: Record<string, any> = {}, app: any = { use: () => undefined }; for (const m of ["get", "post", "patch", "delete"]) app[m] = (p: string, f: any) => { h[`${m.toUpperCase()} ${p}`] = f; };
  registerAnime(app, () => sb, { env: ENV, log: () => undefined, planOf: async () => "creator" as any });
  return async (key: string, o: { params?: any; body?: any } = {}) => { let status = 200, body: any = null; const res: any = { status: (s: number) => { status = s; return res; }, json: (b: any) => { body = b; return res; } };
    await h[key]({ auth: { user_id: "u1" }, params: o.params ?? {}, body: o.body ?? {} }, res); return { status, body }; };
}
test("SEKAI: the hour's limit on voices says when there is room, and that a film does not need one", async () => {
  const { forgetVoices } = await import("../src/studio-cartoon.js"); forgetBibleColumn(); forgetVoices();
  const { sb } = memDb({ shows: [mkShow()] }), h: Record<string, any> = {}, app: any = { use: () => undefined }; for (const m of ["get", "post", "patch", "delete"]) app[m] = (p: string, f: any) => { h[`${m.toUpperCase()} ${p}`] = f; };
  registerAnime(app, () => sb, { env: ENV, log: () => undefined, planOf: async () => "creator" as any, fetch: async () => new Response("{}", { status: 500 }), design: async () => [] } as any);
  const press = async () => { let status = 200, body: any = null; const res: any = { status: (n: number) => { status = n; return res; }, json: (b: any) => { body = b; return res; } }; await h["POST /api/studio/anime/shows/:id/cast/:member/voice"]({ auth: { user_id: "u1" }, params: { id: SHOW, member: mkShow().cast[0].id }, body: {} }, res); return { status, ...body }; };
  // (a press that came back with nothing counts too)
  for (let k = 0; k < 20; k++) assert.equal((await press()).error, "voice_failed");
  const full = await press(); assert.deepEqual([full.status, full.error], [429, "voices_many"]);
  assert.match(full.detail, /^You've used all 20 tries for this hour\. You can make another in (59|60) minutes\. Your film doesn't need it: characters still get a voice when they speak\.$/);
  forgetVoices();
});

test("one-off films: one hidden show per person, made on first open, left out of the shows; GET returns it with its films and cast", async () => {
  forgetBibleColumn();
  const { sb, t } = memDb({ shows: [{ ...mkShow(), cast: [mkShow().cast[0]] }] });
  const call = routes(sb);
  const first = await call("GET /api/studio/anime");
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.deepEqual(first.body.shows.map((s: any) => s.id), [SHOW], "the one-off show is not one of the shows");
  assert.equal(first.body.oneoff.id, ONE); assert.deepEqual([first.body.oneoff.cast, first.body.oneoff.films], [[], []]);
  assert.equal(t.studio_shows.filter((s) => isOneoff(s)).length, 1);
  await call("GET /api/studio/anime");
  assert.equal(t.studio_shows.filter((s) => isOneoff(s)).length, 1, "made once");
  assert.equal(first.body.default_language, "en"); assert.ok(first.body.prices.length > 0);
  // the one-off show is not a show: no series, name or removal of its own
  assert.equal((await call("POST /api/studio/anime/shows/:id/series", { params: { id: ONE }, body: { note: "x" } })).body.error, "oneoff_show");
  assert.equal((await call("DELETE /api/studio/anime/shows/:id", { params: { id: ONE } })).body.error, "oneoff_show");
});

test("one-off films: a character copied in from another show keeps its picture, voice and part; once only", async () => {
  forgetBibleColumn();
  const { sb, t } = memDb({ shows: [mkShow()] });
  const call = routes(sb);
  const r = await call("POST /api/studio/anime/oneoff/cast", { body: { show_id: SHOW, member_id: "m3" } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const one = t.studio_shows.find((s) => isOneoff(s))!;
  assert.equal(one.cast.length, 1);
  const c = one.cast[0];
  assert.deepEqual([c.name, c.asset_id, c.describe], ["Mika Tan", "a3", "short dark hair, glasses, white apron"]); assert.notEqual(c.id, "m3", "its own id in the one-off show");
  assert.deepEqual(one.bible.characters.map((b: any) => [b.id, b.want]), [[c.id, "w"]], "its part goes with it");
  assert.equal(r.body.oneoff.cast[0].picture, "https://s/u1/mika.png");
  await call("POST /api/studio/anime/oneoff/cast", { body: { show_id: SHOW, member_id: "m3" } });
  assert.equal(t.studio_shows.find((s) => isOneoff(s))!.cast.length, 1, "not copied twice");
  assert.equal((await call("POST /api/studio/anime/oneoff/cast", { body: { show_id: SHOW, member_id: "nope" } })).status, 404);
  const sora = await copyIntoOneoff(sb, "u1", { show_id: SHOW, member_id: "m1" });
  assert.equal(sora.cast.at(-1)!.voice?.key, "v/sora.mp3", "the same voice");
});

test("one-off films: written on the one-off show's id with the characters picked and a reference clip the film follows (or its look only); needs an idea, a script or a clip to follow", async () => {
  forgetEpisodes(); forgetBibleColumn();
  const { sb } = memDb({ shows: [mkShow()] });
  const one = await copyIntoOneoff(sb, "u1", { show_id: SHOW, member_id: "m1" }).then(() => ensureOneoff(sb, "u1"));
  const id = one.cast[0].id;
  const inserted: any[] = [];
  // (the reference already watched: its read is kept on the upload, so nothing is fetched here)
  const animeref = { v: 1, kind: "video", scenes: [], seconds: 12, story: "the challenger punches the calm one, who does not move, then flicks him through a mesa", world: "a red desert canyon at sunset", style: "crisp modern cel shading, warm sunset rim light, painted canyon backgrounds, bold fire and purple lightning effects",
    roles: [{ role: "the challenger", does: "punches, fire aura", avoid: "red braid" }, { role: "the calm one", does: "holds a cup, one finger flick", avoid: "pencil in grey hair" }], shots: [{ from: 0, to: 3, camera: "static close-up", what: "the challenger's fist on the calm one's cheek", effects: "smoke", sound: "thud" }, { from: 3, to: 12, camera: "whip-pan", what: "a finger flick sends the challenger through a mesa", effects: "shockwave, debris", sound: "boom" }] };
  const refs = [{ id: R1, object_key: "u1/ref.mp4", status: "ready", kind: "video", probe: { animeref } }];
  const wsb: any = { from: (tb: string) => { if (tb === "studio_assets") { let rows = [...refs]; const q: any = { select: () => q, eq: () => q, in: (_c: string, v: any[]) => { rows = rows.filter((r) => v.includes(r.id)); return q; }, maybeSingle: async () => ({ data: rows[0] ?? null, error: null }), then: (res: any) => res({ data: rows, error: null }) }; return q; }
    const q: any = { select: () => q, eq: () => q, neq: () => q, order: async () => ({ data: [], error: null }), insert: (v: any) => { inserted.push(v); return { select: () => ({ maybeSingle: async () => ({ data: { id: EP, ...v }, error: null }) }) }; } }; return q; } };
  const { calls, d } = writer([SP(30, { cast: [{ id, label: "the white-haired courier", look: "white hair, yellow jacket" }] })]);
  await assert.rejects(writeEpisode(wsb, d, "u1", one, "starter", { kind: "short", seconds: 30 }, FLOOR), /Say what you want to see/);
  await assert.rejects(writeEpisode(wsb, d, "u1", one, "starter", { kind: "short", seconds: 30, note: "a rooftop chase", ref_ids: ["99999999-9999-4999-8999-999999999999"] }, FLOOR), /missing or still uploading/);
  assert.equal(calls.length, 0, "refused before anything is asked");
  await writeEpisode(wsb, d, "u1", one, "starter", { kind: "short", seconds: 30, note: "a rooftop chase at dusk", cast_ids: [id], ref_ids: [R1], genre: "isekai" }, FLOOR);
  assert.match(calls[0].messages[0].content, /The genre: Isekai/);
  assert.doesNotMatch(calls[0].messages[1].content, /The world of the show/, "a one-off film has no series to keep to");
  assert.deepEqual([inserted[0].show_id, inserted[0].outline.ref_ids, inserted[0].aspect, inserted[0].outline.ref_use], [ONE, [R1], "9:16", "follow"]);
  // (owner, Dec 20 2026: the film follows the clip: its look, its action and timing; the person's characters play its roles)
  assert.match(calls[0].messages[0].content, /THE REFERENCE CLIP comes with the request[\s\S]*it IS the plan[\s\S]*Its characters are never copied/);
  assert.match(calls[0].messages[1].content, /THE REFERENCE CLIP: the person gave a clip and wants THIS FILM TO FOLLOW IT[\s\S]*CASTING: the person's characters play these roles[\s\S]*Never copy the clip's characters' looks or names[\s\S]*0-3 s \| camera: static close-up \| the challenger's fist[\s\S]*What the person wants \(changes to the reference win over it\): a rooftop chase at dusk/);
  assert.match(inserted[0].outline.screenplay.art, /^STYLE \(copied from the person's reference clip\): crisp modern cel shading/);
  // the clip's look leads: none of the house look (two-tone cel, thick brush outlines, "No CG") that would fight it
  assert.match(inserted[0].outline.screenplay.art, /Every frame drawn EXACTLY in the look described above, the reference clip's own/); assert.doesNotMatch(inserted[0].outline.screenplay.art, /two-tone cel shading|No CG/);
  // no words: the clip is the plan; its look only: words are needed
  await writeEpisode(wsb, d, "u1", one, "starter", { kind: "short", seconds: 30, ref_ids: [R1] }, FLOOR);
  assert.match(calls[1].messages[1].content, /THE REFERENCE CLIP/); assert.doesNotMatch(calls[1].messages[1].content, /What the person wants/);
  await assert.rejects(writeEpisode(wsb, d, "u1", one, "starter", { kind: "short", seconds: 30, ref_ids: [R1], ref_use: "look" }, FLOOR), /Say what happens, or let the film follow your clip/);
  await writeEpisode(wsb, d, "u1", one, "starter", { kind: "short", seconds: 30, note: "a duel on a bridge", ref_ids: [R1], ref_use: "look" }, FLOOR);
  assert.match(calls[2].messages[1].content, /THE REFERENCE \(its LOOK only\)[\s\S]*never the clip's events/); assert.doesNotMatch(calls[2].messages[1].content, /0-3 s \| camera/);
  assert.doesNotMatch(calls[2].messages[0].content, /THE REFERENCE CLIP comes with the request/);
  assert.equal(inserted.at(-1).outline.ref_use, "look"); assert.match(inserted.at(-1).outline.screenplay.art, /^STYLE \(copied from the person's reference clip\)/);
});

// (owner, Dec 20 2026: a man cut in two then just fell down; a cut head was whole again; "as much intensity as goes
//  through", with planned fallbacks)
test("consequences and intensity: each beat's lasting change and its softer fallback are asked for, kept, and a changed beat drops its old fallback", async () => {
  const { SCREENPLAY_WRITER, screenplaySchema, screenplayFrom, editScreenplay } = await import("../src/studio-anime-screenplay.js");
  const sys = SCREENPLAY_WRITER({ seconds: 30, shape: "wide" as any, mode: "acted", language: "en", genre: "Shonen action" });
  assert.match(sys, /INTENSITY: as hard as a top studio's action anime\. Drawn blood is allowed/);
  assert.match(sys, /NEVER a lingering close-up of a wound, organs or a cut-off part, nothing sexual, no child hurt/);
  assert.match(sys, /CONSEQUENCES STAY: .*a cut body stays in two parts/);
  assert.match(sys, /THE FALLBACK: for every beat with blood, a cut or a defeat, write `soft`/);
  assert.doesNotMatch(sys, /NO blood, gore, wounds/);
  const item = (screenplaySchema(false) as any).properties.beats.items;
  assert.ok(item.required.includes("after") && item.required.includes("soft"));
  const beats = [0, 3, 6].map((from, i) => ({ from, to: from + 3, camera: "orbit", what: i === 1 ? "Her blade cuts clean through his mask; it falls in two halves." : "Rain hammers the roof as they circle.", sound: "rain", hit: i === 1, line: null,
    after: i === 1 ? "his mask lies in two halves on the roof" : "", looks: i === 1 ? [{ who: "m1", look: "silver bob, crimson haori, a thin cut on her lip" }, { who: "nobody", look: "x" }] : [], soft: i === 1 ? "Her blade flashes in silhouette; the mask is seen after, in two halves on the roof." : "" }));
  const r = screenplayFrom({ title: "Split", logline: "A cut in the rain.", plot: { setup: "a", development: "b", turn: "c", payoff: "d" }, premise: "two fighters on a roof", world: "a rainy roof at night",
    cast: [{ id: "m1", label: "the swordswoman", look: "silver bob, crimson haori" }], beats }, { seconds: 9, mode: "acted", language: "en", cast: [{ id: "m1", name: "Ren", describe: "silver bob" }], art: "anime" });
  assert.equal(r.screenplay.beats[1].after, "his mask lies in two halves on the roof");
  assert.deepEqual(r.screenplay.beats[1].looks, [{ who: "m1", look: "silver bob, crimson haori, a thin cut on her lip" }], "a changed look is kept for a known character only"); assert.equal(r.screenplay.beats[0].looks, undefined);
  assert.match(sys, /LOOKS THAT CHANGE: .*WHOLE look from now on, written without the thing that is gone/); assert.ok(item.required.includes("looks"));
  assert.match(r.screenplay.beats[1].soft!, /in silhouette/);
  assert.equal(r.screenplay.beats[0].after, undefined); assert.equal(r.screenplay.beats[0].soft, undefined);
  const edited = editScreenplay(r.screenplay, { beats: [{ i: 1, what: "Her blade cuts the mask clean in two and it drops." }] }, { mode: "acted", cast: [{ id: "m1", name: "Ren", describe: "silver bob" }] as any });
  assert.equal(edited.beats[1].soft, undefined, "a changed beat drops its old fallback"); assert.equal(edited.beats[1].after, "his mask lies in two halves on the roof");
});

// (owner, Dec 20 2026, Hulk vs Conquest: "they just show the two characters with nothing happening in the beginning";
//  every piece was told "a frozen lake" while the fight crossed 8 places; the brute who cannot fly hovered in the sky)
test("craft: too many places, a non-flyer in the sky and a famous character's lost colours are caught; one rewrite is asked, a second with only craft slips is kept; the opening is left alone", async () => {
  const { SCREENPLAY_WRITER, screenplaySchema, screenplayCraftFaults, maxPlaces } = await import("../src/studio-anime-screenplay.js");
  const sys = SCREENPLAY_WRITER({ seconds: 60, shape: "wide" as any, mode: "action", language: "en", genre: "Shonen action" });
  // (owner, Dec 21 2026: "the beginning starting the way it does as is is fine": no opening rule, no opening check)
  assert.doesNotMatch(sys, /THE OPENING|first blow|starts IN MOTION/);
  assert.match(sys, /PLACES: [\s\S]*uses 3 places at most\.[\s\S]*that move is its OWN beat, the next beat starts in the new place, and the film stays there at least 8 seconds[\s\S]*a HARD CUT to them/);
  assert.match(sys, /WHO CAN FLY: a character whose `flies` is false is never in the air for more than one leap or fall/);
  assert.match(sys, /`places`: the film's places, 3 at most/); assert.match(sys, /`world`: [^\n]*The places themselves go in `places`/);
  assert.match(SCREENPLAY_WRITER({ seconds: 60, shape: "wide" as any, mode: "action", language: "en", genre: "x", follow: true }), /PLACES and WHO CAN FLY still hold: a character who cannot fly does in the air only what a leap can/);
  assert.match(sys, /For a FAMOUS character: ONE short line of plain look only \(skin, hair and outfit with their colours exactly as the person describes them/);
  const sch: any = screenplaySchema(false);
  assert.ok(sch.required.includes("places") && sch.properties.cast.items.required.includes("flies") && sch.properties.beats.items.required.includes("place") && sch.properties.beats.items.required.includes("air"));
  assert.deepEqual([15, 30, 60, 90, 300].map(maxPlaces), [2, 2, 3, 4, 12]);
  // the owner's film, as written (its first beats, places and the hovering brute)
  const cast = [{ id: "hulk", label: "the green brute", look: "green giant", flies: false }, { id: "con", label: "the silver-suited veteran", look: "silver suit", flies: true }];
  const b = (from: number, to: number, what: string, o: any = {}) => ({ from, to, camera: "wide", what, sound: "wind", hit: false, ...o });
  const hulk: any = { v: 1, premise: "p", cast, world: "a frozen lake", art: "a", sound: "s", places: [{ id: "lake", look: "a frozen lake" }, { id: "sky", look: "open sky" }, { id: "peak", look: "a mountain" }, { id: "valley", look: "a pine valley" }],
    beats: [b(0, 2, "The silver-suited veteran on screen LEFT and the green brute on screen RIGHT stand facing each other across the frozen lake, poised in silence as low snow swirls behind their feet.", { place: "lake" }),
      b(2, 3.6, "The green brute on screen RIGHT hunches forward, glaring toward screen LEFT and clenching both massive fists to charge.", { place: "lake" }),
      b(3.6, 5, "The green brute plants his bare green feet firmly onto the frozen lake, sending sharp white fracture lines racing across the blue ice.", { place: "lake" }),
      b(5, 9, "The green brute leaps skyward.", { place: "sky", air: ["hulk"] }), b(9, 12, "Both trade blows in the sky.", { place: "sky", air: ["hulk", "con"] }),
      b(12, 15, "The green brute hovers in the sky, sustained by momentum, and swings.", { place: "peak", air: ["hulk"] }), b(15, 20, "They crash into the valley.", { place: "valley", hit: true })] };
  const faults = screenplayCraftFaults(hulk, 20);
  assert.ok(!faults.some((f) => /opens on|first blow/.test(f)), "the still opening is fine");
  // (background people, owner, Dec 24 2026: a clip's packed stands came out empty)
  assert.match(sys, /BACKGROUND PEOPLE: a place where people would really be HAS them/); assert.ok(sch.properties.places.items.required.includes("crowd"));
  const stands = (p: any) => screenplayCraftFaults({ ...hulk, places: [{ id: "lake", look: "a frozen lake" }, { id: "sky", look: "open sky" }, { id: "peak", look: "a mountain" }, { id: "valley", ...p }] }, 20).filter((f) => /people watch/.test(f)).length;
  assert.deepEqual([stands({ look: "the stands, full of spectators" }), stands({ look: "the stands, full of spectators", crowd: "hundreds of fans" }), stands({ look: "an empty stadium, the stands long abandoned" })], [1, 0, 0]);
  assert.ok(faults.some((f) => /uses 4 places \(2 at most for 20 s\)/.test(f)) && faults.some((f) => /changes place 3 times/.test(f)));
  assert.ok(faults.some((f) => /the green brute cannot fly but is off the ground for 10 s \(beats 4 to 6\)/.test(f)) && faults.some((f) => /beat 6: the green brute cannot fly but hovers/.test(f)));
  assert.ok(!faults.some((f) => /silver-suited veteran cannot fly/.test(f)), "a character who flies may stay up");
  // a famous character keeps the colours the person gave (a rewrite made the green giant in purple shorts a grey stone giant)
  const given = [{ id: "hulk", name: "Hulk", describe: "a muscular green giant with purple torn shorts", fan: "Hulk" }, { id: "con", name: "Conquest", describe: "an older man in a silver suit" }];
  const grey = screenplayCraftFaults({ ...hulk, cast: [{ ...cast[0], label: "the stone-skinned brute", look: "An original grey giant." }, cast[1]] }, 20, given);
  assert.ok(grey.some((f) => /the stone-skinned brute's look leaves out green and purple: the person describes them as "a muscular green giant with purple torn shorts"/.test(f)), grey.join("\n"));
  assert.ok(!screenplayCraftFaults({ ...hulk, cast: [{ ...cast[0], label: "the green brute", look: "A green giant in torn purple shorts." }, cast[1]] }, 20, given).some((f) => /leaves out/.test(f)), "colours kept: nothing to say; an original character is not checked");
  // a film that opens on a blow, two places with a move beat, a leap of 2 s: nothing to say; a drama may open still
  const good: any = { ...hulk, places: hulk.places.slice(0, 2), beats: [b(0, 2, "The green brute slams his fist into the silver-suited veteran's guard, shattering the ice toward the lens.", { place: "lake", hit: true }), b(2, 4, "He leaps at the veteran.", { place: "lake", air: ["hulk"] }), b(4, 10, "They crash down and grapple.", { place: "lake" }), b(10, 20, "The veteran hurls him into the sky; he falls.", { place: "sky", air: ["con"] })] };
  assert.deepEqual(screenplayCraftFaults(good, 20), []);
  assert.deepEqual(screenplayCraftFaults({ ...hulk, places: undefined, beats: hulk.beats.slice(2).map((x: any) => ({ ...x, place: undefined, air: undefined })) }, 20).filter((f: string) => /place/.test(f)), [], "an old screenplay without places: no place faults");
  // in the writer: a non-flyer kept in the air asks once more with the reason; a second such one is kept (a film, never an error)
  forgetEpisodes();
  const high = SP(30, { cast: [{ id: "m1", label: "the white-haired courier", look: "white hair", flies: false }, { id: "m2", label: "the spiky-haired brawler", look: "spiky hair", flies: true }], extra: (i) => (i < 3 ? { air: ["m1"] } : {}) });
  const w = writer([high, high]), db = writerDb(); const logs: string[] = []; (w.d as any).log = (l: string) => logs.push(l);
  await writeEpisode(db.sb, w.d, "u1", mkShow(), "creator", { kind: "short", seconds: 30, mode: "action" }, FLOOR);
  assert.equal(w.calls.length, 2); assert.match(w.calls[1].messages[1].content, /not usable: the white-haired courier cannot fly but is off the ground for 9 s \(beats 1 to 3\)/);
  assert.equal(db.inserted.length, 1, "kept"); assert.ok(logs.some((l) => /screenplay kept with craft slips/.test(l)));
  // the places and who can fly reach the worker in the screenplay
  forgetEpisodes();
  const placed = SP(30, { cast: [{ id: "m1", label: "the white-haired courier", look: "white hair", flies: false }, { id: "m2", label: "the spiky-haired brawler", look: "spiky hair", flies: true }], extra: () => ({ place: "roof", air: ["m1", "zz"] }) });
  (placed as any).places = [{ id: "roof", look: "flat tar rooftops above a harbour" }, { id: "", look: "x" }];
  const w3 = writer([placed]), db3 = writerDb();
  await writeEpisode(db3.sb, w3.d, "u1", mkShow(), "creator", { kind: "short", seconds: 30, mode: "action" }, FLOOR);
  const sp3 = db3.inserted[0].outline.screenplay;
  assert.deepEqual(sp3.places, [{ id: "roof", look: "flat tar rooftops above a harbour" }]); assert.deepEqual(sp3.cast.map((c: any) => c.flies), [false, true]);
  assert.equal(sp3.beats[0].place, "roof"); assert.deepEqual(sp3.beats[0].air, ["m1"], "an unknown id is dropped");
});

// (owner, Dec 24 2026, his copy: "the other characters randomly appear in different spots when they shouldn't")
test("who is where: every beat says who is in the picture, a cut to people elsewhere is written as a cut and is no journey, a camera that flies there alone is sent back once", async () => {
  const { SCREENPLAY_WRITER, screenplaySchema, screenplayCraftFaults, cutsAsCuts, cutTo, maxCuts, editScreenplay } = await import("../src/studio-anime-screenplay.js");
  const sys = SCREENPLAY_WRITER({ seconds: 60, shape: "wide" as any, mode: "action", language: "en", genre: "x" });
  assert.match(sys, /WHO IS WHERE: everyone is in ONE place at a time/); assert.match(sys, /`seen` \(the ids of EVERY character in the picture/); assert.match(sys, /ONE FRAMING PER BEAT/);
  assert.ok((screenplaySchema(false) as any).properties.beats.items.required.includes("seen"));
  const b = (from: number, to: number, place: string, seen: string[] | undefined, camera: string, what: string): any => ({ from, to, camera, what, sound: "wind", hit: false, place, ...(seen ? { seen } : {}) });
  const beats = [b(0, 4, "ring", ["a", "b"], "low wide", "The boxer lands a hook. The camera soars up toward the booth."), b(4, 8, "booth", ["j"], "plunges upward into the booth", "The judge smirks."), b(8, 12, "ring", ["a"], "low wide", "The boxer gets up."), b(12, 16, "alley", ["a"], "races alongside", "The boxer crashes through into the alley.")];
  assert.deepEqual([1, 2, 3].map((i) => cutTo(beats, i)), [true, true, false], "a boxer who travels is no cut");
  cutsAsCuts(beats);
  assert.deepEqual(beats.map((x) => x.camera), ["low wide", "hard cut to the booth", "hard cut to the ring, low wide", "races alongside"]); assert.equal(beats[0].what, "The boxer lands a hook.");
  const sp: any = { v: 1, premise: "p", world: "w", art: "a", sound: "s", cast: [{ id: "a", label: "the boxer", look: "x" }, { id: "b", label: "the tall one", look: "x" }, { id: "j", label: "the judge", look: "x" }], places: [{ id: "ring", look: "a ring" }, { id: "booth", look: "a booth" }, { id: "alley", look: "an alley" }] };
  const at = (n: number) => Array.from({ length: n }, (_, i) => b(i * 5, i * 5 + 4, i % 2 ? "booth" : "ring", i % 2 ? ["j"] : ["a"], "wide", "They look."));
  assert.deepEqual(screenplayCraftFaults({ ...sp, beats: at(6) }, 60), [], "five cuts in a minute are fine"); assert.equal(maxCuts(60), 5);
  assert.ok(screenplayCraftFaults({ ...sp, beats: at(12) }, 60).some((f) => /cuts away to other people and back 11 times \(5 at most/.test(f)));
  assert.ok(screenplayCraftFaults({ ...sp, beats: [b(0, 4, "ring", ["a"], "wide", "The boxer waits."), b(4, 6, "ring", [], "plunges down", "The camera dives past the lights."), b(6, 10, "booth", ["j"], "wide", "The judge nods.")] }, 60).some((f) => /beat 2 only flies the camera to another place/.test(f)));
  // orbs that hover near someone are not that someone (his script was written twice for it)
  const fly = (what: string) => screenplayCraftFaults({ ...sp, cast: [{ ...sp.cast[2], flies: false }], beats: [b(0, 4, "booth", ["j"], "wide", what)] }, 60).filter((f) => /but hovers/.test(f)).length;
  assert.deepEqual(["The judge points up at the six blue orbs hovering above the railing.", "The judge hovers over the desk.", "The judge calmly floats up.", "The judge waves as banners float past."].map(fly), [0, 1, 1, 0]);
  const e = editScreenplay({ ...sp, beats }, { beats: [{ i: 1, what: "The judge and the boxer shake hands." }] }, { mode: "action", cast: [] });
  assert.equal(e.beats[1].seen, undefined, "a changed beat is read from its words again"); assert.deepEqual(e.beats[0].seen, ["a", "b"]);
});

// (owner, Dec 21 2026: "offer defaults, and a custom length ... calculated properly based on the length, making sure we
//  ALWAYS retain our margins"; named characters admin-only before opening SEKAI to everyone)
test("a length of one's own: whole seconds in the shape's range, priced per second at the floor; the page gets the range and the formula; named characters only for admins", async () => {
  const { ANIME_CUSTOM } = await import("../src/studio-anime.js");
  const { animeConfig } = await import("../src/studio-anime-show.js");
  const { fanAllowed, animeScope } = await import("../src/studio-anime-scope.js");
  forgetEpisodes();
  const { sb, inserted } = writerDb();
  const { d } = writer([SP(45)]);
  const ep = await writeEpisode(sb, d, "u1", mkShow(), "starter", { kind: "short", aspect: "16:9", seconds: 45 }, FLOOR);
  assert.deepEqual([inserted[0].seconds, ep.credits_quoted], [45, screenplayCredits("standard", 45, FLOOR, true)]);
  for (const s of [10, 17, 45, 61, 119, 300]) for (const t of ["standard", "best"] as const) assert.ok(screenplayCredits(t, s, FLOOR) * FLOOR * 0.5 >= screenplayUsd(t, s) - 1e-9, `${s} s ${t}: at least 50 % at the floor`);
  const c: any = animeConfig("starter" as any, FLOOR);
  assert.deepEqual([c.custom.tall, c.custom.wide, c.custom.plan_over, c.custom.margin, c.custom.floor], [ANIME_CUSTOM.tall, ANIME_CUSTOM.wide, 90, 0.5, FLOOR]);
  // the page's formula gives the server's price
  const page = (s: number, t: "standard" | "best") => Math.max(1, Math.ceil((s * (c.custom.rates.draft + (t === "best" ? c.custom.rates.finalize : c.custom.rates.upscale)) + c.custom.rates.writing) / ((1 - c.custom.margin) * c.custom.floor)));
  for (const s of [10, 45, 75, 150, 300]) for (const t of ["standard", "best"] as const) assert.equal(page(s, t), screenplayCredits(t, s, FLOOR));
  assert.equal(fanAllowed({ STUDIO_ANIME_FAN_CHARACTERS: "on" }), true, "on: everyone (owner, Dec 21 2026: all users)"); assert.equal(fanAllowed({ STUDIO_ANIME_FAN_CHARACTERS: "all" }), true);
  const on = { STUDIO_ANIME_FAN_CHARACTERS: "admin" };
  assert.equal(fanAllowed(on), false, "admin: outside a request, no"); assert.equal(fanAllowed(on, true), true); assert.equal(fanAllowed({}, true), false, "the switch still rules");
  assert.equal(animeScope.run({ admin: true }, () => fanAllowed(on)), true); assert.equal(animeScope.run({ admin: false }, () => fanAllowed(on)), false);
});

test("art: a look leads its own film (Dec 21 2026): the house line and shading only when there is no look; a drama keeps the look", () => {
  assert.equal(screenplayArt(undefined), SCREENPLAY_CRAFT, "no look: the house look");
  assert.equal(screenplayArt(undefined, "drama"), DRAMA_CRAFT);
  const look = "STYLE: 1990s TV anime cel animation, fine film grain and a faint VHS colour bleed.";
  assert.equal(screenplayArt(look), `${look} ${LOOK_CRAFT}`, "a preset or own look: its words, then the look-led craft");
  assert.equal(screenplayArt(look, "drama"), `${look} ${LOOK_DRAMA_CRAFT}`);
  assert.equal(screenplayArt(`STYLE (copied from the person's reference clip): x`, "action", true), `STYLE (copied from the person's reference clip): x ${REFERENCE_CRAFT}`);
  for (const c of [LOOK_CRAFT, LOOK_DRAMA_CRAFT]) assert.doesNotMatch(c, /two-tone|thick at the silhouette|warm edge light|No CG/, "nothing that overrides a look's own line, shading or light");
});

test("writer: told the show's look and to describe people, places and colours in it; a reference clip's own words win", () => {
  const look = "STYLE: risograph, round faces with dot eyes, three inks.";
  const ask = screenplayAsk({ cast: [], note: "a chase", seconds: 30, look });
  assert.match(ask, /THE LOOK every frame of this film is drawn in \(the show's own\): STYLE: risograph/);
  assert.match(ask, /Use only colours the look uses/);
  assert.doesNotMatch(screenplayAsk({ cast: [], note: "a chase", seconds: 30 }), /THE LOOK/, "no look: nothing added");
  assert.doesNotMatch(screenplayAsk({ cast: [], note: "a chase", seconds: 30, look, reference: "THE REFERENCE CLIP: ..." }), /THE LOOK every frame/, "a reference clip's words, not the show's look");
});

test("price: a film with a look pays for its first frame painted in it ($0.15), at the same 50 % floor; one without does not", async () => {
  const { screenplayUsd, screenplayCredits, SCREENPLAY_RATES } = await import("../src/studio-anime.js");
  assert.equal(SCREENPLAY_RATES.look, 0.15);
  assert.equal(Math.round((screenplayUsd("standard", 30, true) - screenplayUsd("standard", 30)) * 100) / 100, 0.15);
  const floor = 0.01609;
  for (const s of [10, 30, 60, 90]) for (const t of ["standard", "best"] as const) {
    const c = screenplayCredits(t, s, floor, true), usd = screenplayUsd(t, s, true);
    assert.ok(c > screenplayCredits(t, s, floor), `${t} ${s} s: dearer with a look`);
    assert.ok(1 - usd / (c * floor) >= 0.5 - 1e-9, `${t} ${s} s: at least 50 % margin with a look`);
  }
});
// (Dec 22 2026, the stress films: a 45 s narrated drama had 3 lines, 2 of them the narrator's)
test("a narrated film is told by its narrator from the first shot to the last", async () => {
  const { SCREENPLAY_WRITER } = await import("../src/studio-anime-screenplay.js");
  for (const [seconds, lo, hi] of [[30, 5, 8], [45, 8, 11], [60, 10, 15]]) {
    const w = SCREENPLAY_WRITER({ seconds, shape: "wide" as any, mode: "narrated", language: "en", genre: "Drama" });
    assert.match(w, new RegExp(`NARRATOR TELLS THE STORY, from the first shot to the last: ${lo} to ${hi} beats have a \`line\` with who "narrator"`));
    assert.match(w, /never describe what is already seen/);
  }
  assert.doesNotMatch(SCREENPLAY_WRITER({ seconds: 45, shape: "wide" as any, mode: "acted", language: "en", genre: "Drama" }), /NARRATOR TELLS/);
});

// Dec 23 2026: a paying customer's first film. Two scripts for one show were written side by side, both as film 1, and the
// second was refused: duplicate key value violates unique constraint "studio_episodes_show_id_number_key".
const numberedDb = (rows: any[]) => { const db = { rows, before: null as null | (() => void), sb: { from: () => { let hidden = false; const q: any = { select: () => q, eq: () => q, in: () => q, is: () => q, neq: () => { hidden = true; return q; },
  order: async () => ({ data: rows.filter((r) => !hidden || r.state !== "removed").map((r) => ({ ...r })), error: null }), maybeSingle: async () => ({ data: null, error: null }), then: (ok: any) => ok({ data: [], error: null }),
  insert: (v: any) => ({ select: () => ({ maybeSingle: async () => { db.before?.(); db.before = null; if (rows.some((r) => r.show_id === v.show_id && r.number === v.number)) return { data: null, error: { code: "23505", message: 'duplicate key value violates unique constraint "studio_episodes_show_id_number_key"' } };
    const r = { id: `e${rows.length + 1}`, ...v }; rows.push(r); return { data: r, error: null }; } }) }) }; return q; } } as any }; return db; };
const slowWriter = (sp: any) => { let calls = 0; const w = writer([sp, sp, sp, sp]); const d = { ...w.d, fetch: (async (...a: any[]) => { if (!isStaging(JSON.parse(a[1].body))) calls++; await new Promise((r) => setTimeout(r, 20)); return (w.d.fetch as any)(...a); }) as any }; return { d, get calls() { return calls; } }; };

test("two scripts written at once for one show are both kept, and the same one asked for twice is written once", async () => {
  forgetEpisodes(); const db = numberedDb([]), w = slowWriter(SP(30)), ask = { kind: "short", seconds: 30, mode: "action", note: "a rooftop fight" };
  const two = await Promise.all([writeEpisode(db.sb, w.d, "u1", mkShow(), "starter", ask, FLOOR), writeEpisode(db.sb, w.d, "u1", mkShow(), "starter", { ...ask, note: "a fight in the rain" }, FLOOR)]);
  assert.deepEqual(two.map((e) => e.number).sort(), [1, 2]); assert.equal(w.calls, 2);
  const same = await Promise.all([writeEpisode(db.sb, w.d, "u1", mkShow(), "starter", { ...ask }, FLOOR), writeEpisode(db.sb, w.d, "u1", mkShow(), "starter", { ...ask }, FLOOR)]);
  assert.equal(same[0].id, same[1].id); assert.equal(w.calls, 3); assert.equal(db.rows.length, 3);
  // once it is written, asking again is a new film
  assert.equal((await writeEpisode(db.sb, w.d, "u1", mkShow(), "starter", { ...ask }, FLOOR)).number, 4);
});
test("a film's number is taken when it is saved: after one thrown away, and past one saved in the same instant", async () => {
  forgetEpisodes(); const db = numberedDb([{ id: "e1", show_id: SHOW, number: 1, state: "ready" }, { id: "e2", show_id: SHOW, number: 2, state: "removed" }]);
  assert.equal((await writeEpisode(db.sb, slowWriter(SP(30)).d, "u1", mkShow(), "starter", { kind: "short", seconds: 30, mode: "action" }, FLOOR)).number, 3);
  db.before = () => db.rows.push({ id: "x", show_id: SHOW, number: 4, state: "outline" });
  assert.equal((await keepEpisode(db.sb, { show_id: SHOW, number: 1, state: "outline" })).number, 5);
  // anything else the database refuses is passed on at once
  let tries = 0; const bad: any = { from: () => { const q: any = { select: () => q, eq: () => q, order: async () => ({ data: [], error: null }), insert: () => { tries++; return { select: () => ({ maybeSingle: async () => ({ data: null, error: { code: "23514", message: "check" } }) }) }; } }; return q; } };
  await assert.rejects(keepEpisode(bad, { show_id: SHOW, number: 1 }), (e: any) => e.code === "23514"); assert.equal(tries, 1);
});
test("a colour a look says is not there is never asked for", async () => {
  const { screenplayCraftFaults } = await import("../src/studio-anime-screenplay.js");
  const sp: any = { ...SP(30), cast: [{ id: "m1", label: "the acrobat", look: "Black hair, a blue stripe." }] }, off = (describe: string) => screenplayCraftFaults(sp, 30, [{ id: "m1", name: "N", describe, fan: "N" } as any]).filter((f) => /leaves out/.test(f));
  assert.deepEqual(off("short messy black hair with no grey, a blue stripe"), []); assert.deepEqual(off("black hair without any red or gold, not green, blue stripe"), []);
  assert.match(off("black hair with no grey, red gloves")[0], /leaves out red:/); assert.match(off("no mask, grey hair")[0], /leaves out grey/);
});

test("a film of its own: told as cut shots, drawn not lit, colour by place, no second stand-off; a film that follows a clip is told exactly what it was (Dec 27 2026)", async () => {
  const { SCREENPLAY_WRITER, SCREENPLAY_CRAFT, screenplayArt } = await import("../src/studio-anime-screenplay.js");
  const ask = (seconds: number, x: any = {}) => SCREENPLAY_WRITER({ seconds, shape: "wide" as any, mode: "action", language: "en", genre: "Shonen action", ...x });
  const own = ask(180), clip = ask(180, { follow: true });
  assert.match(own, /every beat you write is ONE SHOT/); assert.doesNotMatch(own, /pieces of about 10 seconds|CONTINUOUS camera/);
  assert.match(own, /DRAWN, NOT LIT/); assert.match(own, /COLOUR TELLS WHO AND WHERE/); assert.match(own, /THE FIGHT IS AN IDEA/); assert.match(own, /In an action film nobody is shown talking/);
  assert.match(own, /acts of about 45 seconds/); assert.match(own, /real action \(blows, a chase\) under way within the first 10/);
  // the long shot after a burst is one big move, never two people squaring off (the owner on the castle fight: "they just do nothing")
  assert.match(own, /BURSTS, THEN ONE BIG MOVE/); assert.match(own, /NO beat is about people facing each other/); assert.match(own, /two long ones never follow each other/); assert.doesNotMatch(clip, /ONE BIG MOVE|NO beat is about people/);
  // (Dec 27 2026: "Seeing the broken blade, the vampire charges" put the swordsman's sword in the vampire's hand; and a
  // Japanese line takes about 2 s to say, longer than a quick beat)
  assert.match(own, /WHOSE WEAPON: [^\n]*never names the other one's weapon/); assert.doesNotMatch(clip, /WHOSE WEAPON|TALK HAS ITS OWN TIME/);
  { const w = (mode: "action" | "acted" | "narrated", follow = false) => SCREENPLAY_WRITER({ seconds: 60, shape: "wide", mode, language: "ja", genre: "x", follow });
    assert.match(w("acted"), /TALK HAS ITS OWN TIME: a beat with a line lasts as long as the line takes/); for (const m of ["action", "narrated"] as const) assert.doesNotMatch(w(m), /TALK HAS ITS OWN TIME/); assert.doesNotMatch(w("acted", true), /TALK HAS ITS OWN TIME|WHOSE WEAPON/); }
  // a quiet film keeps its looks and its light
  assert.match(own, /WHEN THE TONE IS DRAMA below replaces THE CRAFT, THE FIGHT IS AN IDEA, THE RHYTHM, DRAWN NOT LIT and INTENSITY/); assert.match(clip, /below replaces THE CRAFT, THE RHYTHM and INTENSITY/);
  // the opening of a short film is the writer's (owner, Dec 21 2026)
  assert.doesNotMatch(ask(45), /under way within|acts of about/); assert.match(ask(45), /The film may open on a stand-off/);
  assert.doesNotMatch(ask(45, { mode: "acted" }), /In an action film nobody is shown talking/);
  for (const t of [/DRAWN, NOT LIT/, /COLOUR TELLS/, /ONE SHOT, and/, /THE FIGHT IS AN IDEA/, /In an action film nobody is shown talking/]) assert.doesNotMatch(clip, t);
  assert.match(clip, /prefer CONTINUOUS camera moves/); assert.match(clip, /in pieces of about 10 seconds, each piece continuing/);
  // the house look says how things are drawn before MOTION:, whole within what a take is told (720 characters)
  const look = SCREENPLAY_CRAFT.split(" MOTION:")[0];
  assert.ok(look.length <= 720 && look.length < SCREENPLAY_CRAFT.length, String(look.length)); assert.match(look, /No glow, bloom, haze/); assert.doesNotMatch(SCREENPLAY_CRAFT, /edge light|rim light/);
  assert.ok(!screenplayArt(null).startsWith("STYLE")); assert.ok(screenplayArt("STYLE: x. MOTION: y").includes("in the look described above"));
});
