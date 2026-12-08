import test from "node:test";
import assert from "node:assert/strict";
import { fitBody, fitTemplate, UGC_TEMPLATES } from "../src/studio-ugc-templates.js";
import { spanTimes, usableSpan } from "../src/ugc-span.js";
import { composeArgs, composeGraph } from "../src/ugc-compose.js";

const T = UGC_TEMPLATES[0], B = T.body.frames / T.fps; // 26.43 s
const both = (start: number, from = 0, to = B) => ({ ok: true as const, body_start_s: start, rate: 1, covers: { from, to }, by: "both" as const });

test("fit: lined up and whole; lined up but late or early (the video uses that part); free; free and short (the screen speeds up); too short", () => {
  const a: any = fitBody(T, { seconds: 45 }, { from: 0.2, to: 44 }, both(11.37));
  assert.equal(a.how, "synced"); assert.equal(a.start, 11.37); assert.equal(a.screen_from, 0); assert.equal(a.frames, 793);
  // the owner's case on Dec 7 2026 had none of the guide in it; had it carried the closing sweep, a phone started 6 s late:
  const late: any = fitBody(T, { seconds: 20.37 }, { from: 0, to: 20.37 }, both(-6, 6, B));
  assert.equal(late.how, "synced_part"); assert.equal(late.screen_from, 6); assert.equal(late.start, 0); assert.equal(late.frames, Math.round(20.37 * 30), "from 6 s into the screen to where the take ends");
  assert.match(late.note, /you came in 6\.0 s into the screen, so the video starts there/);
  // stopped early and reached for the phone at 18 s (seen): it ends there
  const early: any = fitBody(T, { seconds: 22 }, { from: 0.2, to: 18 }, both(2, 0, 20));
  assert.equal(early.how, "synced_part"); assert.equal(early.frames, Math.round(16 * 30)); assert.match(early.note, /you stopped 10\.4 s before its end/);
  // free and long enough: from where they are set up
  const free: any = fitBody(T, { seconds: 40 }, { from: 3.1, to: 38 }, null);
  assert.equal(free.how, "free"); assert.equal(free.start, 3.1); assert.equal(free.frames, 793); assert.match(free.note, /setting up and the stop are left out/);
  // the owner's take: 20.37 s, no guide in it, acting from the first frame
  const owner: any = fitBody(T, { seconds: 20.37 }, { from: 0.2, to: 20.07 }, null);
  assert.equal(owner.how, "free_fast"); assert.ok(owner.screen_speed > 1.32 && owner.screen_speed < 1.34, String(owner.screen_speed)); assert.equal(owner.frames, Math.floor(19.87 * 30));
  assert.match(owner.note, /19\.9 s of you at the desk.*the screen plays 1\.33× faster to fit/);
  const short: any = fitBody(T, { seconds: 15 }, { from: 0.2, to: 14.7 }, null);
  assert.equal(short.error, "ugc_body_too_short"); assert.match(short.why, /14\.5 s of you at the desk.*at least 17\.7 s/);
  // a line-up that covers too little falls back to the free fit
  assert.equal((fitBody(T, { seconds: 30 }, { from: 0, to: 30 }, both(0, 0, 5)) as any).how, "free");
});

test("the template follows the fit: the labels start where the screen part starts, move with its speed, and end on the body's last frame", () => {
  const late = fitTemplate(T, { screen_from: 6, screen_speed: 1, frames: 613 });
  assert.equal(late.body.frames, 613); assert.equal(late.body.step_frames[0], 0); assert.equal(late.body.step_frames.at(-1), 613);
  assert.equal(late.body.captions[0], T.body.captions[2], "6 s in, step 3 starts (steps 1 and 2 are over)");
  assert.equal(late.body.step_frames.length, late.body.captions.length + 1);
  const fast = fitTemplate(T, { screen_from: 0, screen_speed: 2, frames: 397 });
  assert.equal(fast.body.step_frames[1], 45, "step 2 at 3 s of screen comes at 1.5 s of video"); assert.deepEqual(fast.body.captions, T.body.captions);
  assert.equal(fitTemplate(T, null), T); assert.equal(fitTemplate(T, { frames: 0 }), T);
});

