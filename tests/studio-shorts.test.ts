import test from "node:test";
import assert from "node:assert/strict";
import { SHORTS_FORMATS, formatOf, shotRange, LABEL_NOTE } from "../src/shorts-formats.js";
import { ENGINES, ShortsError, askModel, cameraClockStart, cameraOverlayAss, characterPrompt, checkInput, checkPlan, engineRequest, fastOffered, forgetScreens, quickScreen, screenIdea, shortsConfig, shortsCredits, shortsUsd, speechVerdict, verdictOf, videoPrompt, writerMessage } from "../src/studio-shorts.js";
import { DramaError } from "../src/studio-drama.js";

// one credit earns $0.0160886 on the cheapest plan (Studio yearly): the floor every price is built on
const FLOOR = 0.0160886;
const fmt = (id: string) => formatOf(id)!;
const PLAN = { title: "Snow day", caption: "A snowball with a surprise.", shots: ["Wide shot: a giant snowball rolls toward a fox cub in a red scarf.", "Close-up: the fox cub in the red scarf turns, eyes wide.", "Low angle: a penguin in a green hat points at a sled.", "Wide shot: the snowball bursts into a snowman."], sound: "playful music", lyrics: "", night: false, place: "" };

test("formats: six, each with lengths that suit it, our own names, and a posting note", () => {
  assert.deepEqual(SHORTS_FORMATS.map((f) => f.id), ["animated_story", "sing_along", "anime", "security_camera", "doorbell_camera", "animal_moment"]);
  for (const f of SHORTS_FORMATS) {
    assert.ok(f.lengths.length >= 2 && f.lengths.every((s) => s >= 5 && s <= 30), `${f.id}: fixed lengths, never a free slider`);
    assert.ok(!/gta|ring|iphone|youtube|tiktok/i.test(`${f.name} ${f.line}`), `${f.id}: no other company's name`);
    assert.ok(LABEL_NOTE[f.label].length > 20 && f.ideas.length === 3 && f.recipe.length > 80);
    assert.equal(f.kind === "camera", !f.characters, "saved characters only in animated formats");
  }
  assert.deepEqual([fmt("security_camera").overlay, fmt("doorbell_camera").overlay, fmt("animal_moment").overlay], ["cctv", "doorbell", null]);
  assert.deepEqual([fmt("animated_story").label, fmt("sing_along").label, fmt("security_camera").label], ["none", "ai_song", "ai"]);
  assert.deepEqual([shotRange(fmt("animated_story"), 15), shotRange(fmt("animated_story"), 10), shotRange(fmt("sing_along"), 15)], [[4, 5], [3, 4], [1, 1]]);
});

test("price: Wan 3.0 at $0.05 a second plus the text models, at the 50 % floor; a Starter month makes 18 or 10", () => {
  assert.equal(shortsUsd(8), 0.43); assert.equal(shortsUsd(10), 0.53); assert.equal(shortsUsd(15), 0.78); assert.equal(shortsUsd(15, { newCharacter: true }), 0.81);
  assert.deepEqual([8, 10, 15].map((s) => shortsCredits(s, FLOOR)), [54, 66, 97]);
  assert.deepEqual([Math.floor(1000 / shortsCredits(8, FLOOR)), Math.floor(1000 / shortsCredits(15, FLOOR))], [18, 10]);
  for (const s of [8, 10, 15]) assert.ok(1 - shortsUsd(s) / (shortsCredits(s, FLOOR) * FLOOR) >= 0.5, `${s} s keeps the margin floor`);
  assert.equal(ENGINES.standard.name, "Wan 3.0"); assert.equal(ENGINES.fast.name, "Veo 3.1 Lite");
});

