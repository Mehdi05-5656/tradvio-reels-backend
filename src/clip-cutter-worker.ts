// The machine's side of the remote clip cutter (clip-cutter-remote.ts): two steps, `look` and `render`, on Render Workflows
// (cutter/main.mjs registers them). It holds no key: it reads and writes one clip through links that expire, and runs
// the same ffmpeg commands as the backend's own cutter (studio-clips.ts), so a clip comes out the same either way.
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { createWriteStream } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { ASS_TOKEN, FONTS_TOKEN, type LookInput, type LookResult, type RemoteSource, type RenderInput, type RenderResult } from "./clip-cutter-remote.js";
import { ffmpeg, grabStills, mezzArgs, needsFraming, posterArgs, probeLocal, renderArgs, sampleTimes, sceneCutsLocal, sourceFps, type SourceInput } from "./studio-clips.js";

const safe = (e: unknown) => String((e as any)?.message ?? e).replace(/https?:\/\/\S+/g, "(link)").slice(0, 300); // links stay out of the log and the answer
async function again<T>(what: string, f: () => Promise<T>): Promise<T> {
  for (let k = 0; ; k++) { try { return await f(); } catch (e) { if (k >= 2) throw new Error(`${what}: ${safe(e)}`); await new Promise((ok) => setTimeout(ok, 1000 * (k + 1))); } }
}
const read = (url: string, file: string) => again("reading", async () => {
  const r = await fetch(url, { signal: AbortSignal.timeout(120_000) });
  if (!r.ok || !r.body) throw new Error(`answered ${r.status}`);
  await pipeline(Readable.fromWeb(r.body as any), createWriteStream(file));
});
const write = (url: string, body: Buffer, type: string) => again("writing", async () => {
  // (upsert: a repeat after a lost answer writes the same bytes again)
  const r = await fetch(url, { method: "PUT", headers: { "content-type": type, "x-upsert": "true" }, body: new Uint8Array(body), signal: AbortSignal.timeout(120_000) });
  if (!r.ok) throw new Error(`answered ${r.status}`);
});
async function inFolder<T>(work: (dir: string) => Promise<T>): Promise<T & { ms: number }> {
  const t0 = Date.now(), dir = await mkdtemp(join(tmpdir(), "cut-"));
  try { return { ...(await work(dir)), ms: Date.now() - t0 }; } catch (e) { throw new Error(safe(e)); } finally { await rm(dir, { recursive: true, force: true }).catch(() => undefined); }
}
const check = (p: { v: number }) => { if (p?.v !== 1) throw new Error("this cutter speaks version 1"); };
async function stretch(s: RemoteSource, start: number, seconds: number, dir: string): Promise<string> {
  const mezz = join(dir, "m.mp4"), base = { proxy: null, width: 0, height: 0, fps: null };
  let src: SourceInput;
  if (s.stream) src = { ...base, video: s.video, audio: null };
  else {
    const video = join(dir, "v"), audio = s.audio ? join(dir, "a.flac") : null;
    await Promise.all([read(s.video, video), audio ? read(s.audio!, audio) : null]);
    src = { ...base, video, audio, offset: s.offset, audioOffset: s.audioOffset };
  }
  await ffmpeg(mezzArgs(src, start, seconds, await sourceFps(src), mezz), { timeoutMs: 8 * 60_000 });
  return mezz;
}
export const look = (p: LookInput): Promise<LookResult> => inFolder(async (dir) => {
  check(p);
  const mezz = await stretch(p.src, p.start, p.seconds, dir), info = await probeLocal(mezz);
  if (!p.frame || !(info.w > 0 && info.h > 0) || !needsFraming(info.w, info.h)) return { info, looked: false, cuts: [], times: [] };
  const cuts = await sceneCutsLocal(mezz).catch(() => [] as number[]);
  const stills = await grabStills(mezz, sampleTimes(info.seconds || p.seconds, cuts), dir, "s");
  await write(p.stills, Buffer.from(JSON.stringify(stills.map((f) => f.jpg.toString("base64")))), "text/plain");
  return { info, looked: true, cuts, times: stills.map((f) => f.t) };
});
export const render = (p: RenderInput, fonts: string): Promise<RenderResult> => inFolder(async (dir) => {
  check(p);
  const ass = join(dir, "c.ass"), out = join(dir, "c.mp4"), still = join(dir, "p.jpg");
  const [mezz] = await Promise.all([stretch(p.src, p.start, p.seconds, dir), p.ass ? read(p.ass, ass) : null]);
  const graph = p.graph.replace(ASS_TOKEN, ass).replace(FONTS_TOKEN, fonts);
  await ffmpeg(renderArgs(mezz, graph, p.loud, out), { timeoutMs: 8 * 60_000 }).catch(() => ffmpeg(renderArgs(mezz, graph, p.af, out), { timeoutMs: 8 * 60_000 }));
  await ffmpeg(posterArgs(out, p.posterAt, still), { timeoutMs: 60_000 });
  const info = await probeLocal(out), bytes = (await stat(out)).size;
  await Promise.all([write(p.out, await readFile(out), "video/mp4"), write(p.still, await readFile(still), "image/jpeg")]);
  return { seconds: info.seconds, bytes };
});
