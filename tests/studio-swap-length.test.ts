// Dec 17 2026, real files (ffmpeg): the second renderer's length handling end to end. The renderer is stood in for by what
// it measurably does (24 fps, the largest 4n+1 frames: 12.000 s came back as 285 frames on live job 0d4f1f32). The person's
// clip must come back whole: the picture within a frame of it, the sound exactly the original. No network, no paid call.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { prescaleSource, padClip, fitClip, muxAudio, probeTracks } from "../src/studio-recast.js";
import { renderPadSeconds } from "../src/studio-swap-fal.js";

const hasFfmpeg = (() => { try { execFileSync("ffmpeg", ["-version"]); return true; } catch { return false; } })();
const ff = (a: string[]) => execFileSync("ffmpeg", ["-v", "error", "-nostdin", "-y", ...a]);
const pcm = (f: string, t: number) => { const b = execFileSync("ffmpeg", ["-v", "error", "-i", f, "-t", String(t), "-vn", "-ac", "1", "-ar", "8000", "-f", "s16le", "-"], { maxBuffer: 1 << 28 }); return new Int16Array(b.buffer, b.byteOffset, b.length / 2); };
const corr = (a: Int16Array, b: Int16Array) => { const n = Math.min(a.length, b.length); let ab = 0, aa = 0, bb = 0; for (let i = 0; i < n; i++) { ab += a[i] * b[i]; aa += a[i] * a[i]; bb += b[i] * b[i]; } return ab / Math.sqrt(aa * bb || 1); };

test("second renderer: a 12.000 s / 7.3 s / 29.9 s clip comes back whole, the person's own sound under it", { skip: !hasFfmpeg && "needs ffmpeg" }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "swap-length-"));
  try {
    for (const [secs, fps] of [[12, "30"], [7.3, "24"], [29.9, "30000/1001"]] as const) {
      const f = (n: string) => join(dir, `${secs}-${n}.mp4`);
      ff(["-f", "lavfi", "-i", `testsrc2=size=360x640:rate=${fps}:duration=${secs}`, "-f", "lavfi", "-i", `aevalsrc=0.4*sin(2*PI*(200+300*t)*t)+0.3*lt(mod(t\\,0.1)\\,0.005):s=44100:d=${secs}`, "-shortest", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", f("src")]);
      await prescaleSource(f("src"), f("scaled"), secs);
      await padClip(f("scaled"), f("padded"), secs + renderPadSeconds(secs));
      const inFrames = Math.floor(((await probeTracks(f("padded")))!.v_seconds ?? 0) * 24 + 1e-6), keep = inFrames - ((inFrames - 1) % 4);
      ff(["-i", f("padded"), "-vf", "fps=24", "-frames:v", String(keep), "-af", `atrim=0:${(keep / 24).toFixed(4)}`, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", f("raw")]);
      assert.ok(keep >= Math.ceil(secs * 24 - 1e-6), `${secs} s: the renderer's ${keep} frames cover the clip`);
      await fitClip(f("raw"), f("pic"), secs);
      await muxAudio(f("pic"), f("src"), f("out"), secs);
      const o = (await probeTracks(f("out")))!;
      assert.ok(Math.abs((o.v_seconds ?? 0) - secs) <= 1 / 24 + 1e-6, `${secs} s: picture ${o.v_seconds}`);
      assert.ok(Math.abs((o.a_seconds ?? 0) - secs) <= 0.03, `${secs} s: sound ${o.a_seconds}`);
      assert.ok(corr(pcm(f("src"), secs), pcm(f("out"), secs)) > 0.99, `${secs} s: the original sound, in place`);
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
});
