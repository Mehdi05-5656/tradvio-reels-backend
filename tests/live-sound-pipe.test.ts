import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fetchSound } from "../src/studio-live-clips.js";
import { forgetMediaLists } from "../src/hls-stretch.js";
import { probeLocal } from "../src/studio-clips.js";

// Dec 31 2026: five hours of a stream's source rung, fetched side by side for their sound, filled the temp folder.
const has = spawnSync("ffmpeg", ["-version"]).status === 0;
async function recording(kind: "mpegts" | "fmp4") {
  const dir = await mkdtemp(join(tmpdir(), "sound-pipe-"));
  const r = spawnSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=320x180:r=15", "-f", "lavfi", "-i", "sine=f=440", "-t", "24", "-c:v", "libx264", "-preset", "ultrafast", "-g", "30", "-c:a", "aac",
    "-f", "hls", "-hls_time", "4", "-hls_list_size", "0", "-hls_segment_type", kind, join(dir, "i.m3u8")], { encoding: "utf8", cwd: dir });
  assert.equal(r.status, 0, r.stderr);
  let asked = 0, slow = 0;
  const srv = createServer(async (q, s) => { const n = q.url!.slice(1); if (!n.endsWith(".m3u8")) asked++; if (slow) await new Promise((ok) => setTimeout(ok, slow)); readFile(join(dir, n)).then((b) => s.end(b), () => { s.statusCode = 404; s.end(); }); });
  await new Promise<void>((ok) => srv.listen(0, "127.0.0.1", ok));
  forgetMediaLists();
  return { dir, url: `http://127.0.0.1:${(srv.address() as any).port}/i.m3u8`, asked: () => asked, slow: (ms: number) => { slow = ms; }, end: async () => { srv.closeAllConnections(); srv.close(); await rm(dir, { recursive: true, force: true }); } };
}
for (const kind of ["mpegts", "fmp4"] as const) test(`a stretch's sound (${kind}) is the length asked for, and only the sound is written`, { skip: !has }, async () => {
  const rec = await recording(kind), out = await mkdtemp(join(tmpdir(), "sound-out-"));
  try {
    const seen = new Set<string>(); const look = setInterval(() => { void readdir(out).then((l) => l.forEach((n) => seen.add(n))); }, 5);
    await fetchSound(rec.url, 6, 10, join(out, "h.mp3"));
    clearInterval(look);
    assert.ok(Math.abs((await probeLocal(join(out, "h.mp3"))).seconds - 10) < 0.3);
    assert.deepEqual([...new Set([...seen, ...await readdir(out)])], ["h.mp3"]);
  } finally { await rec.end(); await rm(out, { recursive: true, force: true }); }
});
test("the guard's stop ends the download at once and asks for nothing more", { skip: !has }, async () => {
  const rec = await recording("mpegts"), out = await mkdtemp(join(tmpdir(), "sound-out-"));
  try {
    rec.slow(300);
    const stop = new AbortController(); setTimeout(() => stop.abort(), 700);
    const t = Date.now();
    await assert.rejects(fetchSound(rec.url, 0, 24, join(out, "h.mp3"), stop.signal));
    assert.ok(Date.now() - t < 3000);
    const n = rec.asked(); await new Promise((ok) => setTimeout(ok, 700)); assert.equal(rec.asked(), n);
  } finally { await rec.end(); await rm(out, { recursive: true, force: true }); }
});
