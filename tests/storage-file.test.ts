import test from "node:test"; import assert from "node:assert/strict"; import http from "node:http";
import { mkdtemp, readFile, access } from "node:fs/promises"; import { join } from "node:path"; import { tmpdir } from "node:os";
import { noLinks, storageToFile, storedVideo } from "../src/storage-file.js";
test("a stored file goes to disk without being held; a short or refused one is an error and leaves nothing", async () => {
  const MB = Buffer.alloc(1 << 20, 7), N = 300;
  const s = http.createServer(async (q, r) => {
    if (q.url === "/no") { r.statusCode = 404; return r.end("x"); }
    r.setHeader("content-length", N * MB.length);
    for (let i = 0; i < N; i++) { if (q.url === "/short" && i === 3) return r.destroy(); if (!r.write(MB)) await new Promise((k) => r.once("drain", k)); }
    r.end();
  });
  await new Promise<void>((k) => s.listen(0, k)); const at = `http://127.0.0.1:${(s.address() as any).port}`;
  const sb: any = { storage: { from: () => ({ createSignedUrl: async (k: string) => ({ data: { signedUrl: `${at}/${k}` } }) }) } };
  const dir = await mkdtemp(join(tmpdir(), "sf-")), f = join(dir, "a"); const base = process.memoryUsage().arrayBuffers; let top = 0;
  const t = setInterval(() => { top = Math.max(top, process.memoryUsage().arrayBuffers - base); }, 5);
  assert.equal(await storageToFile(sb, "b", "ok", f), N * MB.length); clearInterval(t);
  assert.ok(top < 100 * MB.length, `held ${Math.round(top / 1e6)} MB`);
  await assert.rejects(storageToFile(sb, "b", "short", join(dir, "s"))); await assert.rejects(access(join(dir, "s"))); await assert.rejects(storageToFile(sb, "b", "no", join(dir, "n")), /404/);
  const plain: any = { storage: { from: () => ({ download: async () => ({ data: new Blob(["hi"]) }) }) } };
  await storageToFile(plain, "b", "k", f); assert.equal(await readFile(f, "utf8"), "hi"); s.close();
});
test("a big stored video is read in place, a small one is copied, and links never reach an error text", async () => {
  const seen: string[] = []; let total = 1_611_000_000, status = 206;
  const f: any = async (_u: string, o: any = {}) => { seen.push(o.headers?.range ?? "whole");
    return o.headers?.range ? new Response("x", { status, headers: { "content-range": `bytes 0-0/${total}` } }) : new Response("small video"); };
  const sb: any = { storage: { from: () => ({ createSignedUrl: async (k: string) => ({ data: { signedUrl: `https://files.example/${k}?token=secret` } }) }) } };
  const dir = await mkdtemp(join(tmpdir(), "sv-")), t = join(dir, "v.mp4");
  assert.equal(await storedVideo(sb, "b", "big.mp4", t, { fetch: f }), "https://files.example/big.mp4?token=secret");
  assert.deepEqual(seen, ["bytes=0-0"]); await assert.rejects(access(t)); // one byte asked for, nothing written
  total = 5_000_000; assert.equal(await storedVideo(sb, "b", "small.mp4", t, { fetch: f }), t); assert.equal(await readFile(t, "utf8"), "small video");
  status = 404; await assert.rejects(storedVideo(sb, "b", "gone.mp4", t, { fetch: f }), /404/);
  assert.equal(noLinks("Error opening https://files.example/big.mp4?token=secret: refused"), "Error opening [link] refused");
});
