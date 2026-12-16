import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KEEP_FPS, SNAP_FRAMES, frameChanges, keepGraph, keepOriginalShots, planKeep, snapCut } from "../src/studio-keep-shots.js";
import { TRENDJACK_TEMPLATES, templateById, templateList, trendjackKeep } from "../src/studio-trendjack.js";

// changes for a clip of `n` frames: motion 10 everywhere, a cut (55) at each listed frame
const changesWith = (n: number, cuts: number[], noise: Record<number, number> = {}) => Array.from({ length: n }, (_, i) => (i === 0 ? 0 : cuts.includes(i) ? 55 : noise[i] ?? 10));

test("snapCut moves to the swap's own cut within SNAP_FRAMES, and only to a real cut", () => {
  const c = changesWith(200, [78, 168]);
  assert.equal(snapCut(79, c), 78, "the swap cut one frame early (Closer ae1230f4, 79 -> 78)");
  assert.equal(snapCut(168, c), 168);
  assert.equal(snapCut(100, c), 100, "no cut near: the template's frame");
  assert.equal(snapCut(79 + SNAP_FRAMES + 1, c), 79 + SNAP_FRAMES + 1, "a cut further than SNAP_FRAMES is another cut");
  // the swap's 5-frame flicker scores up to ~25: never taken for a cut
  assert.equal(snapCut(50, changesWith(200, [], { 49: 25, 51: 24 })), 50);
});

test("planKeep: the swap everywhere, the template's frames in each kept shot, held or cut to the swap's span", () => {
  // Closer's measured case: template cuts 79/168, 274/291, 363/398; swap cuts 78/168, 274/292, 362/396
  const c = changesWith(450, [78, 168, 274, 292, 362, 396]);
  const plan = planKeep([[2.633, 5.6], [9.133, 9.7], [12.1, 13.267]], c, 450);
  assert.deepEqual(plan, [
    { from: "swap", start: 0, end: 78 },
    { from: "template", start: 79, end: 168, frames: 90 },
    { from: "swap", start: 168, end: 274 },
    { from: "template", start: 274, end: 291, frames: 18 },
    { from: "swap", start: 292, end: 362 },
    { from: "template", start: 363, end: 398, frames: 34 },
    { from: "swap", start: 396, end: null },
  ]);
  const frames = plan.reduce((n, p) => n + (p.from === "template" ? p.frames : (p.end ?? 450) - p.start), 0);
  assert.equal(frames, 450, "the finished picture is exactly as long as the swap");
});

test("planKeep: overlapping shots merge, shots past the end drop, a shot running to the end keeps no swap tail", () => {
  const c = changesWith(300, []);
  assert.deepEqual(planKeep([[1, 2], [1.5, 3]], c, 300), [{ from: "swap", start: 0, end: 30 }, { from: "template", start: 30, end: 90, frames: 60 }, { from: "swap", start: 90, end: null }]);
  assert.deepEqual(planKeep([[12, 14]], c, 300), [{ from: "swap", start: 0, end: null }], "a 10 s swap (max_seconds) never reaches a shot at 12 s");
  assert.deepEqual(planKeep([[8, 12]], c, 300), [{ from: "swap", start: 0, end: 240 }, { from: "template", start: 240, end: 360, frames: 60 }], "cut at the swap's end");
  assert.deepEqual(planKeep([], c, 300), [{ from: "swap", start: 0, end: null }]);
});

test("keepGraph: template held on its last frame when the swap's span is longer", () => {
  const g = keepGraph([{ from: "swap", start: 0, end: 78 }, { from: "template", start: 79, end: 168, frames: 90 }, { from: "swap", start: 168, end: null }], 720, 1280);
  assert.match(g, /\[0:v\]fps=30,setsar=1,format=yuv420p,split=2\[s0\]\[s1\]/);
  assert.match(g, /\[1:v\]scale=720:1280:force_original_aspect_ratio=increase,crop=720:1280,fps=30,setsar=1,format=yuv420p,split=1\[t0\]/);
  assert.match(g, /\[t0\]trim=start_frame=79:end_frame=168,setpts=PTS-STARTPTS,tpad=stop_mode=clone:stop=1,trim=end_frame=90,setpts=PTS-STARTPTS\[p1\]/);
  assert.match(g, /\[s1\]trim=start_frame=168,setpts=PTS-STARTPTS\[p2\]/);
  assert.match(g, /\[p0\]\[p1\]\[p2\]concat=n=3:v=1:a=0\[v\]$/);
});

