import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fetchSound } from "../src/studio-live-clips.js";
import { forgetMediaLists, gatherStretch, sectionBreaks } from "../src/hls-stretch.js";
import { probeLocal } from "../src/studio-clips.js";

// Dec 31 2026: a 5.7-hour Twitch recording in three sections (the broadcast dropped twice) was refused by our reader, and
// the old way timed out after 4 minutes on every window.
const has = spawnSync("ffmpeg", ["-version"]).status === 0;
const run = (args: string[], cwd: string) => { const r = spawnSync("ffmpeg", ["-v", "error", "-y", ...args], { encoding: "utf8", cwd }); assert.equal(r.status, 0, r.stderr); };
/** 12 s, then 12 s more whose own clock is 4 s ahead, or starts again at 0; a beep starts at 16 s of the recording. */
async function sections(o: { otherInit?: boolean; clock?: "ahead" | "again" } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "sections-")), drop = o.clock === "again" ? 0 : 4;
  const part = (n: string, sound: string, t: number, rate: string) => run(["-f", "lavfi", "-i", `testsrc2=s=160x90:r=15:d=${t}`, "-f", "lavfi", "-i", sound, "-t", String(t), "-c:v", "libx264", "-preset", "ultrafast", "-g", "30", "-sc_threshold", "0", "-c:a", "aac", "-ar", rate,
    "-f", "hls", "-hls_time", "4", "-hls_list_size", "0", "-hls_segment_type", "fmp4", "-hls_fmp4_init_filename", `${n}-init.mp4`, "-hls_segment_filename", `${n}%d.m4s`, `${n}.m3u8`], dir);
  part("a", "anullsrc=r=48000:cl=mono", 12, "48000");
  part("b", `aevalsrc='if(gte(t,${drop * 4 + 4}),0.5*sin(2*PI*440*t),0)':s=48000`, drop * 4 + 12, o.otherInit ? "44100" : "48000");
  if (!o.otherInit) await writeFile(join(dir, "b-init.mp4"), await readFile(join(dir, "a-init.mp4"))); // (as Twitch has it: the same bytes)
  const body = async (n: string) => (await readFile(join(dir, `${n}.m3u8`), "utf8")).split("\n").filter((l) => /^#EXTINF|^#EXT-X-MAP|^[^#]/.test(l)).filter((l, i) => n === "a" || i === 0 || i > drop * 2).join("\n");
  await writeFile(join(dir, "i.m3u8"), `#EXTM3U\n#EXT-X-VERSION:7\n#EXT-X-TARGETDURATION:4\n${await body("a")}\n#EXT-X-DISCONTINUITY\n${await body("b")}\n#EXT-X-ENDLIST\n`);
  const srv = createServer((q, s) => { readFile(join(dir, q.url!.slice(1))).then((b) => s.end(b), () => { s.statusCode = 404; s.end(); }); });
  await new Promise<void>((ok) => srv.listen(0, "127.0.0.1", ok));
  forgetMediaLists();
  return { dir, url: `http://127.0.0.1:${(srv.address() as any).port}/i.m3u8`, end: async () => { srv.closeAllConnections(); srv.close(); await rm(dir, { recursive: true, force: true }); } };
}
const beepAt = (f: string) => { const r = spawnSync("ffmpeg", ["-v", "error", "-i", f, "-ac", "1", "-ar", "1000", "-f", "s16le", "-"], { maxBuffer: 1e8 }); const b = r.stdout; for (let i = 0; i + 1 < b.length; i += 2) if (Math.abs(b.readInt16LE(i)) > 3000) return i / 2000; return -1; };

test("a stretch over the place where the broadcast dropped keeps its length and its words' times", { skip: !has }, async () => {
  const rec = await sections();
  try {
    await fetchSound(rec.url, 6, 14, join(rec.dir, "over.mp3"));
    const got = (await probeLocal(join(rec.dir, "over.mp3"))).seconds;
    assert.ok(Math.abs(got - 14) < 0.4, `${got} s, not 14`);
    assert.ok(Math.abs(beepAt(join(rec.dir, "over.mp3")) - 10) < 0.25, `beep at ${beepAt(join(rec.dir, "over.mp3"))}, not 10`);
    await fetchSound(rec.url, 14, 6, join(rec.dir, "after.mp3"));
    assert.ok(Math.abs(beepAt(join(rec.dir, "after.mp3")) - 2) < 0.25);
    const [b, ...more] = await sectionBreaks(rec.url);
    assert.ok(Math.abs(b - 12) < 0.2); assert.equal(more.length, 0);
  } finally { await rec.end(); }
});
test("sections whose init segments differ are not joined; each is still read by itself", { skip: !has }, async () => {
  const rec = await sections({ otherInit: true });
  try {
    assert.equal(await gatherStretch(rec.url, 6, 12, join(rec.dir, "x.ts")), null);
    assert.ok(await gatherStretch(rec.url, 14, 4, join(rec.dir, "y.ts")));
  } finally { await rec.end(); }
});
test("a clock that starts again after the break: the stretch over it is refused, never given with wrong times", { skip: !has }, async () => {
  const rec = await sections({ clock: "again" });
  try {
    await assert.rejects(fetchSound(rec.url, 6, 14, join(rec.dir, "over.mp3")), /could not be placed/);
    await fetchSound(rec.url, 14, 6, join(rec.dir, "after.mp3"));
    assert.ok(Math.abs(beepAt(join(rec.dir, "after.mp3")) - 2) < 0.25);
  } finally { await rec.end(); }
});