test("input: a format and a line are enough; lengths snap to the format's own; refusals say what to do", () => {
  const i = checkInput({ format: "animated_story", idea: "  A fox cub   builds a snowman  ", seconds: 999 });
  assert.deepEqual(i, { format: "animated_story", idea: "A fox cub builds a snowman", seconds: 15, speed: "standard", character: null });
  assert.equal(checkInput({ format: "security_camera", idea: "A raccoon finds the trampoline", seconds: 10 }).seconds, 10);
  assert.throws(() => checkInput({ format: "gta", idea: "a car chase somewhere" }), (e: any) => e.code === "shorts_format_unknown");
  assert.throws(() => checkInput({ format: "anime", idea: "hi" }), (e: any) => e.code === "shorts_idea_short" && /Give me an idea/.test(e.message));
  assert.throws(() => checkInput({ format: "security_camera", idea: "A raccoon finds the trampoline", character: { describe: "a small teal robot with one antenna" } }), (e: any) => e.code === "shorts_character_unfit");
  assert.throws(() => checkInput({ format: "animated_story", idea: "A robot bakes a cake", character: { describe: "robot" } }), (e: any) => e.code === "shorts_character_short");
  const c = checkInput({ format: "animated_story", idea: "A robot bakes a cake", character: { describe: "a small round teal robot with one orange antenna", asset_id: "0b9d3c1e-1111-4222-8333-444455556666" } });
  assert.deepEqual(c.character, { describe: "a small round teal robot with one orange antenna", asset_id: null }, "an uploaded picture is not taken yet");
  assert.ok(new ShortsError("x", "y") instanceof DramaError, "the Studio's routes already answer it with its own words");
});

test("fast engine: only Sing-along at 8 s without a saved character; anywhere else the person gets the standard engine", () => {
  assert.equal(checkInput({ format: "sing_along", idea: "A duckling jumps in puddles", seconds: 8, speed: "fast" }).speed, "fast");
  assert.equal(checkInput({ format: "sing_along", idea: "A duckling jumps in puddles", seconds: 15, speed: "fast" }).speed, "standard");
  assert.equal(checkInput({ format: "sing_along", idea: "A duckling jumps in puddles", seconds: 8, speed: "fast", character: { describe: "a yellow duckling in blue rain boots" } }).speed, "standard");
  assert.equal(checkInput({ format: "security_camera", idea: "A raccoon finds the trampoline", seconds: 8, speed: "fast" }).speed, "standard");
  assert.equal(fastOffered(fmt("sing_along"), 8, false), true); assert.equal(fastOffered(fmt("animated_story"), 8, false), false);
});

test("next episode: the saved character is inherited as it is, never re-described", () => {
  const kept = { describe: "a small round teal robot with one orange antenna", asset_id: null };
  const i = checkInput({ format: "animated_story", idea: "The robot learns to skate", character: { describe: "a completely different purple dragon" } }, kept);
  assert.deepEqual(i.character, kept);
  assert.throws(() => checkInput({ format: "doorbell_camera", idea: "A moose rings the bell" }, kept), (e: any) => e.code === "shorts_character_unfit");
});

test("instant screen: other people's characters and brands, harm, and children in footage formats; harmless look-alikes pass", () => {
  const story = fmt("animated_story"), cam = fmt("security_camera"), animal = fmt("animal_moment");
  assert.match(quickScreen(story, "Bluey goes to the beach")!, /belongs to someone else/);
  assert.match(quickScreen(story, "a spider-man costume party")!, /belongs to someone else/);
  assert.match(quickScreen(cam, "A burglar climbs the fence")!, /safe for every audience/);
  assert.match(quickScreen(cam, "A little girl waves at the camera")!, /never shows children/);
  assert.equal(quickScreen(story, "A little girl in a yellow raincoat flies a kite"), null, "cartoon children are fine in animated formats");
  for (const ok of ["A baby elephant slides down a muddy bank", "A kid goat climbs onto a sleeping dog", "A frozen lake at dawn in the Amazon", "A shooting star lands in the bath like a bath bomb", "A marionette show for the ducks"])
    assert.equal(quickScreen(animal, ok), null, ok);
});

