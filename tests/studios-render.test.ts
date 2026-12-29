import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { applyAll, cameraKeys, duckAt, transformAt, fromClipDoc, fromUpload, type CompositionDoc } from "../src/composition.js";
import { atempoChain, compositionArgs, duckExpr, keyExpr, LOOKS } from "../src/studios-render.js";
import { clipDoc } from "../src/studio-projects.js";

const ff = (args: string[]) => spawnSync("ffmpeg", args, { encoding: "utf8" });
const probe = (file: string) => {
  const r = spawnSync("ffprobe", ["-v", "error", "-show_entries", "format=duration:stream=codec_type,width,height", "-of", "json", file], { encoding: "utf8" });
  return JSON.parse(r.stdout || "{}");
};
// evaluate an ffmpeg expression of t the way ffmpeg would, for the few functions these builders use
const evalExpr = (e: string, t: number): number => Function("t", "iff", "lt", "pow", "clip", "min", "max", `return ${e.replace(/\bif\(/g, "iff(")};`)(t, (c: number, a: number, b: number) => (c ? a : b), (a: number, b: number) => (a < b ? 1 : 0), Math.pow, (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x)), Math.min, Math.max);

test("keyframes become an ffmpeg expression that matches the preview's curve", () => {
  const keys = cameraKeys("push_in", 4);
  for (const ease of ["linear", "inout", "out"] as const) {
    const e = keyExpr(keys, (k) => k.scale, ease);
    assert.ok(Math.abs(evalExpr(e, 0) - 1) < 1e-9 && Math.abs(evalExpr(e, 4) - 1.18) < 1e-9 && Math.abs(evalExpr(e, 9) - 1.18) < 1e-9);
    for (const t of [0.5, 1, 2, 3, 3.7]) assert.ok(Math.abs(evalExpr(e, t) - transformAt(keys, t, ease).scale) < 1e-6, `${ease} t=${t}`); // same curve as the preview
  }
  const hand = cameraKeys("handheld", 2);
  const ex = keyExpr(hand, (k) => k.x, "linear");
  for (const k of hand) assert.ok(Math.abs(evalExpr(ex, k.t) - k.x) < 2e-3);
  assert.equal(keyExpr([{ t: 0, x: 0, y: 0, scale: 1, rotate: 0 }, { t: 3, x: 0, y: 0, scale: 1, rotate: 0 }], (k) => k.rotate), "0");
});

test("ducking in the render follows the preview's rule", () => {
  const speech: Array<[number, number]> = [[1, 3], [10, 11]];
  const e = duckExpr(speech, 12);
  for (const t of [0, 0.9, 1, 2, 3.05, 3.2, 5, 10.5]) assert.ok(Math.abs(evalExpr(e, t) - duckAt(speech, t, 12)) < 1e-3, `t=${t}`);
  assert.equal(duckExpr([], 12), "1");
});

test("sound speed is chained in steps atempo accepts", () => {
  assert.equal(atempoChain(1), "");
  assert.equal(atempoChain(4), "atempo=2,atempo=2");
  assert.equal(atempoChain(0.25), "atempo=0.5,atempo=0.5");
  assert.equal(atempoChain(1.5), "atempo=1.5");
});

test("the render refuses a doc with nothing to show or a missing file", () => {
  const d = fromUpload({ key: "k", seconds: 10, width: 1280, height: 720, fps: 30, has_audio: true });
  assert.throws(() => compositionArgs(d, {}, "/x.mp4"), /missing media m1/);
});

