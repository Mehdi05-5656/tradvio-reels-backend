import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CAMERA_AI_MOVES, cameraPrompt, REAL_CAMERA } from "../src/studios-camera.js";
import { genBody, genPrompt, quoteGen, seedanceSend, GenError } from "../src/studios-gen.js";
import { checkGen } from "../src/studios-gen-run.js";
import { holdTo } from "../src/studio-instruments.js";
import { PLANS } from "../src/studio.js";
import { fromUpload } from "../src/composition.js";

test("every move describes the camera's travel, never a zoom (round 1 made flat zooms from those words)", () => {
  assert.ok(CAMERA_AI_MOVES.length >= 10);
  assert.equal(new Set(CAMERA_AI_MOVES.map((m) => m.id)).size, CAMERA_AI_MOVES.length);
  for (const m of CAMERA_AI_MOVES) {
    const p = cameraPrompt(m.id, false);
    assert.match(p, /^The first frame of the new video is exactly the first frame of this video.*Then re-film this exact shot with /);
    assert.match(p, /Only the camera moves/);
    if (m.optical) { assert.ok(!p.includes(REAL_CAMERA), m.id); continue; }
    assert.ok(p.includes(REAL_CAMERA), m.id);
    assert.doesNotMatch(m.path, /\bzoom|tighter|enlarg/i, m.id);
  }
  assert.ok(CAMERA_AI_MOVES.filter((m) => m.tested).map((m) => m.id).includes("swing"));
});

test("a person's own move is wrapped in the same recipe; text on screen is kept", () => {
  const p = genPrompt("camera", "the camera rises over the table and looks down at her", true);
  assert.match(p, /physically travels: the camera rises over the table and looks down at her\./);
  assert.ok(p.includes(REAL_CAMERA));
  assert.match(p, /Any text on screen stays where it is/);
});

test("Move camera runs on Seedance: 480p by default, 4 s minimum, whole seconds, 50 % floor", () => {
  const q = quoteGen("camera", 5, PLANS);
  assert.equal(q.engine, "seedance"); assert.equal(q.res, "480p");
  assert.equal(q.usd, 0.8322); // 5 s + its 0.45 s tail, in whole seconds: 6 s (Dec 3 2026)
  assert.equal(q.billed_note, "billed as 6 s");
  assert.equal(seedanceSend(4.79), 5.24); assert.equal(quoteGen("camera", 4.375, PLANS).billed_note, "billed as 5 s"); assert.equal(quoteGen("camera", 4.79, PLANS).billed_note, "billed as 6 s");
  const best = quoteGen("camera", 4.2, PLANS, { res: "720p" });
  assert.equal(best.usd, 1.632); assert.equal(best.billed_note, "billed as 5 s"); // 4.2 + 0.45 -> 5
  assert.ok(best.credits > q.credits);
  assert.throws(() => quoteGen("camera", 3.5, PLANS), (e: any) => e instanceof GenError && e.code === "too_short");
  assert.deepEqual(genBody("seedance", "https://x/r.mp4", "P", q), { prompt: "P", video_url: "https://x/r.mp4", resolution: "480p", generate_audio: false });
});

test("a Move camera request is accepted on a layer with a move id as the ask", () => {
  const comp = fromUpload({ key: "k", bucket: "b", seconds: 10, width: 720, height: 1280, fps: 30, has_audio: true } as any);
  const withLayer = { ...comp, layers: [{ id: "L1", tool: "camera" as const, lane: 1, from: 1, to: 6, gen: { take: null, versions: [] } }] };
  const r = checkGen(withLayer as any, { layer: "L1", op: "camera", ask: "dollyin" });
  assert.equal(r.op, "camera"); assert.equal(r.ask, "dollyin"); assert.equal(r.res, undefined);
});

