import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import { registerStudio } from "../src/studio.js";
import { FILE_WORDS, kindOf, lookAtFile, lookAtLink } from "../src/studio-file-check.js";

const look = (b: Uint8Array) => lookAtFile(b.length, async (o, n) => b.subarray(o, o + n));
const dir = mkdtempSync(join(tmpdir(), "chk-")); test.after(() => rmSync(dir, { recursive: true, force: true }));
const make = (name: string, ...more: string[]) => { const f = join(dir, name); execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=s=160x284:r=30:d=3", "-pix_fmt", "yuv420p", ...more, f]); return new Uint8Array(readFileSync(f)); };
const mp4 = make("a.mp4"), front = make("b.mp4", "-movflags", "+faststart");

test("good files of every kind we take are fine: index at the end, at the front, in pieces, MOV", async () => {
  for (const b of [mp4, front, make("c.mov"), make("d.mp4", "-movflags", "frag_keyframe+empty_moov")]) assert.deepEqual(await look(b), { kind: "mp4" });
});
test("a video that stopped part way is incomplete, wherever its index is; a few bytes short still plays", async () => {
  assert.equal((await look(mp4.subarray(0, mp4.length * 0.8 | 0))).problem, "file_incomplete");
  const cut = await look(front.subarray(0, front.length * 0.89 | 0)); assert.equal(cut.problem, "file_incomplete"); assert.ok(cut.missing! > 0);
  const near = await look(front.subarray(0, front.length - 9)); assert.deepEqual([near.problem, near.missing], [undefined, 9]);
  assert.equal((await look(front.subarray(0, 400))).problem, "file_incomplete", "cut inside the index");
});
test("pictures, a zip, a web page and an empty file are told apart", async () => {
  const b = (t: string) => new Uint8Array(Buffer.from(t.padEnd(64, "\0"), "latin1"));
  for (const t of ["RIFF\x10\0\0\0WEBPVP8 ", "\0\0\0\x18ftypheic", "\0\0\0\x1cftypavif", "\xff\xd8\xff\xe0", "\x89PNG\r\n\x1a\n", "GIF89a", "II*\0"]) assert.equal((await look(b(t))).problem, "file_is_picture", t);
  for (const t of ["PK\x03\x04", "<!DOCTYPE html>", "{\"a\":1}"]) assert.equal((await look(b(t))).problem, "file_not_video", t);
  assert.equal((await look(new Uint8Array())).problem, "file_empty"); assert.equal(kindOf(b("\x1a\x45\xdf\xa3")), "webm");
  for (const w of Object.values(FILE_WORDS)) assert.ok(w.length < 130 && !w.includes("\u2014"));
});
test("sound with no picture is told apart, a silent video is fine", async () => {
  const f = join(dir, "s.mp4"); execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "sine=440:d=3", "-c:a", "aac", f]);
  assert.equal((await look(new Uint8Array(readFileSync(f)))).problem, "file_no_picture"); assert.equal((await look(mp4)).problem, undefined);
  const both = join(dir, "both.mp4"); execFileSync("ffmpeg", ["-v", "error", "-y", "-i", f, "-i", join(dir, "a.mp4"), "-map", "0:a", "-map", "1:v", "-c", "copy", both]);
  assert.equal((await look(new Uint8Array(readFileSync(both)))).problem, undefined, "the sound listed first");
});
test("a part we do not know gives no verdict", async () => {
  const b = new Uint8Array(Buffer.concat([Buffer.from(mp4.subarray(0, 32)), Buffer.from("\0\0\0\x10abcd", "latin1"), Buffer.alloc(200)])); assert.equal((await look(b)).problem, undefined);
});
test("over a link: parts only, and no verdict when storage does not answer", async (t) => {
  let sent = 0; const s = createServer((q, r) => { if (q.url === "/no") { r.writeHead(500); return r.end(); } const [a, z] = q.headers.range!.slice(6).split("-").map(Number), p = front.subarray(a, z + 1); sent += p.length; r.writeHead(206); r.end(p); }).listen(0); t.after(() => s.close()); await new Promise((r) => s.once("listening", r));
  const at = `http://127.0.0.1:${(s.address() as any).port}`;
  assert.deepEqual(await lookAtLink(at, front.length), { kind: "mp4" }); assert.ok(sent < 12_000 && sent < front.length); assert.equal(await lookAtLink(at + "/no", front.length), null);
});

const U = "11111111-1111-4111-8111-111111111111", A = "22222222-2222-4222-8222-222222222222";
async function complete(t: any, verdict: any, over: any = {}) {
  const saved: any[] = [], removed: string[] = [], formats: any[] = []; let looked = 0;
  const row: any = { id: A, user_id: U, kind: "video", name: "a.mp4", bytes: 9, status: "uploading", object_key: `${U}/${A}.mp4`, probe: null, ...over };
  const q = (): any => { const o: any = { select: () => o, eq: () => o, order: () => o, error: null, update: (v: any) => { saved.push(v); Object.assign(row, v); return o; }, maybeSingle: async () => ({ data: { ...row }, error: null }), single: async () => ({ data: row, error: null }) }; return o; };
  const sb: any = { from: q, storage: { from: () => ({ list: async () => ({ data: [{ name: `${A}.mp4`, metadata: { size: 9 } }], error: null }), createSignedUrl: async (k: string) => ({ data: { signedUrl: `https://s/${k}` }, error: null }), createSignedUrls: async () => ({ data: [], error: null }), remove: async (k: string[]) => { removed.push(...k); return { error: null }; } }) } };
  const app = express(); app.use(express.json()); app.use((req: any, _r, next) => { req.auth = { user_id: U, email: "ann@synthetic.invalid" }; req.profile = { role: "user", user_id: U }; next(); });
  registerStudio(app, () => sb, { stripe: null, env: {}, log: () => undefined, look: async () => { looked++; return verdict; }, measure: async (_u: string, _l: any, f: any) => { formats.push(f); return { duration: 5 }; } } as any);
  const s = app.listen(0); t.after(() => s.close()); await new Promise((r) => s.once("listening", r));
  const r = await fetch(`http://127.0.0.1:${(s.address() as any).port}/api/studio/assets/${A}/complete`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  return { status: r.status, body: await r.json() as any, saved, removed, formats, looked };
}
test("the route: a wrong file is answered in words and not kept; a good, an unread and an older one go on", async (t) => {
  const bad = await complete(t, { kind: "mp4", missing: 90, problem: "file_incomplete" });
  assert.equal(bad.status, 422); assert.deepEqual([bad.body.error, bad.body.detail], ["file_incomplete", FILE_WORDS.file_incomplete]); assert.equal(bad.saved[0].status, "deleted"); assert.deepEqual(bad.removed, [`${U}/${A}.mp4`]);
  for (const v of [{ kind: "mp4" }, null]) { const r = await complete(t, v); assert.equal(r.status, 200, JSON.stringify(r.body)); assert.deepEqual([r.saved[0].status, r.removed.length, r.formats[0]], ["ready", 0, "mov"]); }
  assert.deepEqual((await complete(t, { kind: "webm" })).formats, ["matroska"]);
  const kept = await complete(t, { problem: "file_incomplete" }, { status: "ready" }); assert.deepEqual([kept.status, kept.looked, kept.removed.length], [200, 0, 0], "a video already kept is never thrown out");
  const pic = await complete(t, { problem: "file_incomplete" }, { kind: "image" }); assert.deepEqual([pic.status, pic.looked], [200, 0]);
});
