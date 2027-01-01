import test from "node:test";
import assert from "node:assert/strict";
import { COLD_READER, EPISODE_WRITER, coldRead, forgetEpisodes, outlineFrom, readNotes, readPasses, readRank, screenOnly, writeEpisode } from "../src/studio-anime-episode.js";
import { applySave } from "../src/studio-studios.js";
import { editorLimits, ANIME_EDIT } from "../src/studios-open.js";
import { exportTimeoutMs } from "../src/studios-export.js";
import { fromUpload, applyAll } from "../src/composition.js";

const SHOW = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ENV = { STUDIO_ANIME_ENABLED: "true", STUDIO_ANIME_STORY_CHECK: "off", HIGGSFIELD_API_KEY: "h", ANTHROPIC_API_KEY: "a" };
const show: any = { id: SHOW, user_id: "u1", name: "Lantern Courier", look: "anime", cast: [{ id: "m1", name: "Sora Ito", describe: "courier", asset_id: "x" }, { id: "m2", name: "Mika Tan", describe: "cook", asset_id: "y" }],
  bible: { logline: "A courier fights lantern spirits.", world: "A harbour city.", rules: ["Spirits fear running water"], tone: "", relationships: "", places: [], running_gags: [], banned: [], characters: [],
    anime: { genre: "shonen_action", idea: "i", arc: ["He loses a package", "He wins it back"], places: [{ id: "p1", name: "Mika's ramen street", describe: "wet street", layout: "x" }, { id: "p2", name: "The harbour gate", describe: "stone arch", layout: "y" }], proposed: [] } } };
const shot = (seconds: number, kind = "motion", extra: any = {}) => ({ seconds, kind, camera: "mid", cast: ["Sora Ito"], action: "Sora runs through the rain", narration: "I was late again.", line: null, impact: false, ...extra });
// 182 s (a 10 s still is cut to 8): 140 s motion (77 %), 42 s still
const OUT = { title: "The Stolen Lantern", logline: "Sora loses a package to a spirit.", previously: "", cliffhanger: "The harbour goes dark.",
  scenes: [{ place: "Mika's ramen street", summary: "Ramen, then the theft", shots: [shot(10, "still", { camera: "wide" }), ...Array.from({ length: 9 }, () => shot(8)), shot(6, "still"), shot(3, "motion", { line: { who: "Mika Tan", text: "Run, Sora!", how: "urgent shout" } })] },
    { place: "the harbour gate", summary: "The chase", shots: [...Array.from({ length: 9 }, () => shot(7)), shot(2, "motion", { impact: true }), shot(7, "still"), shot(7, "still"), shot(7, "still"), shot(7, "still")] }] };

test("outline: places and people become their ids; the total matches the length; every shot filmed", () => {
  const o = outlineFrom(OUT, show, 3);
  assert.equal(o.seconds, 184);
  assert.equal(o.seconds, o.motion_seconds, "fully animated: a shot written as a still is filmed anyway");
  assert.ok(o.scenes.flatMap((s) => s.shots).every((x) => x.kind === "motion"));
  assert.deepEqual(o.scenes.map((s) => s.place_id), ["p1", "p2"]);
  assert.deepEqual(o.scenes[0].shots[0].cast, ["m1"]);
  assert.deepEqual(o.scenes[0].shots.at(-1)!.line, { who: "m2", text: "Run, Sora!", how: "urgent shout" }, "the delivery note is kept");
  assert.equal(o.scenes[1].shots[9].impact, true);
  assert.throws(() => outlineFrom({ ...OUT, scenes: [{ ...OUT.scenes[0], place: "the moon" }] }, show, 3), /unknown place/);
  assert.throws(() => outlineFrom({ ...OUT, scenes: OUT.scenes.slice(0, 1) }, show, 3), /add up to/);
  assert.throws(() => outlineFrom({ ...OUT, title: "Goku returns" }, show, 3), /rating/);
});