test("a take that comes back a hair short holds its last frame to the range, never stretched (lip sync, Dec 3 2026)", { skip: !hasFfmpeg() }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "hold-")); const f = join(dir, "t.mp4");
  // a white box crossing the frame: every frame differs, so a slowed start would show
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "color=c=black:s=160x120:r=24:d=4.71[b];color=c=white:s=20x40:r=24:d=4.71[w];[b][w]overlay=x='mod(t*96,140)':y=40", "-pix_fmt", "yuv420p", f]);
  const frames = (file: string) => { const g = execFileSync("ffmpeg", ["-v", "error", "-i", file, "-vf", "scale=40:30,format=gray", "-f", "rawvideo", "-"]); return Array.from({ length: g.length / 1200 }, (_, i) => g.subarray(i * 1200, (i + 1) * 1200)); };
  const diff = (a: Buffer, b: Buffer) => a.reduce((s, v, k) => s + Math.abs(v - b[k]), 0) / a.length;
  const before = frames(f);
  await holdTo(f, 4.71, 4.79);
  const d = Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", f]).toString());
  assert.ok(Math.abs(d - 4.79) < 0.05, String(d));
  const after = frames(f);
  assert.equal(after.length, Math.round(4.79 * 24));
  // every original frame at its own time (not slowed), then the last one held
  for (const i of [10, 50, 100, before.length - 1]) assert.ok(diff(after[i], before[i]) < 3, `frame ${i} moved in time`);
  assert.ok(diff(after[after.length - 1], before[before.length - 1]) < 3, "the tail holds the last frame");
});
function hasFfmpeg() { try { execFileSync("ffmpeg", ["-version"], { stdio: "ignore" }); return true; } catch { return false; } }

test("a one-shot edit across a change below is refused before any credit (demo, Dec 1 2026)", async () => {
  const { oneShotProblem, ONE_SHOT_OPS } = await import("../src/studios-gen-run.js");
  assert.ok(ONE_SHOT_OPS.has("camera"));
  const base = fromUpload({ key: "k", bucket: "b", seconds: 15, width: 1920, height: 1080, fps: 24, has_audio: true } as any, "16:9");
  const take = (id: string, s: number) => ({ [`take_${id}`]: { key: "x", seconds: s, width: 1920, height: 1080, fps: 24, has_audio: false } });
  const L = (id: string, lane: number, from: number, to: number) => ({ id, tool: "swap" as const, lane, from, to, gen: { take: id, versions: [{ id, op: "swap" as const, params: {}, range: { in: 0, out: to - from }, quality: "final" as const, job_id: null, key: "x", state: "done" as const, credits: 0 }] } });
  const comp: any = { ...base, media: { ...base.media, ...take("a", 3.5), ...take("b", 7.5) }, layers: [L("a", 0, 0, 3.5), L("b", 0, 7.5, 15)] };
  assert.match(oneShotProblem(comp, { lane: 1, from: 7.0, to: 11.0 })!, /change at 7\.5 s/);
  assert.equal(oneShotProblem(comp, { lane: 1, from: 7.5, to: 11.5 }), null);
  assert.equal(oneShotProblem(comp, { lane: 1, from: 4.0, to: 7.0 }), null); // all on the original between two edits
  // every AI edit: refused across a change too (the editor splits it per shot first), with its own words
  assert.match(oneShotProblem(comp, { lane: 1, from: 7.0, to: 11.0 }, "swap")!, /AI edits run one per shot/);
  // a sliver under 0.3 s (a take that came back short) is not a change
  const short: any = { ...comp, media: { ...comp.media, take_a: { ...comp.media.take_a, seconds: 3.375 } } };
  assert.equal(oneShotProblem(short, { lane: 1, from: 0.5, to: 3.45 }, "swap"), null);
});

test("the picture check finds a hard cut and stays quiet on one continuous shot", { skip: !hasFfmpeg() }, async () => {
  const { sceneCuts } = await import("../src/studios-gen-run.js");
  const dir = mkdtempSync(join(tmpdir(), "cut-")); const one = join(dir, "one.mp4"), two = join(dir, "two.mp4");
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=24", "-t", "4", "-pix_fmt", "yuv420p", one]);
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=24:duration=2", "-f", "lavfi", "-i", "mandelbrot=size=320x180:rate=24", "-filter_complex", "[1]trim=duration=2,setpts=PTS-STARTPTS[b];[0][b]concat=n=2:v=1[v]", "-map", "[v]", "-pix_fmt", "yuv420p", two]);
  assert.deepEqual(await sceneCuts(one, 4), []);
  const cuts = await sceneCuts(two, 4);
  assert.equal(cuts.length, 1); assert.ok(Math.abs(cuts[0] - 2) < 0.1, String(cuts));
});
