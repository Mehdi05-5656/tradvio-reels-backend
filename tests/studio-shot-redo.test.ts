import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { keepGraph, keepOriginalShots, planShots } from "../src/studio-keep-shots.js";
import { CHECK_H, CHECK_W, EDGE_FRAMES, MAX_REDO_SHOTS, MISS_BELOW, checkFrames, checkShots, shotScore, type GrayFrames } from "../src/studio-shot-check.js";
import { TRENDJACK_TEMPLATES, templateList, trendjackShots } from "../src/studio-trendjack.js";

// Dec 16 2026 (owner: "redo the missed shot at our cost"): Closer b9561fd3 left the named man as filmed at 5.6-6.5 s.
const changesWith = (n: number, cuts: number[]) => Array.from({ length: n }, (_, i) => (i === 0 ? 0 : cuts.includes(i) ? 55 : 10));

// n frames of CHECK_W x CHECK_H grey; `paint(i, x, y)` gives each pixel
const frames = (n: number, paint: (i: number, x: number, y: number) => number): GrayFrames => {
  const size = CHECK_W * CHECK_H, data = new Uint8Array(n * size);
  for (let i = 0; i < n; i++) for (let y = 0; y < CHECK_H; y++) for (let x = 0; x < CHECK_W; x++) data[i * size + y * CHECK_W + x] = paint(i, x, y);
  return { data, n };
};

test("shotScore: the share of the person's box that changed; a miss reads ~0, a swap reads high, drift is matched", () => {
  const box: [number, number, number, number] = [0.5, 0.5, 1, 1];
  // the template: a gradient that moves a little each frame, the person a bright block in the lower right
  const tpl = frames(60, (i, x, y) => (x >= 36 && y >= 64 ? 220 : (x + y + i) % 120));
  const missed = frames(60, (i, x, y) => (x >= 36 && y >= 64 ? 222 : (x + y + i) % 120));
  const swapped = frames(60, (i, x, y) => (x >= 36 && y >= 64 ? 30 : (x + y + i) % 120));
  assert.equal(shotScore(missed, 0, 60, tpl, 0, 60, box), 0);
  assert.equal(shotScore(swapped, 0, 60, tpl, 0, 60, box), 100);
  // the swap runs 2 frames late against the template: still matched frame to frame, still a miss
  const late = frames(60, (i, x, y) => (x >= 36 && y >= 64 ? 220 : (x + y + Math.max(0, i - 2)) % 120));
  assert.equal(shotScore(late, 0, 60, tpl, 0, 60, box), 0);
  // too short once the edges are left out
  assert.equal(shotScore(missed, 0, 2 * EDGE_FRAMES, tpl, 0, 60, box), null);
  // a change outside the box does not count
  const elsewhere = frames(60, (i, x, y) => (x >= 36 && y >= 64 ? 220 : 255 - ((x + y + i) % 120)));
  assert.equal(shotScore(elsewhere, 0, 60, tpl, 0, 60, box), 0);
});

test("checkFrames: each of the person's shots scored on the swap's own span; under MISS_BELOW is missed", () => {
  // template shots 0-30 and 30-60; the swap changed the person in the first, not in the second; its cut one frame late
  const tpl = frames(60, (i, x, y) => (i < 30 ? (x < 36 ? 200 : 40) : (y < 64 ? 180 : 60)));
  const swap = frames(60, (i, x, y) => (i < 31 ? (x < 36 ? 20 : 40) : (y < 64 ? 180 : 60)));
  const checks = checkFrames(swap, tpl, [{ at: [0, 1], box: [0, 0, 0.5, 1] }, { at: [1, 2], box: [0, 0, 1, 0.5] }], changesWith(60, [31]));
  assert.deepEqual(checks.map((c) => [c.span, c.missed]), [[[0, 31], false], [[31, 60], true]]);
  assert.equal(checks[0].score, 100);
  assert.equal(checks[1].score, 0);
  assert.equal(MISS_BELOW, 8);
  assert.equal(MAX_REDO_SHOTS, 2, "each redo is at least 4 s of Light, ours: two at most per job");
});

