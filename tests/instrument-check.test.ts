// Dec 27 2026: the seven customer runs that came back "recast_failed", replayed against the checks. No engine is called.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rename, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { customerReason, engineReason, featureOf, fitInputs, lengthProblem, lookAt, padTo, voiceSeconds, VOICES_TOTAL_S } from "../src/instrument-check.js";
import { quoteInstrument } from "../src/studio-instruments.js";
import { PLANS } from "../src/studio.js";

const ff = (...a: string[]) => execFileSync("ffmpeg", ["-v", "error", "-y", ...a]);
const O3 = "kling-video/o3/video-edit";

test("lengths: a 26 s video for a model that takes 15.5 is said with the way out; others are left alone", () => {
  const p = lengthProblem(O3, "Kling O3", 26.13)!;
  assert.equal(p.code, "input_too_long"); assert.equal(p.keep, 15); assert.match(p.message, /3 to 15\.5 seconds; yours is 26\.1/); assert.match(p.message, /first 15 seconds/);
  assert.equal(lengthProblem(O3, "x", 1.2)!.code, "input_too_short"); assert.equal(lengthProblem(O3, "x", 15.5), null); assert.equal(lengthProblem(O3, "x", null), null);
  assert.equal(lengthProblem("bytedance/seedance-2.5/video-edit", "x", 400), null, "it shortens a long one itself");
});
test("shapes: the two real logos grow, an ordinary picture and other models do not", () => {
  for (const [w, h, path] of [[1845, 537, O3], [2172, 724, "ideogram/v4.0"], [400, 1600, O3]] as const) { const s = padTo(path, w, h)!; assert.ok(s.width >= w && s.height >= h); assert.ok(Math.max(s.width / s.height, s.height / s.width) <= 2.8); }
  assert.equal(padTo(O3, 1080, 1920), null); assert.equal(padTo("bytedance/seedance-2.5/video-edit", 1845, 537), null);
});
test("files: a picture named .mp4 is seen for what it is; a wide see-through logo is padded see-through; a long video is cut when agreed", async () => {
  const dir = await mkdtemp(join(tmpdir(), "chk-")), png = join(dir, "a.png"), fake = join(dir, "a.mp4"), logo = join(dir, "logo.png"), long = join(dir, "long.mp4"), mj = join(dir, "real.avi");
  ff("-f", "lavfi", "-i", "color=red:s=1248x1872", "-frames:v", "1", png); await rename(png, fake);
  ff("-f", "lavfi", "-i", "color=blue:s=200x100,format=rgba,pad=1845:537:800:200:color=black@0", "-frames:v", "1", logo);
  ff("-f", "lavfi", "-i", "testsrc=s=320x568:r=10:d=26", "-f", "lavfi", "-i", "sine=d=26", "-shortest", "-pix_fmt", "yuv420p", long);
  ff("-f", "lavfi", "-i", "testsrc=s=320x240:r=10:d=2", "-c:v", "mjpeg", mj);
  assert.equal((await lookAt(fake))!.still, true); assert.equal((await lookAt(long))!.still, false); assert.equal((await lookAt(mj))!.still, false, "a real motion-JPEG video is a video"); assert.equal(await lookAt(join(dir, "none")), null);
  const sent: Array<{ b: Buffer; type: string }> = [], put = async (b: Buffer, type: string) => { sent.push({ b, type }); return `https://cdn/${sent.length}`; };
  const base = { path: O3, title: "Kling O3", job: "j", fields: { video_urls: "video", image_urls: "image" } };
  const urls = new Map([["v", long], ["l", logo]]);
  await fitInputs({ put }, { ...base, inputs: { video_urls: ["v"], image_urls: ["l"] }, urls, trim: 15 });
  assert.deepEqual([...urls.values()], ["https://cdn/1", "https://cdn/2"]);
  const cut = join(dir, "cut.mp4"), pad = join(dir, "pad.png"); await writeFile(cut, sent[0].b); await writeFile(pad, sent[1].b);
  const c = (await lookAt(cut))!, p = (await lookAt(pad))!; assert.ok(Math.abs(c.seconds - 15) < 0.2, String(c.seconds)); assert.ok(p.width / p.height <= 2.5 && p.width === 1846, JSON.stringify(p));
  assert.match(execFileSync("ffprobe", ["-v", "error", "-show_entries", "stream=codec_type", "-of", "csv=p=0", cut]).toString(), /audio/, "its sound is kept");
  const raw = execFileSync("ffmpeg", ["-v", "error", "-i", pad, "-f", "rawvideo", "-pix_fmt", "rgba", "-"], { maxBuffer: 1e8 }); assert.equal(raw[3], 0, "still see-through");
  await assert.rejects(fitInputs({ put }, { ...base, inputs: { video_urls: ["f"] }, urls: new Map([["f", fake]]) }), (e: any) => e.code === "input_kind" && /is a picture/.test(e.message));
  await assert.rejects(fitInputs({ put }, { ...base, inputs: { video_urls: ["v"] }, urls: new Map([["v", long]]) }), (e: any) => e.code === "input_too_long");
  // unreadable, or our own copy failing: sent as it was
  const as = new Map([["l", logo], ["x", "/no/such"]]); await fitInputs({ put: async () => { throw new Error("down"); } }, { ...base, inputs: { image_urls: ["l"], video_urls: ["x"] }, urls: as });
  assert.deepEqual([...as.values()], [logo, "/no/such"]);
});
test("the price: said before anything is taken; with the trim agreed it is priced for the trimmed length", async () => {
  const q = (seconds: number | null, trim?: boolean, still = false) => quoteInstrument({ env: { HIGGSFIELD_API_KEY: "id:secret", STUDIO_INSTRUMENTS_ENABLED: "true" }, lookAt: async () => ({ width: 1, height: 1, seconds: 0, still }), fetch: (async () => new Response("{}", { status: 500 })) as any }, PLANS as any,
    { endpoint: O3, params: { prompt: "make it night" }, inputs: { video_urls: ["11111111-1111-4111-8111-111111111111"] }, trim }, async (ids) => new Map(ids.map((i) => [i, { url: "https://x/y", kind: "video", seconds }])), { preview: true });
  await assert.rejects(q(26.13), (e: any) => e.code === "input_too_long"); await assert.rejects(q(null, false, true), (e: any) => e.code === "input_kind");
  const cut = await q(26.13, true), short = await q(15); assert.equal(cut.options.trim, 15); assert.equal(cut.credits, short.credits); assert.equal((short.options as any).trim, undefined);
});
test("reasons: the real answers in words, never the host's name; three voices fit where they were refused", () => {
  const said = engineReason({ error: "The image dimensions or aspect ratio are not supported by this model. Resize the image and try again." });
  assert.match(customerReason("Kling O3", "failed", said), /shape or size/); assert.match(customerReason("Wan 3.0", "failed", "The total duration of your reference audio files exceeds this model's limit."), /sound sent to Wan 3\.0 was longer/);
  assert.match(customerReason("Ideogram 4", "failed", "Generation failed"), /gave no reason/); assert.match(customerReason("Seedance 2.5", "nsfw", ""), /content rules/);
  for (const n of [1, 2, 3, 4, 5]) assert.ok(voiceSeconds(n) * n <= VOICES_TOTAL_S); assert.equal(voiceSeconds(2), 6, "two voices go as they always did"); assert.equal(voiceSeconds(3), 3.9, "a cut file comes out a little long: 3 x 3.95 stays under 12");
  assert.equal(featureOf("instrument", { shorts: {} }), "AI Shorts"); assert.equal(featureOf("instrument", { studios: {} }), "Editing Studios");
});
