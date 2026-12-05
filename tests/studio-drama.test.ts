import test from "node:test";
import assert from "node:assert/strict";
import { checkEpisode, checkInput, directEpisode, directorMessage, dramaLength, dramaPrice, DramaError, sceneCount, scenePrompt, SCENE_ENDPOINT } from "../src/studio-drama.js";

const INPUT = { cast: [{ name: "Maya", describe: "26, black curly hair, red leather jacket" }, { name: "Leo", describe: "28, buzz cut, grey hoodie" }], story: "Maya finds out her fiance Leo has a second phone full of messages from her sister.", vibe: "thriller", length: 60 };

test("lengths: 30/60/90/120 offered, 60 s by default, 10 s scenes", () => {
  assert.equal(dramaLength(undefined), 60); assert.equal(dramaLength(45), 60); assert.equal(dramaLength("90"), 90);
  assert.deepEqual([30, 60, 90, 120].map((l) => sceneCount(l as any)), [3, 6, 9, 12]);
  assert.equal(SCENE_ENDPOINT, "bytedance/seedance-2.0/reference-to-video");
});

test("input: at most 4 cast, named and described or pictured, story required, vibe checked", () => {
  const ok = checkInput(INPUT);
  assert.equal(ok.cast.length, 2); assert.equal(ok.vibe, "thriller"); assert.equal(ok.length, 60);
  assert.throws(() => checkInput({ ...INPUT, story: "hi" }), (e: any) => e instanceof DramaError && e.code === "drama_story_short");
  assert.throws(() => checkInput({ ...INPUT, cast: Array.from({ length: 5 }, (_, i) => ({ name: `C${i}`, describe: "a person" })) }), (e: any) => e.code === "drama_cast_too_many");
  assert.throws(() => checkInput({ ...INPUT, cast: [{ name: "Maya", describe: "" }] }), (e: any) => e.code === "drama_cast_undescribed");
  assert.equal(checkInput({ ...INPUT, cast: [{ name: "Maya", describe: "", asset_id: "a1" }] }).cast[0].asset_id, "a1");
  assert.throws(() => checkInput({ ...INPUT, cast: [{ name: "Maya", describe: "x y z w" }, { name: "maya", describe: "a b c d" }] }), (e: any) => e.code === "drama_cast_duplicate");
  assert.equal(checkInput({ ...INPUT, vibe: "weird" }).vibe, null);
  assert.equal(checkInput({ ...INPUT, vibe: "custom", vibe_text: "Telenovela" }).vibe_text, "Telenovela");
  assert.equal(checkInput({ ...INPUT, story: "x".repeat(9000) }).story.length, 5000);
});

test("director message: scene count, cast names, hook and cliffhanger, part 2 picks up", () => {
  const m = directorMessage(checkInput(INPUT));
  assert.match(m, /exactly 6 scenes of 10 seconds \(60 seconds/); assert.match(m, /- Maya: 26, black curly hair/); assert.match(m, /Scene 6 ends on the cliffhanger/); assert.match(m, /Thriller/);
  const ep = { title: "T", logline: "", hook: "", cliffhanger: "Leo's phone lights up: 'She knows.'", scenes: [{ n: 1, title: "The phone", place: "", cast: [], shots: ["a"], lines: [], sound: "" }] };
  assert.match(directorMessage(checkInput(INPUT), ep), /episode 2 \(the next part\)[\s\S]*She knows/);
});

const raw = (n: number) => ({ title: "Second Phone", logline: "l", hook: "h", cliffhanger: "c", scenes: Array.from({ length: n }, (_, i) => ({
  title: `S${i + 1}`, place: "a dim apartment kitchen at night", cast: ["maya", "Leo", "Stranger"], shots: ["Wide two-shot of Maya and Leo", "Close-up on Maya", "Close-up on Leo", "Insert of the phone", "extra"],
  lines: [{ who: "Maya", text: "Whose phone is this, Leo?" }, { who: "Leo", text: "It's   not what you think." }, { who: "Nobody", text: "ignored" }, { who: "Maya", text: "one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty" }],
  sound: "fridge hum, a phone buzzing",
})) });

test("episode check: right number of scenes, known cast only, at most 4 shots, dialogue that fits 10 s", () => {
  const ep = checkEpisode(raw(7), checkInput(INPUT));
  assert.equal(ep.scenes.length, 6);
  assert.deepEqual(ep.scenes[0].cast, ["Maya", "Leo"]);
  assert.equal(ep.scenes[0].shots.length, 4);
  assert.deepEqual(ep.scenes[0].lines.map((l) => l.who), ["Maya", "Leo"]); // the unknown speaker dropped, the 20-word line does not fit (26-word cap)
  assert.equal(ep.scenes[0].lines[1].text, "It's not what you think.");
  assert.throws(() => checkEpisode(raw(3), checkInput(INPUT)), (e: any) => e.code === "drama_plan_short" && e.retry === true);
});

test("scene prompt: cast as @Image refs in picture order, hard cuts, lip-synced lines, no on-screen text", () => {
  const ep = checkEpisode(raw(6), checkInput(INPUT));
  const p = scenePrompt(ep.scenes[0], [{ name: "Maya", describe: "red leather jacket" }, { name: "Leo", describe: "grey hoodie" }], { vibe: "thriller" });
  assert.match(p, /@Image1 is Maya \(red leather jacket\)\. @Image2 is Leo/);
  assert.match(p, /Shot 1: Wide two-shot of Maya @Image1 and Leo @Image2 Hard cut\. Shot 2/);
  assert.match(p, /Maya @Image1 says "Whose phone is this, Leo\?"/);
  assert.match(p, /9:16/); assert.match(p, /no subtitles/); assert.match(p, /Dark, tense/);
  assert.match(scenePrompt({ ...ep.scenes[0], lines: [] }, []), /No dialogue/);
});

test("price: 60 s at the 50 % floor ~1,400 credits; more scenes cost more; described cast adds pictures", () => {
  const p60 = dramaPrice(60, 0), p30 = dramaPrice(30, 0), p120 = dramaPrice(120, 2);
  assert.ok(p60.credits >= 1300 && p60.credits <= 1400, String(p60.credits));
  assert.ok(p30.credits < p60.credits && p60.credits < p120.credits);
  assert.equal(p60.credits % 5, 0);
  assert.ok(dramaPrice(60, 2).credits > p60.credits);
});

test("director call: JSON schema output, retries a 529, refuses cleanly, checks the episode", async () => {
  let calls = 0, sent: any = null;
  const ok = async (_u: any, init: any) => { calls++; sent = JSON.parse(init.body); if (calls === 1) return new Response("busy", { status: 529 });
    return new Response(JSON.stringify({ model: "claude-opus-5-5", usage: {}, content: [{ type: "text", text: JSON.stringify(raw(6)) }] }), { status: 200 }); };
  const ep = await directEpisode({ env: { ANTHROPIC_API_KEY: "k" }, fetch: ok as any }, checkInput(INPUT));
  assert.equal(calls, 2); assert.equal(ep.scenes.length, 6); assert.equal(sent.output_config.format.type, "json_schema");
  const refuse = async () => new Response(JSON.stringify({ stop_reason: "refusal", content: [] }), { status: 200 });
  await assert.rejects(directEpisode({ env: { ANTHROPIC_API_KEY: "k" }, fetch: refuse as any }, checkInput(INPUT)), (e: any) => e.code === "drama_refused");
  await assert.rejects(directEpisode({ env: {} }, checkInput(INPUT)), (e: any) => e.code === "drama_unavailable");
});