test("planShots: a remade shot fills the swap's span of it like a kept one; a clip never overrides the template", () => {
  // Closer b9561fd3: swap cuts 79, 170, 199, 273, 294, 363, 397; kept shots as before; the 5.6-6.5 s shot remade (27 frames)
  const c = changesWith(450, [79, 170, 199, 273, 294, 363, 397]);
  const plan = planShots([{ at: [2.633, 5.6] }, { at: [9.133, 9.7] }, { at: [12.1, 13.267] }, { at: [5.6, 6.5], clip: 0, clipFrames: 27 }], c, 450);
  assert.deepEqual(plan, [
    { from: "swap", start: 0, end: 79 },
    { from: "template", start: 79, end: 168, frames: 91 },
    { from: "clip", clip: 0, start: 0, end: 27, frames: 29 },
    { from: "swap", start: 199, end: 273 },
    { from: "template", start: 274, end: 291, frames: 21 },
    { from: "swap", start: 294, end: 363 },
    { from: "template", start: 363, end: 398, frames: 34 },
    { from: "swap", start: 397, end: null },
  ]);
  // a clip over a kept shot: the kept shot wins (the template's frames are the real ones)
  assert.deepEqual(planShots([{ at: [1, 2], clip: 0, clipFrames: 30 }, { at: [1, 2] }], changesWith(90, [30, 60]), 90).map((p) => p.from), ["swap", "template", "swap"]);
  // the first shot starts at frame 0, never snapped forward
  assert.deepEqual(planShots([{ at: [0, 1], clip: 0, clipFrames: 30 }], changesWith(90, [2, 30]), 90)[0], { from: "clip", clip: 0, start: 0, end: 30, frames: 30 });
  // a clip with no frames is left out
  assert.deepEqual(planShots([{ at: [1, 2], clip: 0, clipFrames: 0 }], changesWith(90, [30, 60]), 90), [{ from: "swap", start: 0, end: null }]);
});

test("keepGraph: a clip is input 2 + its index, scaled to the swap, held or cut like the template", () => {
  const g = keepGraph([{ from: "swap", start: 0, end: 30 }, { from: "clip", clip: 1, start: 0, end: 27, frames: 29 }, { from: "template", start: 60, end: 90, frames: 30 }, { from: "swap", start: 90, end: null }], 720, 1280);
  assert.match(g, /\[3:v\]scale=720:1280:force_original_aspect_ratio=increase,crop=720:1280,fps=30,setsar=1,format=yuv420p,split=1\[c1_0\]/);
  assert.match(g, /\[c1_0\]trim=start_frame=0:end_frame=27,setpts=PTS-STARTPTS,tpad=stop_mode=clone:stop=2,trim=end_frame=29,setpts=PTS-STARTPTS\[p1\]/);
  assert.match(g, /\[0:v\]fps=30,setsar=1,format=yuv420p,split=2\[s0\]\[s1\]/);
  assert.match(g, /\[p0\]\[p1\]\[p2\]\[p3\]concat=n=4:v=1:a=0\[v\]$/);
});

test("catalog: Closer lists the two shots where its man faces the camera, never a kept shot; the page never sees `shots`", () => {
  const closer = TRENDJACK_TEMPLATES.find((t) => t.id === "closer")!;
  // not the opening (his back): sent alone, the runner became the character (test 8d9adb7e)
  assert.deepEqual(trendjackShots({ trendjack: "closer" }).map((s) => s.at), [[1.367, 2.633], [5.6, 6.5]]);
  assert.deepEqual(trendjackShots({ trendjack: "couchdog" }), []);
  assert.deepEqual(trendjackShots({}), []);
  for (const t of TRENDJACK_TEMPLATES) for (const s of t.shots ?? []) {
    assert.ok(s.at[0] >= 0 && s.at[1] > s.at[0] && s.at[1] <= t.seconds + 1e-9, `${t.id} ${s.at}`);
    assert.ok(s.box.every((v) => v >= 0 && v <= 1) && s.box[2] > s.box[0] && s.box[3] > s.box[1], `${t.id} box ${s.box}`);
    for (const [a, b] of t.keep ?? []) assert.ok(s.at[1] <= a + 1e-9 || s.at[0] >= b - 1e-9, `${t.id} ${s.at} overlaps kept ${a}-${b}`);
  }
  assert.ok(closer.shots!.some((s) => s.at[0] === 5.6 && s.at[1] === 6.5), "the shot b9561fd3 missed");
  assert.ok(templateList({ STUDIO_TRENDJACK_BASE: "https://x" }).every((t: any) => !("shots" in t)));
});