test("screen: the instant rules cost nothing; the model's refusal reaches the person in its own words; the same idea is asked once", async () => {
  forgetScreens();
  let asked = 0, answer: any = { ok: true, reason: "" };
  const fetchFake: any = async (_u: string, init: any) => { asked++; const b = JSON.parse(init.body); assert.equal(b.model, "claude-haiku-5-5"); assert.match(b.messages[0].content, /Format: Animated story \(clearly animated\)/);
    return new Response(JSON.stringify({ model: b.model, usage: { input_tokens: 300, output_tokens: 20 }, content: [{ type: "text", text: JSON.stringify(answer) }] }), { status: 200 }); };
  const d = { env: { ANTHROPIC_API_KEY: "k" }, fetch: fetchFake, sleep: async () => undefined };
  await assert.rejects(screenIdea(d, checkInput({ format: "animated_story", idea: "Pikachu learns to surf" }), "u1"), (e: any) => e.code === "shorts_idea_refused" && e.status === 422);
  assert.equal(asked, 0);
  const good = checkInput({ format: "animated_story", idea: "A fox cub builds a snowman" });
  await screenIdea(d, good, "u1"); await screenIdea(d, { ...good, seconds: 10 }, "u1");
  assert.equal(asked, 1, "re-pricing another length does not screen again");
  answer = { ok: false, reason: "That is a real singer. Use an invented character instead." };
  const bad = checkInput({ format: "animated_story", idea: "A famous pop star sings to a whale" });
  await assert.rejects(screenIdea(d, bad, "u1"), (e: any) => e.message === "That is a real singer. Use an invented character instead.");
  await assert.rejects(screenIdea(d, bad, "u1"), (e: any) => e.code === "shorts_idea_refused"); assert.equal(asked, 2, "a refusal is remembered too");
  await assert.rejects(screenIdea({ env: {} }, checkInput({ format: "anime", idea: "A courier outruns a storm" }), "u1"), (e: any) => e.code === "shorts_unavailable");
});

test("writer: told the recipe, the shot count and the no-names rule; its answer is checked", () => {
  const i = checkInput({ format: "animated_story", idea: "A fox cub builds a snowman", character: { describe: "a small orange fox cub in a red scarf" } });
  const m = writerMessage(i, ["Snow day"]);
  assert.match(m, /4 to 5 shots with hard cuts/); assert.match(m, /Nobody speaks or sings/); assert.match(m, /saved character .*a small orange fox cub in a red scarf/); assert.match(m, /must not repeat: Snow day/);
  assert.match(writerMessage(checkInput({ format: "sing_along", idea: "A duckling jumps in puddles" })), /Exactly one shot[\s\S]*two short lines/);
  assert.equal(checkPlan(PLAN, i).shots.length, 4);
  assert.throws(() => checkPlan({ ...PLAN, shots: PLAN.shots.slice(0, 2) }, i), (e: any) => e.code === "shorts_plan_short" && e.retry === true);
  assert.throws(() => checkPlan({ ...PLAN, shots: [...PLAN.shots.slice(0, 3), "Wide shot: a fox cub named Rusty cheers."] }, i), (e: any) => e.code === "shorts_plan_named");
  const song = checkInput({ format: "sing_along", idea: "A duckling jumps in puddles" });
  assert.throws(() => checkPlan({ ...PLAN, shots: ["One shot: a duckling jumps."], lyrics: "" }, song), (e: any) => e.code === "shorts_plan_songless");
  const cam = checkPlan({ ...PLAN, shots: ["A raccoon climbs onto the trampoline and bounces."], night: true, place: "back yard!" }, checkInput({ format: "security_camera", idea: "A raccoon finds the trampoline" }));
  assert.deepEqual([cam.night, cam.place, cam.lyrics], [true, "BACK YARD", ""]);
});

test("video prompt: the look, the shots as hard cuts, the character pointed at and never named, the sound rule, no text", () => {
  const i = checkInput({ format: "animated_story", idea: "A fox cub builds a snowman", character: { describe: "a small orange fox cub in a red scarf and blue mittens" } });
  const p = videoPrompt(i, PLAN, { reference: true });
  assert.match(p, /^Feature-film quality 3D animation for young children/); assert.match(p, /Vertical video\./);
  assert.match(p, /exactly the one in the reference picture: a small orange fox cub in a red scarf and blue mittens/);
  assert.match(p, /told in 4 shots with hard cuts between them\. Shot 1: Wide shot/); assert.match(p, /Nobody speaks\./); assert.match(p, /No text, no captions/);
  assert.ok(!/reference picture/.test(videoPrompt({ ...i, character: null }, PLAN)));
  assert.match(videoPrompt(i, PLAN, { reference: true, retake: true }), /not from any film, show, book, game or brand\.$/);
  const song = videoPrompt(checkInput({ format: "sing_along", idea: "A duckling jumps in puddles" }), { ...PLAN, shots: ["A duckling in blue boots jumps from puddle to puddle."], lyrics: "Splash, splash, little duck, jumping in the rain." });
  assert.match(song, /One continuous take, no cuts\./); assert.match(song, /sung by a warm, friendly voice: "Splash, splash, little duck, jumping in the rain\."/); assert.ok(!/Nobody speaks/.test(song));
  const cam = videoPrompt(checkInput({ format: "security_camera", idea: "A raccoon finds the trampoline" }), { ...PLAN, shots: ["A raccoon bounces on a trampoline."], night: true, place: "BACKYARD" });
  assert.match(cam, /the camera never moves/); assert.match(cam, /Night: black-and-white infrared night vision\./); assert.match(cam, /Completely realistic motion/); assert.ok(!/BACKYARD/.test(cam), "the place is ours to draw, never the model's");
});

