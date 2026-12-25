import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cutClip, ffmpeg } from "../src/studio-clips.js";

// Dec 25 2026: a run kept every finished clip in the temp folder until it ended (610 MB for a 20-clip run, of the
// server's 2 GB), although each was already stored in the library.
test("a stored clip leaves nothing behind in the run's folder", async () => {
  const src = await mkdtemp(join(tmpdir(), "clip-src-test-")), dir = await mkdtemp(join(tmpdir(), "clip-dir-test-"));
  try {
    const video = join(src, "in.mp4");
    await ffmpeg(["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=s=360x640:r=30:d=6", "-f", "lavfi", "-i", "sine=f=440:d=6", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", video], { timeoutMs: 60_000 });
    const uploads: Array<[string, number]> = [];
    const q: any = { select: () => q, eq: () => q, neq: () => q, limit: async () => ({ data: [], error: null }), maybeSingle: async () => ({ data: null, error: null }), insert: async () => ({ error: null }) };
    const sb: any = { from: () => q, rpc: async () => ({ data: { files: 0, bytes: 0 }, error: null }),
      storage: { from: (b: string) => ({ upload: async (_k: string, body: Buffer) => { uploads.push([b, body.length]); return { error: null }; }, remove: async () => ({}) }) } };
    const ctx: any = { sb, u: "u1", dir, src: { video, audio: null, proxy: null, width: 360, height: 640, fps: 30 }, format: "vertical", length: "standard", collectionId: "c1", jobId: "j1", sourceTitle: "t", deps: { env: {}, log: () => {} } };
    const m: any = { rank: 1, start: 1, end: 5, title: "One", hook: "h", why: "w", score: 80, tags: [], transcript: "", words: [] };
    const r = await cutClip(ctx, m);
    assert.ok(r.bytes > 0);
    assert.deepEqual(uploads.map(([b]) => b), ["studio-uploads", "studio-outputs"]);
    assert.equal(uploads[0][1], r.bytes, "the whole clip was stored");
    assert.ok(uploads[1][1] > 0, "and its still");
    assert.deepEqual(await readdir(dir), []);
  } finally { await rm(src, { recursive: true, force: true }); await rm(dir, { recursive: true, force: true }); }
});