const hasFfmpeg = (() => { try { execFileSync("ffmpeg", ["-version"], { stdio: "ignore" }); return true; } catch { return false; } })();

test("on real files: a missed shot is found, and the remade clip is put in its span with the swap's sound", { skip: !hasFfmpeg && "no ffmpeg" }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "shot-redo-"));
  try {
    const ff = (args: string[]) => execFileSync("ffmpeg", ["-v", "error", "-y", ...args]);
    // by frame count (ffmpeg 5.1 and 9 round a lavfi `d=` differently); a white "person" box in the right half
    const shot = (colour: string, person: string | null, frames: number, label: string) => `color=${colour}:s=144x256:r=30,trim=end_frame=${frames},setpts=PTS-STARTPTS${person ? `,drawbox=x=80:y=100:w=60:h=150:color=${person}:t=fill` : ""}[${label}]`;
    const tpl = join(dir, "tpl.mp4"), swap = join(dir, "swap.mp4"), clip = join(dir, "clip.mp4"), out = join(dir, "out.mp4");
    // template: shot 1 (0-1 s) gray with the person in white, shot 2 (1-2 s) blue with the person in white
    ff(["-filter_complex", `${shot("gray", "white", 30, "a")};${shot("blue", "white", 30, "b")};[a][b]concat=n=2:v=1[v]`, "-map", "[v]", "-pix_fmt", "yuv420p", tpl]);
    // swap: shot 1 the person became red (swapped), shot 2 still white (missed); a tone under it
    ff(["-f", "lavfi", "-i", "sine=f=440:d=2", "-filter_complex", `${shot("gray", "red", 30, "a")};${shot("blue", "white", 30, "b")};[a][b]concat=n=2:v=1[v]`, "-map", "[v]", "-map", "0:a", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", swap]);
    const box: [number, number, number, number] = [0.55, 0.39, 0.97, 0.98];
    const checks = await checkShots(swap, tpl, [{ at: [0, 1], box }, { at: [1, 2], box }]);
    assert.deepEqual(checks.map((c) => c.missed), [false, true], JSON.stringify(checks));
    // the remade shot 2: the person red, 28 frames (Light's clip of the held shot, cut back)
    ff(["-filter_complex", shot("blue", "red", 28, "v"), "-map", "[v]", "-pix_fmt", "yuv420p", clip]);
    const plan = await keepOriginalShots(swap, tpl, [], out, [{ at: [1, 2], path: clip }]);
    assert.deepEqual(plan, [{ from: "swap", start: 0, end: 30 }, { from: "clip", clip: 0, start: 0, end: 28, frames: 30 }]);
    const probe = JSON.parse(execFileSync("ffprobe", ["-v", "error", "-show_entries", "stream=codec_type,nb_frames", "-of", "json", out]).toString());
    assert.equal(Number(probe.streams.find((s: any) => s.codec_type === "video").nb_frames), 60);
    assert.ok(probe.streams.some((s: any) => s.codec_type === "audio"), "the swap's sound is kept");
    const after = await checkShots(out, tpl, [{ at: [0, 1], box }, { at: [1, 2], box }]);
    assert.deepEqual(after.map((c) => c.missed), [false, false], JSON.stringify(after));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
