// The Clips part of the live server, unchanged, against the load test's own job list and files (tests/load/main.ts).
// It is given no database address, mail key or AI key: it cannot reach a customer, an account or a paid AI service.
// Real: the queue loop, downloads, cutting, the extra machines, the temp-folder guard, the hand-over on a restart.
// Stand-ins, with the live server's usual waiting times: hearing the words, choosing the moments, reading the framing.
import http from "node:http";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { execFile } from "node:child_process";
import { readFile, rm, stat, writeFile } from "node:fs/promises";
import { promisify } from "node:util";
import { linesFromWords, startClipsLoop, probeStretch } from "../../src/studio-clips.js";
import { youtubeSound, youtubeStretch, stretchTurn, youtubeId } from "../../src/studio-youtube.js";
import { startTmpGuard, tmpReading } from "../../src/studio-tmp-guard.js";
import { stopGracefully, watchSuccessor } from "../../src/studio-leases.js";
import { initEvents, flushEvents } from "../../src/studio-events.js";
import { currentCostRun } from "../../src/studio-costs.js";
import { capacity } from "../../src/studio-capacity.js";
import { stretchSlots } from "../../src/studio-youtube.js";
import { PLANS } from "../../src/studio.js";
import { openDoors } from "../../src/doors.js";
import { startDoorWatch } from "../../src/door-watch.js";
import { pass } from "./pass.js";

