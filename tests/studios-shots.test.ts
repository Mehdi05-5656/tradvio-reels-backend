import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { projectShots, shotsKey } from "../src/studios-shots.js";
import { sceneCuts } from "../src/studios-gen-run.js";
import { fromUpload } from "../src/composition.js";

function fakeSb() {
  const files = new Map<string, string>(); const calls = { signed: 0, uploads: 0 };
  return { files, calls, storage: { from: (bucket: string) => ({
    download: async (key: string) => (files.has(`${bucket}/${key}`) ? { data: new Blob([files.get(`${bucket}/${key}`)!]), error: null } : { data: null, error: { message: "not found" } }),
    upload: async (key: string, body: Buffer) => { calls.uploads++; files.set(`${bucket}/${key}`, body.toString()); return { error: null }; },
    createSignedUrl: async (key: string) => { calls.signed++; return { data: { signedUrl: `https://signed/${bucket}/${key}` }, error: null }; },
  }) } } as any;
}

test("a video's shots are found once, cached beside the project, then read from the cache", async () => {
  const sb = fakeSb(); let decodes = 0;
  const p = { id: "p1", user_id: "u1", source_key: "u1/up/v.mp4", doc: { source: { bucket: "studio-uploads" } } };
  const comp = fromUpload({ key: "u1/up/v.mp4", bucket: "studio-uploads", seconds: 7.5, width: 720, height: 1280, fps: 30, has_audio: true } as any);
  const deps = { sceneCuts: async (input: string) => { decodes++; assert.equal(input, "https://signed/studio-uploads/u1/up/v.mp4"); return [1.5523, 3.6]; } };
  assert.deepEqual(await projectShots(sb, p, comp, deps), { m1: [1.552, 3.6] });
  assert.ok(sb.files.has(`studio-outputs/${shotsKey("u1", "p1", "m1", "u1/up/v.mp4")}`));
  assert.deepEqual(await projectShots(sb, p, comp, deps), { m1: [1.552, 3.6] });
  assert.equal(decodes, 1); assert.equal(sb.calls.uploads, 1);
});

test("the shot finder sees each cut in a three-shot clip at low resolution", { skip: !hasFfmpeg() }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "shots-")); const f = join(dir, "three.mp4");
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=24:duration=2", "-f", "lavfi", "-i", "mandelbrot=size=640x360:rate=24", "-f", "lavfi", "-i", "smptebars=size=640x360:rate=24:duration=2",
    "-filter_complex", "[1]trim=duration=2,setpts=PTS-STARTPTS[b];[0][b][2]concat=n=3:v=1[v]", "-map", "[v]", "-pix_fmt", "yuv420p", f]);
  const cuts = await sceneCuts(f, 6, 0.4, { width: 480 });
  assert.equal(cuts.length, 2, String(cuts)); assert.ok(Math.abs(cuts[0] - 2) < 0.1 && Math.abs(cuts[1] - 4) < 0.1, String(cuts));
});
function hasFfmpeg() { try { execFileSync("ffmpeg", ["-version"], { stdio: "ignore" }); return true; } catch { return false; } }

test("a short shot is padded forward-and-back to the engine minimum, starting on its own frames", { skip: !hasFfmpeg() }, async () => {
  const { padShot } = await import("../src/studios-gen-run.js");
  const dir = mkdtempSync(join(tmpdir(), "pad-")); const f = join(dir, "short.mp4"), orig = join(dir, "orig.mp4");
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=320x180:rate=24:duration=1.2", "-pix_fmt", "yuv420p", f]);
  execFileSync("cp", [f, orig]);
  const run = async (args: string[]) => { execFileSync("ffmpeg", args); };
  await padShot(run, f, 1.2, 3, join(dir, "tmp.mp4"));
  const d = Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", f]).toString());
  assert.ok(Math.abs(d - 3) < 0.06, String(d));
  // no hard cut in the padded clip (forward then back is continuous)
  assert.deepEqual(await sceneCuts(f, 3), []);
  const first = (file: string) => execFileSync("ffmpeg", ["-v", "error", "-i", file, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "gray", "-"]);
  const a = first(orig), b = first(f); let diff = 0; for (let i = 0; i < a.length; i++) diff += Math.abs(a[i] - b[i]);
  assert.ok(diff / a.length < 3, String(diff / a.length));
});