// SEKAI v3 (Dec 20 2026): writeEpisode writes every new film as a screenplay (tests/studio-anime-v3.test.ts). The
// storyboard writer of shots below stays for films written before v3 and is tested as a function.
const beats = (n: number, len: number) => Array.from({ length: n }, (_v, i) => ({ from: i * len, to: (i + 1) * len, camera: "races alongside", what: "the white-haired courier sprints through the rain", sound: "rain", hit: false, line: null }));
const SCREENPLAY = (total: number, len = 3) => ({ title: "The Stolen Lantern", logline: "A courier chases a lantern thief.", plot: { setup: "a", development: "b", turn: "c", payoff: "d" }, premise: "a white-haired courier chases a lantern thief across a harbour city",
  world: "a wet harbour street at night, lantern light", cast: [{ id: "m1", label: "the white-haired courier", look: "lean, white hair, yellow jacket" }], beats: beats(Math.round(total / len), len) });

test("episode writer: refuses Starter and lengths that are not offered (10 minutes came off) before any model call; asks again once when the beats do not add up; keeps the row", async () => {
  forgetEpisodes();
  const calls: any[] = [], inserted: any[] = [];
  let n = 0, staged = 0;
  const fetch = async (_u: string, init: any) => { const b = JSON.parse(init.body);
    // (the finished script is read once more for shots nobody could stage: studio-anime-staging.ts)
    if (/api\.anthropic\.com/.test(String(_u))) { staged++; return new Response(JSON.stringify({ model: b.model, usage: {}, stop_reason: "end_turn", content: [{ type: "text", text: '{"fixes":[]}' }] }), { status: 200 }); }
    calls.push(b); const body = n++ === 0 ? SCREENPLAY(150) : SCREENPLAY(180); return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(body) } }], usage: { cost: 0.05 } }), { status: 200 }); };
  const sb: any = { from: () => { const q: any = { select: () => q, eq: () => q, neq: () => q, order: async () => ({ data: [], error: null }), insert: (v: any) => { inserted.push(v); return { select: () => ({ maybeSingle: async () => ({ data: { id: "e1", ...v }, error: null }) }) }; } }; return q; } };
  const d = { env: { ...ENV, FAL_KEY: "f" }, fetch: fetch as any, log: () => undefined };
  await assert.rejects(writeEpisode(sb, d, "u1", show, "starter", { mode: "narrated", minutes: 3 }, 0.01609), /Starter makes shorts/);
  await assert.rejects(writeEpisode(sb, d, "u1", show, "creator", { mode: "narrated", minutes: 4 }, 0.01609), /3 or 5 minutes/);
  await assert.rejects(writeEpisode(sb, d, "u1", show, "creator", { mode: "narrated", minutes: 10 }, 0.01609), /3 or 5 minutes/);
  assert.equal(calls.length, 0);
  const ep = await writeEpisode(sb, d, "u1", show, "creator", { mode: "narrated", minutes: 3 }, 0.01609);
  assert.equal(calls.length, 2, "one ask again after beats that did not add up");
  assert.equal(staged, 1, "the kept script, and only it, is read once for its staging");
  assert.match(calls[1].messages[1].content, /not usable: the beats end at 150 s, not 180 s/);
  assert.match(calls[0].messages[0].content, /EXACTLY 180 seconds/);
  assert.deepEqual([ep.number, ep.state, ep.credits_quoted, inserted[0].outline.seconds, inserted[0].kind, inserted[0].aspect, inserted[0].language, inserted[0].outline.scenes.length, inserted[0].outline.screenplay.beats.length], [1, "outline", 1377, 180, "episode", "16:9", "en", 0, 60]);
  // the shot-table writer kept for films written before v3
  const w = EPISODE_WRITER("Shonen action", "narrated", 3);
  assert.match(w, /FULLY ANIMATED/); assert.match(w, /Never a still/); assert.match(w, /NARRATED/); assert.match(w, /SAY-SEE CONTRACT/); assert.match(w, /VOICES ON THE ACTION/);
  assert.match(w, /EARTH PHYSICS, always/); assert.match(w, /STAGING: write each shot's FIRST instant first/); assert.match(w, /has `how`: a short acting note/); assert.match(w, /keep their whole outfit/); assert.match(w, /SIZE MEASURED AGAINST A PERSON/); assert.match(w, /never give it another size/); assert.match(w, /THE PLOT FIRST/); assert.match(w, /avant-title cold open/); assert.match(w, /PLAIN STORY/); assert.match(w, /FILMABLE/);
  assert.match(EPISODE_WRITER("Isekai", "acted", 5), /ACTED.*300 seconds|300 seconds[\s\S]*ACTED/);
});

