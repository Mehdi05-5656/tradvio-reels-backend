import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import "../src/studio.js";
import { between, snapSteps } from "../src/visual-hooks-snap.js";
import { hookSnap, joinHook } from "../src/studio-visual-hooks.js";

// a dark picture with one bright block in it, colour in the other planes
const W = 216, H = 384, block = (x: number, y: number, w: number, h: number, v = 210) => { const b = Buffer.alloc(W * H * 3, 128); b.fill(40, 0, W * H); for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) b[j * W + i] = v; return b; };
const middle = (b: Buffer) => { let s = 0, sx = 0, sy = 0; for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) { const v = b[j * W + i] - 40; if (v > 60) { s += v; sx += v * i; sy += v * j; } } return [sx / s, sy / s]; };
test("a sixth of a second at any frame rate, and no step falls on the change itself", () => {
  assert.equal(snapSteps(30).length, 5); assert.equal(snapSteps(24).length, 4); assert.equal(snapSteps(60).length, 10); assert.equal(snapSteps(50).length, 8);
  for (const f of [24, 25, 30, 50, 60]) { const t = snapSteps(f); assert.ok(t.every((x, i) => x > 0 && x < 1 && (!i || x > t[i - 1]))); assert.ok(t[0] < 0.5 && t.at(-1)! > 0.5); }
});
test("the shape moves, and no frame is half of each: what is left behind is the plain room", async () => {
  const a = block(80, 150, 40, 80), b = block(92, 162, 40, 80), ma = middle(a), mb = middle(b); let last = ma[0] - 0.01;
  for (const t of snapSteps(30)) {
    const f = await between(a, b, W, H, t), m = middle(f); assert.equal(f.length, W * H * 3); assert.ok(m[0] >= last - 0.5 && m[0] <= mb[0] + 1, `${t}: ${m[0]}`); last = m[0];
    let half = 0; for (let i = 0; i < W * H; i++) if (f[i] > 75 && f[i] < 175) half++; assert.ok(half < 900, `${half} see-through points at ${t}`); assert.ok(Math.abs(f[10 * W + 10] - 40) <= 1); assert.ok(Math.abs(f[W * H + 500] - 128) <= 1);
  }
});
test("the joined video keeps its length and its own frames on both sides of the snap", async () => {
  const dir = mkdtempSync(join(tmpdir(), "snap-")), sh = (...a: string[]) => execFileSync("ffmpeg", ["-v", "error", "-nostdin", "-y", ...a]);
  const grey = (f: string, n: number) => { const o = execFileSync("ffmpeg", ["-v", "error", "-nostdin", "-i", f, "-vf", `select='eq(n\\,${n})',scale=1:1:flags=area,format=gray`, "-frames:v", "1", "-f", "rawvideo", "-"]); return o[0]; };
  try {
    for (const fps of [24, 30, 60]) {
      const full = join(dir, `f${fps}.mp4`), made = join(dir, "m.mp4"), out = join(dir, "o.mp4");
      sh("-f", "lavfi", "-i", `color=c=0x303030:s=180x320:r=${fps}:d=6`, "-pix_fmt", "yuv420p", full); sh("-f", "lavfi", "-i", "color=c=0xC0C0C0:s=180x320:r=24:d=2.1", "-pix_fmt", "yuv420p", made);
      for (const at of [0, 1, 4]) {
        assert.equal(await joinHook({ full, made, at, frames: 48, fps, target: out, snap: true }), 6); const n = Number(execFileSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-count_frames", "-show_entries", "stream=nb_read_frames", "-of", "csv=p=0", out]).toString().trim()); assert.equal(n, fps * 6, `${fps} ${at}`);
        const k = snapSteps(fps).length, a = at * fps, b = a + 2 * fps;
        if (at > 0) { assert.ok(grey(out, a - 1) < 80); assert.ok(grey(out, a) < 80, "the first frame of the snap is still the person's own"); } else assert.ok(grey(out, 0) > 160, "a hook from the first frame has nothing to snap from");
        assert.ok(grey(out, a + k) > 160); assert.ok(grey(out, b - k - 1) > 160); if (at < 4) { assert.ok(grey(out, b - 1) < 80, "landed"); assert.ok(grey(out, b) < 80); } else assert.ok(grey(out, b - 1) > 160, "nothing follows: nothing to go back to");
      }
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test("without the switch a hook starts and ends in a plain cut, on the exact frames", async () => {
  const dir = mkdtempSync(join(tmpdir(), "cut-")), sh = (...a: string[]) => execFileSync("ffmpeg", ["-v", "error", "-nostdin", "-y", ...a]);
  const grey = (f: string, n: number) => execFileSync("ffmpeg", ["-v", "error", "-nostdin", "-i", f, "-vf", `select='eq(n\\,${n})',scale=1:1:flags=area,format=gray`, "-frames:v", "1", "-f", "rawvideo", "-"])[0];
  try {
    const full = join(dir, "f.mp4"), made = join(dir, "m.mp4"), out = join(dir, "o.mp4");
    sh("-f", "lavfi", "-i", "color=c=0x303030:s=180x320:r=30:d=6", "-pix_fmt", "yuv420p", full); sh("-f", "lavfi", "-i", "color=c=0xC0C0C0:s=180x320:r=24:d=2.1", "-pix_fmt", "yuv420p", made);
    assert.equal(hookSnap({}), false); assert.equal(await joinHook({ full, made, at: 1, frames: 48, fps: 30, target: out }), 6);
    assert.ok(grey(out, 29) < 80 && grey(out, 30) > 160 && grey(out, 89) > 160 && grey(out, 90) < 80);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
