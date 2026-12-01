import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { contentBox, cropTo, reframe } from "../src/studios-frame.js";
import { cameraPrompt } from "../src/studios-camera.js";
import { genBody, quoteGen } from "../src/studios-gen.js";
import { PLANS } from "../src/studio.js";

const ff = (...a: string[]) => execFileSync("ffmpeg", ["-v", "error", "-y", ...a]);
const dims = (f: string) => execFileSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "csv=p=0", f]).toString().trim();
const has = (() => { try { execFileSync("ffmpeg", ["-version"], { stdio: "ignore" }); return true; } catch { return false; } })();
const dir = mkdtempSync(join(tmpdir(), "frame-"));
const SRC = "testsrc2=size=1280x720:rate=24:duration=3";

test("finds the picture between black bars, with a caption in the top bar", { skip: !has }, async () => {
  const f = join(dir, "bars.mp4");
  ff("-f", "lavfi", "-i", SRC, "-vf", "scale=720:-2,pad=720:1280:0:300:black,drawbox=x=160:y=200:w=400:h=50:color=white@1:t=fill", "-pix_fmt", "yuv420p", f);
  const b = await contentBox(f);
  assert.ok(b && b.fill === "bars", JSON.stringify(b));
  assert.equal(b!.w, 720); assert.ok(Math.abs(b!.h - 406) <= 4 && Math.abs(b!.y - 300) <= 8, JSON.stringify(b));
});

test("finds the picture in a blurred fill and leaves a full frame alone", { skip: !has }, async () => {
  const f = join(dir, "blur.mp4"), full = join(dir, "full.mp4");
  ff("-f", "lavfi", "-i", SRC, "-filter_complex", "[0]split[a][b];[b]scale=720:1280:force_original_aspect_ratio=increase,crop=720:1280,boxblur=30:2[bg];[a]scale=720:-2[fg];[bg][fg]overlay=0:(H-h)/2", "-pix_fmt", "yuv420p", f);
  ff("-f", "lavfi", "-i", "testsrc2=size=720x1280:rate=24:duration=3", "-pix_fmt", "yuv420p", full);
  const b = await contentBox(f);
  assert.ok(b && b.fill === "blur" && Math.abs(b.h - 406) <= 4, JSON.stringify(b));
  assert.equal(await contentBox(full), null);
});

test("a take goes back in the frame: full size, the bars (and their caption) as they were", { skip: !has }, async () => {
  const f = join(dir, "bars2.mp4"), inner = join(dir, "inner.mp4"), take = join(dir, "take.mp4");
  ff("-f", "lavfi", "-i", SRC, "-vf", "scale=720:-2,pad=720:1280:0:300:black,drawbox=x=160:y=200:w=400:h=50:color=white@1:t=fill", "-pix_fmt", "yuv420p", f);
  const b = (await contentBox(f))!;
  await cropTo(f, b, inner);
  assert.equal(dims(inner), `${b.w},${b.h}`);
  ff("-f", "lavfi", "-i", "testsrc2=size=854x480:rate=24:duration=3", "-pix_fmt", "yuv420p", take); // the engine's take, its own size
  await reframe(take, b, f, 3);
  assert.equal(dims(take), "720,1280");
  // the caption in the top bar survives, white, and the bar around it stays black (grey pixels of one frame)
  const gray = (x: number, y: number, w: number, h: number) => { const raw = execFileSync("ffmpeg", ["-v", "error", "-i", take, "-vf", `crop=${w}:${h}:${x}:${y},format=gray`, "-frames:v", "1", "-f", "rawvideo", "-"]); return raw.reduce((t, v) => t + v, 0) / raw.length; };
  assert.ok(gray(200, 210, 300, 30) > 200, "caption kept");
  assert.ok(gray(20, 40, 680, 100) < 20, "bar kept black");
});

test("the blurred fill is made again from the take", { skip: !has }, async () => {
  const take = join(dir, "take2.mp4");
  ff("-f", "lavfi", "-i", "testsrc2=size=854x480:rate=24:duration=2", "-pix_fmt", "yuv420p", take);
  await reframe(take, { x: 0, y: 437, w: 720, h: 406, W: 720, H: 1280, fill: "blur" }, null, 2);
  assert.equal(dims(take), "720,1280");
});

test("a camera move passes its first frame as a reference picture", () => {
  assert.match(cameraPrompt("swing", true, { firstFrame: true }), /exactly the reference picture, which is the first frame of this video/);
  const q = quoteGen("camera", 5, PLANS);
  assert.deepEqual(genBody("seedance", "https://v", "P", q, { first_frame_url: "https://f.jpg" }).image_urls, ["https://f.jpg"]);
  assert.equal(genBody("seedance", "https://v", "P", q).image_urls, undefined);
});