test("editing room: Anime projects take 15 minutes and 200 files; every other project keeps 10 and 40", () => {
  assert.deepEqual(editorLimits(ANIME_EDIT), { seconds: 900, files: 200 });
  assert.deepEqual(editorLimits("studios-1"), { seconds: 600, files: 40 });
  assert.deepEqual(editorLimits(null), { seconds: 600, files: 40 });
  let d = fromUpload({ key: "k", seconds: 300, width: 1920, height: 1080, fps: 24, has_audio: true });
  for (let i = 2; i <= 3; i++) d = { ...d, media: { ...d.media, [`m${i}`]: { key: `k${i}`, seconds: 300, width: 1920, height: 1080, fps: 24, has_audio: true } as any } };
  const twelve = [{ op: "add_video", media: "m2" }, { op: "add_video", media: "m3", out: 120 }] as any;
  assert.throws(() => applySave(d, twelve), /at most 10 minutes/);
  assert.equal(Math.round(applyAll(applySave(d, twelve, editorLimits(ANIME_EDIT)), []).tracks.length > 0 ? 1 : 0), 1, "a 12-minute Anime episode saves");
});

test("export: the time limit grows with the video (a 15-minute episode is not stopped at 15 minutes)", () => {
  assert.equal(exportTimeoutMs(30), 15 * 60_000);
  assert.equal(exportTimeoutMs(600), 25 * 60_000);
  assert.equal(exportTimeoutMs(900), 37.5 * 60_000);
});

const SHORT_OUT = { title: "Take Back the Light", logline: "Sora wants his lantern back.", previously: "", cliffhanger: "Mika hands it back, laughing.", hook: "A lantern flies off.",
  scenes: [{ place: "Mika's ramen street", summary: "The chase", shots: Array.from({ length: 5 }, () => shot(3)) }] };
const reply = (body: any) => new Response(JSON.stringify({ model: "m", stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(body) }], usage: {} }), { status: 200 });
const GOOD_READ = { who_and_want: "A courier wants to get his parcel through.", how_it_ends: "He gets it through.", unexplained: [], confusing: [], unfilmable: [], continuity: [], on_face: false, complete: true, payoff_shown: true, score: 8 };
const BAD_READ = { who_and_want: "Unclear.", how_it_ends: "A question.", unexplained: ["marks", "Wickstep"], confusing: ["Shot 4: why does she launch?", "Shot 12: turn what?"], unfilmable: ["six tiny windows"], complete: false, score: 4 };

