import test from "node:test";
import assert from "node:assert/strict";
import { clipMarkOpen, clipRunCredits, keptKey, keptMarked, markAss } from "../src/clip-mark.js";
import { clipsCharge, quoteClips } from "../src/studio-clips.js";
import { PLANS } from "../src/studio.js";

const ENV: any = { STUDIO_CLIPS_WATERMARK: "open", STUDIO_YT_PROXY: "http://p", STUDIO_CLIPS_LEAN: "on", ELEVENLABS_API_KEY: "k" };
const KEY: any = { ELEVENLABS_API_KEY: "k" };
const asset: any = { id: "a", kind: "video", name: "talk.mp4", bytes: 1e8, probe: { duration: 1800, width: 1920, height: 1080 } };
const quote = (options: any, env: any = ENV, admin = false) => quoteClips({ env, log: () => {}, admin } as any, PLANS as any, asset, options);

test("the switch: off for everyone but admins until it is opened, and off can be said for all", () => {
  assert.equal(clipMarkOpen({}), false); assert.equal(clipMarkOpen({}, true), true);
  assert.equal(clipMarkOpen({ STUDIO_CLIPS_WATERMARK: "open" }), true); assert.equal(clipMarkOpen({ STUDIO_CLIPS_WATERMARK: "off" }, true), false);
});
test("a run with the mark is 20 % cheaper; one without costs what it did; nobody gets it where it is not offered", async () => {
  const plain = await quote({ count: 10 }, KEY), offered = await quote({ count: 10 }), marked = await quote({ count: 10, watermark: true }), sneaked = await quote({ count: 10, watermark: true }, KEY);
  assert.equal(plain.options.mark_offer, undefined); assert.equal(offered.credits, plain.credits); assert.equal(offered.options.watermark, undefined);
  assert.deepEqual(offered.options.mark_offer, { off: 0.2, every_s: 10, full: plain.credits });
  assert.equal(marked.credits, Math.ceil(plain.credits * 0.8 - 1e-9)); assert.equal(marked.options.watermark, true); assert.deepEqual(marked.options.price, plain.options.price);
  assert.equal(sneaked.credits, plain.credits); assert.equal(sneaked.options.watermark, undefined);
  assert.equal((await quote({ count: 10, watermark: "yes" })).credits, plain.credits, "only a true switch counts");
});
test("what is charged for fewer clips is 20 % less too, never more than was held", async () => {
  const q = await quote({ count: 10, watermark: true });
  for (let made = 1; made <= 10; made++) { const c = clipRunCredits(clipsCharge(q.options.price as any, made), q.options.watermark); assert.ok(c <= q.credits); assert.equal(c, Math.ceil(clipsCharge(q.options.price as any, made) * 0.8 - 1e-9)); }
  assert.equal(clipRunCredits(123, undefined), 123);
});
test("the mark: left for ten seconds, right for the next ten, inside the frame, beside captions or alone", () => {
  for (const f of [{ w: 720, h: 1280 }, { w: 1080, h: 1920 }, { w: 1280, h: 720 }, { w: 406, h: 720 }]) {
    const lines = markAss(f, 25).split("\n").filter((l) => l.startsWith("Dialogue: 91"));
    assert.equal(lines.length, 3);
    const x = lines.map((l) => Number(/\\pos\(([\d.]+),/.exec(l)![1])), scale = Number(/\\fscx([\d.]+)/.exec(lines[0])![1]), w = (1175 * scale) / 100;
    assert.equal(x[0], x[2]); assert.ok(Math.abs(x[0] - (f.w - x[1] - w)) < 0.1, "as far from the right edge as from the left"); assert.ok(x[1] + w < f.w);
    assert.match(lines[1], /^Dialogue: 91,0:00:10\.00,0:00:20\.00,/);
  }
  const base = "[Script Info]\nPlayResX: 720\n\n[V4+ Styles]\nFormat: Name\nStyle: C,X\n\n[Events]\nFormat: Layer\nDialogue: 0,0:00:00.00,0:00:01.00,C,,0,0,0,,HI";
  const both = markAss({ w: 720, h: 1280 }, 9, base);
  assert.ok(both.indexOf("Style: Clone8Mark") > 0 && both.indexOf("Style: Clone8Mark") < both.indexOf("[Events]")); assert.match(both, /,,HI\nDialogue: 90/); assert.equal(both.split("[Events]").length, 2);
});
test("the kept recording of a marked run is known by its name, and only that one", () => {
  assert.equal(keptKey("u", "p", undefined), "u/edit/p/source.mp4"); assert.equal(keptMarked(keptKey("u", "p", undefined)), false);
  assert.equal(keptMarked(keptKey("u", "p", true)), true); assert.equal(keptMarked("u/a.mp4"), false); assert.equal(keptMarked(null), false);
});
