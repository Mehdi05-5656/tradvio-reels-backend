import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import { registerStudio } from "../src/studio.js";
import { measured, measureVideo, piecesLength } from "../src/studio-length.js";

test("what ffprobe says, as a browser would: a phone's sideways file is turned, rubbish is nothing", () => {
  assert.deepEqual(measured(JSON.stringify({ streams: [{ width: 1920, height: 1080, side_data_list: [{ rotation: -90 }] }], format: { duration: "18.905" } })), { duration: 18.905, width: 1080, height: 1920 });
  assert.deepEqual(measured(JSON.stringify({ streams: [{ width: 1920, height: 1080, duration: "4.0" }], format: {} })), { duration: 4, width: 1920, height: 1080 });
  assert.deepEqual([measured("no"), measured("{}"), measured(JSON.stringify({ streams: [{ width: 2, height: 2 }], format: { duration: "N/A" } }))], [{}, {}, { width: 2, height: 2 }]);
});
test("on real files: a .mov is measured, a file that is no video is nothing and says so", async () => {
  const dir = mkdtempSync(join(tmpdir(), "len-")), mov = join(dir, "a.mov"), bad = join(dir, "b.mov"), said: string[] = [];
  try {
    execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "color=gray:s=90x160:r=30:d=3", "-pix_fmt", "yuv420p", mov]); writeFileSync(bad, "not a video");
    assert.deepEqual(await measureVideo(mov), { duration: 3, width: 90, height: 160 });
    assert.deepEqual(await measureVideo(bad, (l) => said.push(l)), {}); assert.match(said[0], /could not be read/);
    writeFileSync(bad, `#EXTM3U\n#EXT-X-TARGETDURATION:3\n#EXTINF:3,\n${mov}\n#EXT-X-ENDLIST\n`); assert.deepEqual(await measureVideo(bad), {}, "a playlist is not followed");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("a video saved in small pieces is measured from its head and tail; any other file is left to ffprobe", async () => {
  const dir = mkdtempSync(join(tmpdir(), "len-")), f = join(dir, "a.mp4");
  const at = async (...x: string[]) => { execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=s=160x284:r=30:d=7", "-f", "lavfi", "-i", "sine=440:d=7", "-pix_fmt", "yuv420p", "-g", "30", "-c:a", "aac", ...x, f]); const b = readFileSync(f); return piecesLength(b.length, async (o, n) => new Uint8Array(b.subarray(o, o + n))); };
  try {
    for (const flags of ["frag_keyframe+empty_moov", "frag_keyframe+empty_moov+default_base_moof", "frag_keyframe+empty_moov+separate_moof", "cmaf"]) assert.deepEqual(await at("-movflags", flags), { duration: 7, width: 160, height: 284 }, flags);
    assert.deepEqual(await at(), {}); assert.deepEqual(await piecesLength(9, async () => new Uint8Array(9)), {});
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

const U = "11111111-1111-4111-8111-111111111111", A = "22222222-2222-4222-8222-222222222222";
async function server(t: any, kind: string, kept: any = null) {
  const saved: any[] = [], asked: string[] = [], row: any = { id: A, user_id: U, kind, name: "a.mov", bytes: 9, status: "uploading", object_key: `${U}/${A}.mov`, probe: kept };
  const q = (): any => { const o: any = { select: () => o, eq: () => o, order: () => o, limit: async () => ({ data: kept === "same" ? [{ ...row, probe: {} }] : [], error: null }), update: (v: any) => { saved.push(v); Object.assign(row, v); return o; }, maybeSingle: async () => ({ data: row, error: null }), single: async () => ({ data: row, error: null }) }; return o; };
  const sb: any = { from: q, storage: { from: () => ({ list: async () => ({ data: [{ name: `${A}.mov`, metadata: { size: 9 } }], error: null }), createSignedUrl: async (k: string) => ({ data: { signedUrl: `https://s/${k}` }, error: null }), createSignedUrls: async () => ({ data: [], error: null }) }) } };
  const app = express(); app.use(express.json()); app.use((req: any, _r, next) => { req.auth = { user_id: U, email: "ann@synthetic.invalid" }; req.profile = { role: "user", user_id: U }; next(); });
  registerStudio(app, () => sb, { stripe: null, env: {}, log: () => undefined, measure: async (url: string) => { asked.push(url); return { duration: 18.9, width: 720, height: 1280 }; } } as any);
  const s = app.listen(0); t.after(() => s.close()); await new Promise((r) => s.once("listening", r));
  return { saved, asked, done: (probe: any) => fetch(`http://127.0.0.1:${(s.address() as any).port}/api/studio/assets/${A}/complete`, { method: "POST", headers: { "content-type": "application/json", "x-test-user": U }, body: JSON.stringify({ probe }) }).then(async (r) => ({ status: r.status, body: await r.json() as any })) };
}
test("an upload the browser could not measure is measured here; one it could is left alone, and a picture too", async (t) => {
  const a = await server(t, "video"), r = await a.done({}); assert.equal(r.status, 200, JSON.stringify(r.body)); assert.deepEqual(a.asked, [`https://s/${U}/${A}.mov`]); assert.equal(a.saved[0].probe.duration, 18.9);
  const b = await server(t, "video"); await b.done({ duration: 4 }); assert.deepEqual(b.asked, []); assert.equal(b.saved[0].probe.duration, 4);
  const c = await server(t, "image"); await c.done({}); assert.deepEqual(c.asked, []);
});
