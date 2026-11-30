import test from "node:test";
import assert from "node:assert/strict";
import { applySave, checkOps, compositionOf, studiosOn, studiosOpen, StudiosError, MAX_OPS } from "../src/studio-studios.js";
import { fromUpload, mainTrack } from "../src/composition.js";
import { clipDoc } from "../src/studio-projects.js";

const upload = () => fromUpload({ key: "k", seconds: 30, width: 1920, height: 1080, fps: 30, has_audio: true });

test("the gate is off unless switched on, and owner-only until opened", () => {
  assert.equal(studiosOn({}), false);
  assert.equal(studiosOn({ STUDIO_EDITING_STUDIOS_ENABLED: "true" }), true);
  assert.equal(studiosOpen({ STUDIO_EDITING_STUDIOS_ENABLED: "true" }), false);
  assert.equal(studiosOpen({ STUDIO_EDITING_STUDIOS_OPEN: "true" }), false); // open means nothing while switched off
  assert.equal(studiosOpen({ STUDIO_EDITING_STUDIOS_ENABLED: "1", STUDIO_EDITING_STUDIOS_OPEN: "1" }), true);
});

test("a save's ops are checked whole: unknown names or too many refuse the save", () => {
  assert.deepEqual(checkOps([{ op: "split", item: "v1", t: 3 }]).length, 1);
  assert.throws(() => checkOps({}), (e: any) => e instanceof StudiosError && e.code === "bad_ops");
  assert.throws(() => checkOps([{ op: "split" }, { op: "drop_table" }]), (e: any) => e.code === "bad_op");
  assert.throws(() => checkOps(Array.from({ length: MAX_OPS + 1 }, () => ({ op: "split" }))), (e: any) => e.code === "too_many_ops");
});

test("a project without a composition opens as its clip; a saved one opens as saved", () => {
  const clip = clipDoc({ tool: "clips", jobId: "j", m: { rank: 1, start: 100, end: 120, title: "t", hook: "h", score: 80 }, info: { w: 1920, h: 1080, fps: 30 }, dur: 20, format: "vertical", frame: { w: 720, h: 1280 },
    segs: [{ start: 0, end: 20, mode: "crop", x0: 0.3, x1: 0.6 }], seen: null, trim: null, captions: null, burned: false, keys: [], assetId: "a", limiter: false, kept: { key: "k", seconds: 50, before: 15, expires: null }, origin: null });
  const c = compositionOf({ composition: null, doc: clip });
  assert.equal(mainTrack(c).items[0].clip, clip);
  const saved = upload();
  assert.equal(compositionOf({ composition: saved, doc: clip }), saved);
});

test("a save applies the ops with the shared engine and refuses a result that would not render", () => {
  const next = applySave(upload(), [{ op: "split", item: "v1", t: 10 }, { op: "ripple_delete", item: "v1" }, { op: "add_text", text: "Wait for it", at: 0, dur: 2 }]);
  assert.equal(mainTrack(next).items.length, 1);
  assert.equal(mainTrack(next).items[0].at, 0);
  // music pointing at nothing is ignored by the engine; a doc that lost its media is refused
  const broken = { ...upload(), media: {} };
  assert.throws(() => applySave(broken, []), (e: any) => e.code === "bad_result" && e.status === 422);
});
