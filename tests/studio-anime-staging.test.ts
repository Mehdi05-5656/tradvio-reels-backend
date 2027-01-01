import test from "node:test"; import assert from "node:assert/strict";
import { mendStaging, stagingFixes, stagingAsk, STAGING_READER } from "../src/studio-anime-staging.js";
const sp = (): any => ({ places: [{ id: "yard", look: "a stone yard" }], cast: [{ label: "the silver-haired swordswoman" }, { label: "the horned bronze brute" }], beats: [
  { from: 0, to: 2, place: "yard", camera: "wide", what: "The silver-haired swordswoman braces while the horned bronze brute lifts his club.", sound: "", hit: false },
  { from: 2, to: 4, place: "yard", camera: "tracking behind the swordswoman", what: "The silver-haired swordswoman leaps through the gate just as the horned bronze brute smashes in behind her.", sound: "boom", hit: true, soft: "She leaps.", line: { who: "x", text: "Run!" } },
  { from: 4, to: 6, place: "yard", camera: "low", what: "The silver-haired swordswoman crouches on screen RIGHT, the horned bronze brute on screen LEFT.", sound: "", hit: false } ] });
const good = { shot: 2, kind: "camera_cannot_see", sure: 4, why: "He is behind the camera.", camera: "from inside, looking back out at the gate", what: "The silver-haired swordswoman leaps through the gate toward the camera just as the horned bronze brute smashes in behind her." };
const answer = (fixes: any[]) => (async () => new Response(JSON.stringify({ model: "claude-opus-5-5", usage: {}, stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify({ fixes }) }] }))) as any;
const deps = (fetch: any, env = {}): any => ({ fetch, env: { ANTHROPIC_API_KEY: "test", ...env }, log: () => {}, sleep: async () => {} });

test("only the shot that cannot be staged is written again; its time, sound, blow and line stay", async () => {
  const a = sp(), was = sp(); await mendStaging(deps(answer([good])), a, "u");
  assert.equal(a.beats[1].camera, good.camera); assert.equal(a.beats[1].what, good.what); assert.equal(a.beats[1].soft, undefined);
  for (const k of ["from", "to", "place", "sound", "hit", "line"]) assert.deepEqual(a.beats[1][k], was.beats[1][k]);
  assert.deepEqual([a.beats[0], a.beats[2]], [was.beats[0], was.beats[2]]);
});
test("a fix that is unsure, loses or adds someone, grows too long or names no shot is dropped", () => {
  const none = (x: any) => assert.deepEqual(stagingFixes(sp(), { fixes: [{ ...good, ...x }] }), []);
  none({ sure: 2 }); none({ shot: 9 }); none({ what: "The silver-haired swordswoman leaps through the gate toward the camera." }); none({ what: good.what + " Dust.".repeat(40) }); none({ camera: "" });
  assert.equal(stagingFixes(sp(), { fixes: [good, good] }).length, 1); assert.deepEqual(stagingFixes(sp(), null), []);
});
test("the script is used as it is when the read fails, answers nonsense or is switched off", async () => {
  for (const d of [deps(async () => new Response("no", { status: 500 })), deps(answer("x" as any)), deps(answer([good]), { ANIME_STAGING: "off" })]) { const a = sp(); assert.deepEqual(await mendStaging(d, a, "u"), []); assert.deepEqual(a, sp()); }
});
test("the reader is given every shot with its camera, and told to leave the rest alone", () => {
  assert.match(stagingAsk(sp()), /2 \(2-4 s, yard\) CAMERA: tracking behind the swordswoman \|/); assert.match(STAGING_READER, /an empty list is a good answer/);
});