test("a cut-up upload with a push in, a look, a faster piece and ducked music renders at the right length", async () => {
  const dir = await mkdtemp(join(tmpdir(), "studios-"));
  try {
    const src = join(dir, "src.mp4"), song = join(dir, "song.m4a"), out = join(dir, "out.mp4");
    assert.equal(ff(["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=1280x720:r=30:d=10", "-f", "lavfi", "-i", "sine=frequency=300:sample_rate=44100:duration=10", "-shortest", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", src]).status, 0);
    assert.equal(ff(["-v", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=660:sample_rate=44100:duration=30", "-c:a", "aac", song]).status, 0);
    let d: CompositionDoc = fromUpload({ key: "k", seconds: 10, width: 1280, height: 720, fps: 30, has_audio: true });
    d = { ...d, canvas: { ...d.canvas, w: 540, h: 960 }, media: { ...d.media, song: { key: "s", seconds: 30, width: 0, height: 0, fps: null, has_audio: true } } };
    d = applyAll(d, [
      { op: "split", item: "v1", t: 4 }, { op: "split", item: "v2", t: 7 }, { op: "ripple_delete", item: "v2" },
      { op: "camera", item: "v1", move: "push_in" }, { op: "look", item: "v3", preset: "golden_hour" }, { op: "speed", item: "v3", speed: 1.5 },
      { op: "add_audio", media: "song", at: 0, in: 5 },
    ]);
    const plan = compositionArgs(d, { m1: { path: src, w: 1280, h: 720, fps: 30, has_audio: true }, song: { path: song, w: 0, h: 0, fps: null, has_audio: true } }, out, { speech: [[0, 2]] });
    // the music runs 25 s from t=0, so the picture holds its last frame to the music's end
    assert.equal(plan.seconds, 25);
    const r = ff(plan.args);
    assert.equal(r.status, 0, r.stderr);
    const p = probe(out);
    assert.ok(Math.abs(Number(p.format.duration) - 25) < 0.15, p.format.duration);
    const v = p.streams.find((s: any) => s.codec_type === "video");
    assert.deepEqual([v.width, v.height], [540, 960]);
    assert.ok(p.streams.some((s: any) => s.codec_type === "audio"));
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("without music, the video ends with the main track; a live clip keeps its own layout", async () => {
  const dir = await mkdtemp(join(tmpdir(), "studios-"));
  try {
    const src = join(dir, "rec.mp4"), out = join(dir, "out.mp4");
    assert.equal(ff(["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=1920x1080:r=30:d=12", "-f", "lavfi", "-i", "sine=frequency=300:sample_rate=44100:duration=12", "-shortest", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", src]).status, 0);
    const clip = clipDoc({ tool: "clips", jobId: "j", m: { rank: 1, start: 100, end: 110, title: "t", hook: "h", score: 80 }, info: { w: 1920, h: 1080, fps: 30 }, dur: 10, format: "vertical", frame: { w: 720, h: 1280 },
      segs: [{ start: 0, end: 10, mode: "crop", x0: 0.3, x1: 0.6 }], seen: null, trim: null, captions: null, burned: false, keys: [], assetId: "a", limiter: false, kept: { key: "k", seconds: 12, before: 1, expires: null }, origin: null });
    let d = fromClipDoc(clip);
    d = applyAll(d, [{ op: "cut_range", from: 3, to: 5 }, { op: "camera", item: "v2", move: "dutch_push" }]);
    const plan = compositionArgs(d, { m1: { path: src, w: 1920, h: 1080, fps: 30, has_audio: true } }, out);
    assert.ok(plan.args.join(" ").includes("rotate="));
    const r = ff(plan.args);
    assert.equal(r.status, 0, r.stderr);
    const p = probe(out);
    assert.ok(Math.abs(Number(p.format.duration) - (clip.trim.out - clip.trim.in - 2)) < 0.15, p.format.duration);
    const v = p.streams.find((s: any) => s.codec_type === "video");
    assert.deepEqual([v.width, v.height], [720, 1280]);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("every free look is a filter ffmpeg accepts", () => {
  for (const [id, look] of Object.entries(LOOKS)) {
    const r = ff(["-v", "error", "-f", "lavfi", "-i", "testsrc2=s=320x240:d=0.2", "-vf", look.filter(0.8), "-f", "null", "-"]);
    assert.equal(r.status, 0, `${id}: ${r.stderr}`);
  }
});

test("the backend's composition engine is the app's, line for line (only the import differs)", () => {
  // the app checkouts beside this one: a branch's own (it carries the same change) or the studios one
  const apps = readdirSync(join(process.cwd(), "..")).filter((d) => d.startsWith("tradvio-reels-v2")).map((d) => join(process.cwd(), "..", d, "src", "lib", "composition.ts")).filter((f) => existsSync(f));
  if (!apps.length) return; // no app checkout beside this one (CI)
  const strip = (s: string) => s.split("\n").filter((l) => !l.startsWith("import type { EditDoc }")).join("\n");
  const mine = strip(readFileSync(join(process.cwd(), "src", "composition.ts"), "utf8")); if (apps.some((f) => strip(readFileSync(f, "utf8")) === mine)) return;
  assert.equal(mine, strip(readFileSync(apps.find((f) => /v2-studios\//.test(f)) ?? apps[0], "utf8")));
});
