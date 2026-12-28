import test from "node:test"; import assert from "node:assert/strict"; import http from "node:http";
import { mkdtemp, readFile, access } from "node:fs/promises"; import { join } from "node:path"; import { tmpdir } from "node:os";
import { storageToFile } from "../src/storage-file.js";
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