test("cold read (storyboards of shots, before v3): the reader gets the screen only; its notes; which read is kept", async () => {
  const reads: any[] = [];
  const fetch = async (_u: string, init: any) => { reads.push(JSON.parse(init.body)); return reply(BAD_READ); };
  const o = outlineFrom({ ...SHORT_OUT, plot: { setup: "a", development: "b", turn: "c", payoff: "d" } }, show, 0, { kind: "short", seconds: 15 });
  const r = await coldRead({ env: ENV, fetch: fetch as any, log: () => undefined }, o, show, "short", "u1");
  assert.equal(r!.score, 4);
  assert.match(reads[0].system, /first-time viewer/); assert.match(reads[0].system, /`fact_breaks`/);
  assert.match(reads[0].messages[0].content, /^Shot 1 \(3 s\): /); assert.doesNotMatch(reads[0].messages[0].content, /logline|Sora wants his lantern back/i, "the reader gets the screen and the subtitles only");
  const notes = readNotes(BAD_READ as any);
  assert.match(notes, /Never shown or explained: marks; Wickstep/); assert.match(notes, /NOT a complete story/);
  assert.match(COLD_READER("short"), /`payoff_shown`/);
  const w = EPISODE_WRITER("Shonen action", "acted", 0, { kind: "short", seconds: 15 });
  assert.match(w, /ki-sho-ten-ketsu/); assert.match(w, /COMPLETE story/); assert.match(w, /STANDS ALONE/);
  assert.equal(readPasses(GOOD_READ), true); assert.equal(readPasses(BAD_READ), false);
  assert.equal(readPasses({ ...GOOD_READ, score: 6.5 }), false, "under 7 is written again");
  assert.equal(readPasses({ ...GOOD_READ, complete: false }), false, "not a whole story is written again");
  assert.equal(readPasses({ ...GOOD_READ, payoff_shown: false }), false, "an ending that is not its own big shot is written again (live re-test 3)");
  assert.equal(readPasses({ ...GOOD_READ, on_face: true }), false, "something painted on a face is written again (live re-test 5)");
  assert.equal(readPasses({ ...GOOD_READ, continuity: ["Shot 9: the lamp", "Shot 12: he stands"] }), true, "continuity notes alone do not fail a read (the reader is noisy); they go with a rewrite");
  assert.match(w, /CONTINUITY: once something changes/); assert.match(w, /SCREEN DIRECTION/); assert.match(w, /Never put anything ON a face/);
  assert.match(w, /THE PAYOFF SHOT/);
  assert.match(w, /STORY FACTS: every shot lists in `holds`/); assert.match(w, /SPACE BUDGET/); assert.match(w, /never a pose, a grip, which hand or arm/);
  assert.match(w, /PROPS THE PICTURE ENGINE CAN HOLD: every prop is an everyday object in its everyday shape[\s\S]*must NEVER depend on a prop's unusual shape, thickness or exact size/);
  assert.match(w, /never by where the camera sees them \(no far, near, left, right, behind, in front/);
  assert.match(w, /EVERYONE VISIBLE in the frame[\s\S]*a wide shot of a place shows everyone who is there/);
  assert.equal(readPasses({ ...GOOD_READ, fact_breaks: ["Shots 3-6: a full stride, a skid and a long step add up past the circle"] }), false, "a story fact the shots break is written again");
  assert.ok(readRank({ ...GOOD_READ, score: 7, fact_breaks: [] }) > readRank({ ...GOOD_READ, score: 8.5, fact_breaks: ["Shot 4: out of the circle"] }), "a read with no broken fact beats a higher score with one");
  assert.ok(readRank(GOOD_READ) > readRank({ ...BAD_READ, fact_breaks: [] } as any), "a passing read beats a failing one");
});

test("story facts: kept on each shot (at most three) and shown to the reader beside the action", () => {
  const out = { ...SHORT_OUT, plot: { setup: "a", development: "b", turn: "c", payoff: "d" }, props: [],
    scenes: [{ ...SHORT_OUT.scenes[0], shots: [{ ...shot(3), holds: ["Sora is inside the circle", " ", "the lantern is lit", "x", "y"] }, ...SHORT_OUT.scenes[0].shots.slice(1)] }] };
  const o = outlineFrom(out, show, 0, { kind: "short", seconds: 15 });
  assert.deepEqual(o.scenes[0].shots[0].holds, ["Sora is inside the circle", "the lantern is lit", "x"]);
  assert.deepEqual(o.scenes[0].shots[1].holds, [], "a shot without facts");
  assert.match(screenOnly(o, show), /^Shot 1 \(3 s\): .*\[stays true: Sora is inside the circle; the lantern is lit; x\]/);
});

test("a long shot action is kept whole up to 600 characters and otherwise cut at a sentence (re-test 8, Dec 16 2026)", async () => {
  const { actionWords, ACTION_MAX } = await import("../src/studio-anime-episode.js");
  const live = "Tavi Rill sits facing screen-right with his legs extended and the Left mailbag and Right mailbag under his arms as the Third mailbag descends from upper screen-right. The Third mailbag thumps across his lap and folds him backward onto the paving, head screen-left and boots screen-right; the camera pushes into a high full-body view for the final two seconds as he lies flattened between the Left mailbag and the Right mailbag.";
  assert.ok(live.length > 400 && live.length < ACTION_MAX);
  assert.equal(actionWords(live), live);
  const long = live + " " + "He blinks up at the grey sky while rain beads on the red canvas of all three bags and the lamp above him flickers twice. ".repeat(3);
  const cut = actionWords(long);
  assert.ok(cut.length <= ACTION_MAX && cut.endsWith("."), cut.slice(-40));
  assert.ok(!/ \w{1,3}$/.test(cut));
  const runOn = "word ".repeat(200);
  assert.ok(actionWords(runOn).length <= ACTION_MAX && actionWords(runOn).endsWith("word."));
});