test("Closer keeps the shots its swapped man is not in; no other template does yet; the page never sees `keep`", () => {
  assert.deepEqual(templateById("closer")?.keep, [[2.633, 5.6], [9.133, 9.7], [12.1, 13.267]]);
  assert.deepEqual(trendjackKeep({ trendjack: "closer" }), [[2.633, 5.6], [9.133, 9.7], [12.1, 13.267]]);
  assert.deepEqual(trendjackKeep({ trendjack: "couchdog" }), []);
  assert.deepEqual(trendjackKeep({}), []);
  assert.deepEqual(TRENDJACK_TEMPLATES.filter((t) => t.keep).map((t) => t.id), ["closer"]);
  for (const t of TRENDJACK_TEMPLATES) for (const [a, b] of t.keep ?? []) assert.ok(a >= 0 && b > a && b <= t.seconds, `${t.id} ${a}-${b}`);
  assert.ok(templateList({ STUDIO_TRENDJACK_BASE: "https://x" }).every((t: any) => !("keep" in t)));
});

const hasFfmpeg = (() => { try { execFileSync("ffmpeg", ["-version"], { stdio: "ignore" }); return true; } catch { return false; } })();

test("keepOriginalShots on real files: the kept shot is the template's, the rest the swap's, sound and length kept", { skip: !hasFfmpeg && "no ffmpeg" }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "keep-shots-"));
  try {
    // template: red 0-1 s, green 1-2 s, blue 2-3 s. swap: the same shots as white / black / white, its second cut one
    // frame late (2.033 s), with a tone under it. Keeping [1, 2] must give white, then green (held one frame), then white.
    const tpl = join(dir, "tpl.mp4"), swap = join(dir, "swap.mp4"), out = join(dir, "out.mp4");
    const ff = (args: string[]) => execFileSync("ffmpeg", ["-v", "error", "-y", ...args]);
    // shots made by frame count, not by seconds: ffmpeg 5.1 (the server's) and 9 round a lavfi `d=` differently
    const shot = (colour: string, size: string, frames: number, label: string) => `color=${colour}:s=${size}:r=30,trim=end_frame=${frames},setpts=PTS-STARTPTS[${label}]`;
    ff(["-filter_complex", `${shot("red", "72x128", 30, "a")};${shot("green", "72x128", 30, "b")};${shot("blue", "72x128", 30, "c")};[a][b][c]concat=n=3:v=1[v]`, "-map", "[v]", "-pix_fmt", "yuv420p", tpl]);
    ff(["-f", "lavfi", "-i", "sine=f=440:d=3", "-filter_complex", `${shot("white", "36x64", 30, "a")};${shot("black", "36x64", 31, "b")};${shot("white", "36x64", 29, "c")};[a][b][c]concat=n=3:v=1[v]`, "-map", "[v]", "-map", "0:a", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", swap]);
    const plan = await keepOriginalShots(swap, tpl, [[1, 2]], out);
    assert.deepEqual(plan, [{ from: "swap", start: 0, end: 30 }, { from: "template", start: 30, end: 60, frames: 31 }, { from: "swap", start: 61, end: null }], "the end snapped to the swap's late cut; the green shot held one frame");
    const probe = JSON.parse(execFileSync("ffprobe", ["-v", "error", "-show_entries", "stream=codec_type,width,height,nb_frames", "-of", "json", out]).toString());
    const v = probe.streams.find((s: any) => s.codec_type === "video");
    assert.equal(v.width, 36, "the template is scaled to the swap's size");
    assert.equal(Number(v.nb_frames), 90);
    assert.ok(probe.streams.some((s: any) => s.codec_type === "audio"), "the swap's sound is kept");
    // the colour of frames 29, 30, 60, 61 (grey value of the middle pixel row mean, RGB per frame)
    const rgb = execFileSync("ffmpeg", ["-v", "error", "-i", out, "-vf", "scale=1:1,format=rgb24", "-f", "rawvideo", "-"]);
    const px = (i: number) => [rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2]];
    const isGreen = ([r, g, b]: number[]) => g > 90 && r < 60 && b < 60;
    assert.ok(px(29).every((x) => x > 200), `frame 29 white ${px(29)}`);
    assert.ok(isGreen(px(30)) && isGreen(px(60)), `frames 30 and 60 green ${px(30)} ${px(60)}`);
    assert.ok(px(61).every((x) => x > 200), `frame 61 white ${px(61)}`);
    assert.equal((await frameChanges(out, 3)).length, 90);
    assert.equal(KEEP_FPS, 30);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