test("engine request: the bodies the engine test ran; a saved character always goes to the reference mode", () => {
  const i = checkInput({ format: "animated_story", idea: "A fox cub builds a snowman" });
  assert.deepEqual(engineRequest(i, "p", null), { speed: "standard", host: "hf", endpoint: "alibaba/wan-3.0/text-to-video", usd: 0.75, body: { prompt: "p", duration: 15, resolution: "720p", aspect_ratio: "9:16", generate_audio: true } });
  const r = engineRequest(i, "p", "https://signed/c.jpg");
  assert.equal(r.endpoint, "alibaba/wan-3.0/reference-to-video"); assert.deepEqual(r.body.image_urls, ["https://signed/c.jpg"]);
  const fast = checkInput({ format: "sing_along", idea: "A duckling jumps in puddles", seconds: 8, speed: "fast" });
  assert.deepEqual(engineRequest(fast, "p", null), { speed: "fast", host: "fal", endpoint: "fal-ai/veo3.1/lite", usd: 0.4, body: { prompt: "p", duration: "8s", resolution: "720p", generate_audio: true, aspect_ratio: "9:16" } });
  assert.equal(engineRequest(fast, "p", "https://signed/c.jpg").endpoint, "alibaba/wan-3.0/reference-to-video", "the fast engine lost a saved character after a cut");
  // Doorbell camera asks the engine to think first (the camera left its fixed view on 2 of 5 takes without it); no other format does
  const door = engineRequest({ ...i, format: "doorbell_camera", seconds: 8 } as any, "p", null);
  assert.deepEqual(door.body, { prompt: "p", duration: 8, resolution: "720p", aspect_ratio: "9:16", generate_audio: true, enable_thinking: true });
  assert.equal(door.usd, 0.4, "think first changed our cost figure");
  for (const f of ["animated_story", "sing_along", "anime", "security_camera", "animal_moment"]) assert.equal("enable_thinking" in engineRequest({ ...i, format: f, seconds: 8 } as any, "p", null).body, false, `${f} was sent think first`);
  assert.match(characterPrompt(fmt("anime"), "a swordswoman with a white braid"), /2D Japanese anime[\s\S]*One character, full body[\s\S]*No text/);
});

test("camera overlay: ours, with a clock that ticks once a second", () => {
  const start = cameraClockStart(new Date(2026, 11, 9, 10, 0, 0), true);
  assert.deepEqual([start.getHours(), start.getMinutes(), start.getSeconds()], [2, 13, 52]);
  const a = cameraOverlayAss("cctv", 8, start, "BACKYARD");
  assert.match(a, /REC/); assert.match(a, /CAM 01  BACKYARD/); assert.equal((a.match(/,Clock,/g) ?? []).length, 8);
  assert.match(a, /0:00:00\.00,0:00:01\.00,Clock,,0,0,0,,\{\\an1\\pos\(60,1860\)\}12\/09\/2026  02:13:52/); assert.match(a, /02:13:59/); assert.match(a, /Space Mono/);
  const b = cameraOverlayAss("doorbell", 10, cameraClockStart(new Date(2026, 11, 9), false), "");
  assert.match(b, /● \{\\c&HFFFFFF&\} FRONT DOOR|FRONT DOOR/); assert.ok(!/REC/.test(b)); assert.match(b, /2026-12-09  14:14:18/); assert.equal((b.match(/,Clock,/g) ?? []).length, 10);
});