const run = promisify(execFile), env = process.env, HUB = env.LOAD_HUB!, SMOKE = env.LOAD_SMOKE === "1", FAIL = Number(env.LOAD_FAIL_DOWNLOADS) || 0;
for (const k of ["SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "ANTHROPIC_API_KEY", "ELEVENLABS_API_KEY", "RESEND_API_KEY"]) if (env[k] && env[k] !== "load-test") { console.log(`[load] refusing to start: ${k} is set`); process.exit(3); }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const post = async (path: string, body: any) => (await fetch(HUB + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).json() as any;

const secondsOf = new Map<string, number>();
const sb: any = {
  rpc: async (fn: string, args: any) => { const r = await post("/rpc", { fn, args }); if (fn === "studio_claim" && r.data?.id) secondsOf.set(r.data.id, Number(r.data.options.seconds)); return r; },
  from: (table: string) => { const ops: any[] = [["from", table]]; const q: any = new Proxy({}, { get: (_t, p: string) => (p === "then" ? (ok: any, no: any) => post("/db", { ops }).then(ok, no) : (...a: any[]) => { ops.push([p, ...a]); return q; }) }); return q; },
  storage: { from: (b: string) => ({
    upload: async (k: string, body: any) => { const r = await fetch(`${HUB}/fs/${b}/${k}`, { method: "PUT", body }); return r.ok ? { data: { path: k }, error: null } : { data: null, error: { message: `store ${r.status}` } }; },
    download: async (k: string) => { const r = await fetch(`${HUB}/fs/${b}/${k}`); return r.ok ? { data: await r.blob(), error: null } : { data: null, error: { message: "not found" } }; },
    remove: async (keys: string[]) => post("/fsrm", { keys: keys.map((k) => `${b}/${k}`) }), list: async () => ({ data: [], error: null }),
    createSignedUrl: async (k: string) => ({ data: { signedUrl: `${env.LOAD_PUBLIC}/fs/${b}/${k}` }, error: null }),
    createSignedUploadUrl: async (k: string) => ({ data: { signedUrl: `${env.LOAD_PUBLIC}/fs/${b}/${k}` }, error: null }),
  }) },
};
const secs = () => secondsOf.get(currentCostRun()?.job_id ?? "") || 1800;
// a sentence every 9 words, across the whole video
const wordsFor = (s: number) => Array.from({ length: Math.floor((s - 4) / 0.4) }, (_, k) => ({ text: k % 9 === 8 ? `word${k}.` : `word${k}`, start: k * 0.4, end: k * 0.4 + 0.32, speaker: "s1" }));
const spread = (lines: any[], n: number) => { // n moments of ~32 s, evenly apart
  const out: any[] = [], last = lines.length - 1, end = lines[last]?.end ?? 0;
  for (let i = 0; i < n; i++) {
    const at = lines[0].start + ((i + 0.5) / n) * Math.max(0, end - lines[0].start - 40), a = lines.findIndex((l) => l.start >= at); if (a < 0) continue;
    let b = a; while (b < last && lines[b].end - lines[a].start < 30) b++;
    out.push({ start_line: lines[a].i, end_line: lines[b].i, title: `Moment ${i + 1}`, hook: "h", why: "w", score: 95 - (i % 25), tags: [] });
  }
  return out;
};
const failNow = () => { const no = FAIL > 0 && Math.random() < FAIL; if (no) console.log("[load] refused on purpose"); return no; };
const base = env.LOAD_SMOKE_FILE!;
const deps: any = {
  plans: PLANS, meta: async (u: string) => ({ id: "x", url: u, title: "Load test", channel: "c", description: "", seconds: secs(), thumbnail_url: null, chapters: [], replay: [] }),
  words: async () => { const s = secs(); await sleep(SMOKE ? 500 : 8000 + s * 5); return { words: wordsFor(s), events: [] }; },
  choose: async (i: any) => { await sleep(SMOKE ? 500 : 35_000); return spread(i.lines, i.wanted ?? 8); },
  frame: async (i: any) => { await sleep(SMOKE ? 100 : 4000); return i.frames.map((_: any, k: number) => ({ layout: "person", x: 0.5 + 0.1 * Math.sin(k / 6), speaker_visible: true })); },
  transcript: async () => null,
  // past streams: chat, playlists and picture are the real ones; hearing and judging are stand-ins
  hear: async (_f: string, _d: any, sec: number) => { await sleep(4000); const words = wordsFor(sec || 60); return { words, events: [], lines: linesFromWords(words as any), excess: null, language: "en" }; },
  verify: async (i: any) => { await sleep(6000); const L = i.lines; let b = 0; while (b < L.length - 1 && L[b].end - L[0].start < 30) b++; return { keep: true, score: 80 + Math.floor(Math.random() * 15), standalone: true, grades: null, hard_fail: "", start_line: L[0]?.i ?? 0, end_line: L[b]?.i ?? 0, title: "Moment", hook: "h", hook_line: "", caption: "", why: "w", why_not: "", tags: [] }; },
  hearHour: async (_f: string, sec: number) => { await sleep(15_000); return { words: wordsFor(sec), events: [], language: "en" }; },
  pick: async (l: any[]) => { await sleep(20_000); return spread(l, 6); }, rerank: async () => null, facecam: async () => ({ cam: null, content: null }),
  stretch: async (url: string, a: number, b: number, target: string, o: any) => {
    if (failNow()) { await sleep(5000); throw Object.assign(new Error("load test: download refused"), { code: "link_fetch_failed" }); }
    if (SMOKE) { await run("ffmpeg", ["-v", "error", "-y", "-ss", "0", "-t", String(b - a + 2), "-i", base, "-c", "copy", `${target}.mp4`]); return { file: `${target}.mp4`, t0: a }; }
    return youtubeStretch(url, a, b, target, { env, ...o, probe: (f: string) => probeStretch(f).catch(() => null) } as any);
  },
};
if (SMOKE) deps.sound = async (_u: string, t: string) => { await run("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-t", String(secs()), "-i", "sine=f=300:r=16000", "-ac", "1", "-c:a", "aac", "-b:a", "32k", `${t}.m4a`]); await stat(`${t}.m4a`); return `${t}.m4a`; };

// Saved downloads (LOAD_TAPE): "record" fetches for real and keeps each file with the time it took; "replay" hands the
// same files back after the same time, taking the same turns and filling the temp folder as yt-dlp does (73 MB each), so
// a second rush and the drills pay for no video data. A file that was not saved is fetched for real, and counted.
const TAPE = env.LOAD_TAPE ?? "", SCALE = Number(env.LOAD_TAPE_SCALE) || 1;
const tapeGet = async (k: string) => { const m = await fetch(`${HUB}/fs/tape/${k}.json`); if (!m.ok) return null; const f = await fetch(`${HUB}/fs/tape/${k}.bin`); return f.ok ? { meta: await m.json() as any, body: Buffer.from(await f.arrayBuffer()) } : null; };
const tapePut = async (k: string, body: Buffer, meta: any) => { await fetch(`${HUB}/fs/tape/${k}.bin`, { method: "PUT", body: body as any }); await fetch(`${HUB}/fs/tape/${k}.json`, { method: "PUT", body: JSON.stringify(meta) }); };
let going = 0; const queue: Array<() => void> = []; // (outside the server's own turns, so a download is timed without its wait)
const turn = async <T,>(work: () => Promise<T>) => { if (going < stretchSlots(env)) going++; else await new Promise<void>((ok) => queue.push(ok)); try { return await work(); } finally { const n = queue.shift(); if (n) n(); else going--; } };
if (TAPE) {
  const realStretch = deps.stretch, realSound = deps.sound ?? ((x: string, t: string, l: any, signal: any, fresh: any) => youtubeSound(x, t, { env, language: l, signal, fresh }));
  const work = async (ms: number, target: string) => { const f = `${target}.unpack`; await writeFile(f, Buffer.alloc(SMOKE ? 1e6 : 73e6, 1)); try { await sleep(ms * SCALE); } finally { await rm(f, { force: true }); } };
  deps.stretch = async (url: string, a: number, b: number, target: string, o: any) => {
    const k = `v-${youtubeId(url)}-${a.toFixed(1)}-${b.toFixed(1)}-${o.maxHeight}${o.sharp ? "s" : ""}`, kept = TAPE === "replay" ? await tapeGet(k) : null;
    if (kept) { if (failNow()) { await sleep(5000); throw Object.assign(new Error("load test: download refused"), { code: "link_fetch_failed" }); }
      return stretchTurn(env, o.signal, async () => { await work(kept.meta.ms, target); const file = `${target}.${kept.meta.ext}`; await writeFile(file, kept.body); return { file, t0: kept.meta.t0, av1: kept.meta.av1 }; }); }
    if (TAPE === "replay") console.log(`[load] not saved, fetched: ${k}`);
    return turn(async () => { const t = Date.now(); let r: any; try { r = await realStretch(url, a, b, target, o); } catch (e: any) { console.log(`[load] download refused after ${Math.round((Date.now() - t) / 1000)} s: ${e?.code ?? "?"}`); throw e; }
      const ms = Date.now() - t; console.log(`[load] download ${Math.round(ms / 1000)} s`); await tapePut(k, await readFile(r.file), { ms, t0: r.t0, av1: r.av1, ext: r.file.split(".").pop() }); return r; });
  };
  deps.sound = async (url: string, target: string, l: any, signal: any, fresh: any) => {
    const k = `s-${youtubeId(url)}`, kept = TAPE === "replay" ? await tapeGet(k) : null;
    if (kept) { await work(kept.meta.ms, target); const file = `${target}.${kept.meta.ext}`; await writeFile(file, kept.body); return file; }
    const t = Date.now(), file = await realSound(url, target, l, signal, fresh); await tapePut(k, await readFile(file), { ms: Date.now() - t, ext: file.split(".").pop() }); return file;
  };
}
if (env.LOAD_CHECK) { // downloads only: LOAD_CHECK = {"urls":[...],"levels":[4,6,4,6],"each":12}
  const c = JSON.parse(env.LOAD_CHECK), out: any[] = []; let n = 0;
  for (const level of c.levels as number[]) {
    const e2 = { ...env, STUDIO_YT_STRETCH_SLOTS: String(level) }, t0 = Date.now(), took: number[] = [], refused: string[] = []; let i = 0, bytes = 0;
    await Promise.all(Array.from({ length: level }, async () => { while (i < c.each) { i++; const k = n++, url = c.urls[k % c.urls.length], a = 60 + ((k * 37) % 400), target = `${process.env.TMPDIR ?? "/tmp"}/check-${k}`, t = Date.now();
      try { const r: any = SMOKE ? await deps.stretch(url, a, a + 30, target, {}) : await youtubeStretch(url, a, a + 34, target, { env: e2, maxHeight: 720, probe: (f: string) => probeStretch(f).catch(() => null) } as any); took.push((Date.now() - t) / 1000); bytes += (await stat(r.file)).size; await rm(r.file, { force: true }); }
      catch (e: any) { refused.push(String(e?.message ?? e).replace(/\w+:\/\/\S+/g, "[address]").slice(0, 90)); } } }));
    took.sort((x, y) => x - y); out.push({ at_once: level, asked: c.each, first_time: took.length, middle_s: Math.round(took[took.length >> 1] ?? 0), slowest_s: Math.round(took.at(-1) ?? 0), per_minute: Math.round(took.length / ((Date.now() - t0) / 60_000) * 10) / 10, mb: Math.round(bytes / 1e6), refused }); console.log("[load] CHECK " + JSON.stringify(out.at(-1)));
  }
  await post("/check", out); process.exit(0);
}

const lag = monitorEventLoopDelay({ resolution: 20 }); lag.enable();
// visitors come in as on live: through the server's own doors (src/doors.ts), on the loop that also runs Clips
const onward = pass(new URL(HUB).origin);
const server = http.createServer((q, r) => { const path = (q.url ?? "/").split("?")[0]; if (path === "/ping") return void r.end("ok"); if (path !== "/") return onward(q, r); const m = lag.max / 1e6; lag.reset(); r.end(JSON.stringify({ lag_ms: Math.round(m), tmp: tmpReading(env) })); });
const doors = await openDoors(server, Number(env.PORT), "0.0.0.0");
startDoorWatch(server, Number(env.PORT), doors.count, { everyMs: 1000, record: ((e: any) => console.log("[look] " + JSON.stringify(e.props))) as any });
// the rest of a busy live server: so many ms of work, a fifth of that free, again and again
const HOLD = Math.min(150, Number(env.LOAD_HOLD_MS) || 0); if (HOLD) { const work = () => { const e = performance.now() + HOLD; while (performance.now() < e); setTimeout(work, HOLD / 4); }; work(); }
initEvents(() => sb);
const c = capacity(env); console.log(`[load] app up: ${c.runs} runs, ${stretchSlots(env)} downloads, ${c.cutSlots} cutters here`);
startClipsLoop(() => sb, deps); startTmpGuard(() => sb); watchSuccessor(() => sb);
for (const s of ["SIGTERM", "SIGINT"] as const) process.on(s, () => { void stopGracefully({ signal: s, sb: () => sb, server: doors, flush: [flushEvents] }); });