test("the renderer starts the screen where the fit says and plays it at its speed", () => {
  const hook = { file: "h.mov", size: { w: 1080, h: 1920 }, fps: 30, hasAudio: true, in: 0, frames: 150 };
  const body = { file: "b.mov", size: { w: 1080, h: 1920 }, fps: 30, hasAudio: true, start: 0, rate: 1 };
  const tpl = fitTemplate(T, { screen_from: 6.2, screen_speed: 1.25, frames: 600 });
  const args = composeArgs({ tpl, hook, body, screen: "s.mp4", screenFrom: 6.2, screenSpeed: 1.25, assFilter: null, target: "o.mp4" } as any);
  assert.deepEqual(args.slice(args.indexOf("s.mp4") - 3, args.indexOf("s.mp4") + 1), ["-ss", "6.2000", "-i", "s.mp4"]);
  assert.match(composeGraph({ tpl, hook, body, screen: "s.mp4", screenSpeed: 1.25 } as any), /\[2:v\]setpts=\(PTS-STARTPTS\)\/1\.2500,/);
  assert.equal(args[args.indexOf("-frames:v") + 1], "750");
  const plain = composeArgs({ tpl: T, hook, body, screen: "s.mp4", assFilter: null, target: "o.mp4" } as any);
  assert.equal(plain[plain.indexOf("s.mp4") - 1], "-i"); assert.notEqual(plain[plain.indexOf("s.mp4") - 3], "-ss", "no seek when the screen starts at 0");
});

test("where a take is usable: Claude's first and last frames become seconds; without a key or on failure, the whole take", async () => {
  assert.equal(spanTimes(20.37).length, 20); assert.equal(spanTimes(3).length, 6); assert.equal(spanTimes(600).length, 40);
  const reply = (first: number, last: number) => async () => new Response(JSON.stringify({ model: "claude-haiku-5-5", usage: { input_tokens: 1200, output_tokens: 30 }, content: [{ type: "text", text: JSON.stringify({ first, last, why: "reaches for the phone" }) }] }), { status: 200 });
  const sheet = async () => Buffer.from([0xff, 0xd8, 1]);
  const s = await usableSpan("u", 30, { env: { ANTHROPIC_API_KEY: "k" }, fetch: reply(3, 25) as any, sheet, log: () => undefined });
  assert.equal(s.how, "seen"); assert.equal(s.from, 3); assert.equal(s.to, 26, "frame 3 covers 3-4 s, frame 25 covers 25-26 s");
  const edge = await usableSpan("u", 30, { env: { ANTHROPIC_API_KEY: "k" }, fetch: reply(0, 29) as any, sheet, log: () => undefined });
  assert.equal(edge.from, 0.2); assert.equal(edge.to, 29.7, "acting at both edges: the whole take, a fraction trimmed");
  const none = await usableSpan("u", 30, { env: {}, sheet });
  assert.equal(none.how, "whole");
  const broken = await usableSpan("u", 30, { env: { ANTHROPIC_API_KEY: "k" }, fetch: (async () => new Response("x", { status: 500 })) as any, sheet, log: () => undefined });
  assert.equal(broken.how, "whole");
});

test("framing on the face: an upright take is cropped around where the face is, not through the middle", async () => {
  const { faceFrame } = await import("../src/studio-ugc-templates.js");
  const box = UGC_TEMPLATES[0].body.creator_box;
  const f = faceFrame(0.3, { w: 2160, h: 3840 }, box)!;
  assert.equal(f.cx, 0.5); assert.ok(Math.abs(f.cy - (0.3 + 0.1 * (2160 / (1080 / 848) / 3840))) < 0.002, String(f.cy));
  assert.equal(faceFrame(null, { w: 2160, h: 3840 }, box), null); assert.equal(faceFrame(1.4, { w: 2160, h: 3840 }, box), null);
});