test("check: only what a viewer would plainly notice fails; speech is judged by what the format should carry", () => {
  assert.deepEqual(verdictOf({ format_ok: true, character_ok: true, stray_text: false, note: "" }, true), { ok: true, why: null, note: "" });
  assert.equal(verdictOf({ format_ok: false, character_ok: true, stray_text: false, note: "live action" }, false).why, "format");
  assert.equal(verdictOf({ format_ok: true, character_ok: false, stray_text: false, note: "the robot became a child" }, true).why, "character");
  assert.equal(verdictOf({ format_ok: true, character_ok: false, stray_text: false, note: "" }, false).ok, true, "no reference picture, no character verdict");
  assert.equal(verdictOf({ format_ok: true, character_ok: true, stray_text: true, note: "a name on the robot" }, true).why, "text");
  assert.equal(speechVerdict(fmt("animated_story"), "[laughs] [music]"), null);
  assert.equal(speechVerdict(fmt("animated_story"), "Huh? Oh!"), null, "a gasp or two is not speech");
  assert.equal(speechVerdict(fmt("animated_story"), "Look at that, we have to run right now")!.why, "speech");
  assert.equal(speechVerdict(fmt("animal_moment"), "no way, look at him"), null, "one quiet reaction is the format");
  assert.equal(speechVerdict(fmt("sing_along"), "Splash splash little duck jumping in the rain today"), null, "a song is not judged as speech");
});

test("config for the page: every format with the price of each length, the engines by their real names, nothing the writer is told", () => {
  const c = shortsConfig(FLOOR);
  assert.equal(c.formats.length, 6); assert.equal(c.name, "AI Shorts");
  const story = c.formats.find((f) => f.id === "animated_story")!;
  assert.deepEqual(story.prices, [{ seconds: 15, credits: 97, with_new_character: 101 }, { seconds: 10, credits: 66, with_new_character: 70 }]);
  assert.equal(c.formats.find((f) => f.id === "security_camera")!.prices[0].with_new_character, null);
  assert.deepEqual([c.engines.standard.name, c.engines.fast.name, c.engines.fast.max_seconds], ["Wan 3.0", "Veo 3.1 Lite", 8]);
  assert.ok(!JSON.stringify(c).includes("recipe") && !JSON.stringify(c).includes("Feature-film quality"));
});

test("the short checks of the cast leave room for the model's thinking", async () => {
  const { readFileSync } = await import("node:fs"), src = (f: string) => readFileSync(new URL(`../src/${f}`, import.meta.url), "utf8");
  // (Dec 20-23 2026: rooms of 120 to 600 cut one answer in two short) every askModel call here has 2,000 or more
  for (const [f, tag] of [["studio-shorts-own.ts", "shorts_pictures"], ["studio-cartoon.ts", "cartoon_voice"], ["studio-anime-fan.ts", "anime_fan_check"], ["studio-shorts.ts", "shorts_screen"]] as const) {
    const s = src(f), end = s.indexOf(`"${tag}"`), room = Number(/max_tokens: (\d+)(?![\s\S]*max_tokens: \d)/.exec(s.slice(0, end))?.[1]);
    assert.ok(room >= 2000, `${tag}: ${room}`);
  }
});
test("an answer cut off by its own thinking is asked again with more room, and the log says so", async () => {
  const asked: number[] = [], logs: string[] = [];
  const says = (stop: string, text: string) => new Response(JSON.stringify({ model: "m", stop_reason: stop, content: [{ type: "thinking", thinking: "" }, { type: "text", text }], usage: { input_tokens: 1, output_tokens: 1 } }), { status: 200 });
  const run = (answers: Response[], max_tokens: number) => { asked.length = 0; return askModel({ env: { ANTHROPIC_API_KEY: "k" }, sleep: async () => undefined, log: (m: string) => { logs.push(m); }, fetch: (async (_u: any, i: any) => { asked.push(JSON.parse(i.body).max_tokens); return answers.shift()!; }) as any }, { model: "m", max_tokens, messages: [] }, "t", null); };
  assert.deepEqual(await run([says("max_tokens", '{"ok":tr'), says("end_turn", '{"ok":true}')], 500), { ok: true });
  assert.deepEqual(asked, [500, 2000]); assert.ok(logs.some((l) => l.includes('"cut off"')));
  await run([says("max_tokens", ""), says("end_turn", "{}")], 8000); assert.deepEqual(asked, [8000, 16000]);
  await run([says("max_tokens", ""), says("end_turn", "{}")], 24000); assert.deepEqual(asked, [24000, 24000]);
  await run([says("end_turn", "not json"), says("end_turn", "{}")], 500); assert.deepEqual(asked, [500, 500]);
});
