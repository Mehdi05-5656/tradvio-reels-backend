// The people's outline for room hooks (src/clip-hook-people.ts): the sizes in plain code, and the model itself
// where its runtime is installed (npm install; a checkout without it skips those two tests and says so).
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { PEOPLE, PEOPLE_CHILD, fromModel, peopleModelPath, peopleOutline, runPeopleModel, toModel } from "../src/clip-hook-people.js";
import { roomProbe } from "../src/clip-hook-finish.js";

const installed = (() => { try { createRequire(resolve(process.cwd(), "package.json")).resolve(PEOPLE.runtime); return true; } catch { return false; } })();
const model = existsSync(peopleModelPath({}));
const ffmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;

test("into the model MediaPipe's way: from the picture's corner, black beyond the edge, 8-bit", () => {
  const S = PEOPLE.side, same = new Uint8Array(S * S * 3).map((_, i) => (i * 31) & 255);
  assert.deepEqual(toModel(same, S, S), same, "a frame already at the model's size goes in untouched");
  // half the size: the model's pixel (2x, 2y) is the frame's (x, y), the ones between are the mean of their neighbours
  const w = 128, h = 128, f = new Uint8Array(w * h * 3); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { f[(y * w + x) * 3] = x; f[(y * w + x) * 3 + 1] = y; f[(y * w + x) * 3 + 2] = 200; }
  const m = toModel(f, w, h), at = (x: number, y: number, c: number) => m[(y * S + x) * 3 + c];
  assert.equal(at(40, 60, 0), 20); assert.equal(at(40, 60, 1), 30); assert.equal(at(41, 60, 0), 21 /* 20.5 rounded */); assert.equal(at(100, 7, 2), 200);
  assert.equal(at(255, 10, 2), 100, "the last column is half the frame's edge and half the black beyond it, as in MediaPipe");
  // an upright frame (180 x 320) fills the square without keeping its shape
  const up = toModel(new Uint8Array(180 * 320 * 3).fill(90), 180, 320); assert.equal(up.length, S * S * 3); assert.equal(up[(128 * S + 128) * 3], 90);
});
test("out of the model MediaPipe's way: by pixel centres, the edge held", () => {
  const S = PEOPLE.side, flat = new Float32Array(S * S).fill(0.7), same = new Float32Array(S * S).map((_, i) => (i % 97) / 97);
  assert.deepEqual(fromModel(same, S, S), same);
  const o = fromModel(flat, 180, 320); assert.equal(o.length, 180 * 320); assert.ok(o.every((v) => Math.abs(v - 0.7) < 1e-6), "a flat answer stays flat, edges too");
  const left = new Float32Array(S * S); for (let y = 0; y < S; y++) for (let x = 0; x < S / 2; x++) left[y * S + x] = 1;   // a person filling the left half
  const l = fromModel(left, 180, 320); assert.equal(l[160 * 180 + 20], 1); assert.equal(l[160 * 180 + 160], 0); assert.ok(l[160 * 180 + 89] > 0.5 && l[160 * 180 + 90] < 0.5, "the edge lands in the middle of the frame");
});
test("the child is given the frames and the model's path, and nothing of the server's environment; a missing model is said plainly", async () => {
  assert.ok(PEOPLE_CHILD.includes(`require("${PEOPLE.runtime}")`) && PEOPLE_CHILD.includes("numThreads = 1"));
  assert.ok(peopleModelPath({}).endsWith("assets/models/people.onnx")); assert.equal(peopleModelPath({ STUDIO_PEOPLE_MODEL: "/x/y.onnx" }), "/x/y.onnx");
  await assert.rejects(runPeopleModel(Buffer.alloc(PEOPLE.side * PEOPLE.side * 3), 1, { model: "/nowhere/people.onnx" }), /model file is missing/);
  assert.deepEqual(await peopleOutline({ model: "/nowhere/people.onnx" })([], 180, 320), [], "no frames, no child");
});
test("the model itself: a plane of 0 to 1 per frame at the frame's size, the same answer twice, and a clear error for a file that is not a model", { skip: !(installed && model) && `needs ${PEOPLE.runtime} (npm install) and ${PEOPLE.model}` }, async () => {
  const w = 180, h = 320, px = w * h, frames = [0, 1, 2].map((k) => { const f = new Uint8Array(px * 3); for (let q = 0; q < px; q++) { f[3 * q] = (q + k * 50) & 255; f[3 * q + 1] = (q >> 4) & 255; f[3 * q + 2] = 60 + k * 40; } return f; });
  const a = await peopleOutline()(frames, w, h), b = await peopleOutline()(frames, w, h);
  assert.equal(a.length, 3); for (const pl of a) { assert.equal(pl.length, px); assert.ok(pl.every((v) => v >= 0 && v <= 1)); }
  assert.deepEqual(a, b);
  await assert.rejects(peopleOutline({ model: resolve(process.cwd(), "package.json") })(frames.slice(0, 1), w, h), /clip-hook-people: exit 1/);
});
test("this machine proves it can finish a room hook: the real outline and the real ffmpeg on the room graph", { skip: !(installed && model && ffmpeg) && "needs the runtime, the model and ffmpeg" }, async () => {
  assert.deepEqual(await roomProbe({ people: peopleOutline() }), { ok: true, why: null });
});
