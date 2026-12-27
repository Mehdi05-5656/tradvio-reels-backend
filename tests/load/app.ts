// The Clips part of the live server, unchanged, against the load test's own job list and files (tests/load/main.ts).
// It is given no database address, mail key or AI key: it cannot reach a customer, an account or a paid AI service.
// Real: the queue loop, downloads, cutting, the extra machines, the temp-folder guard, the hand-over on a restart.
// Stand-ins, with the live server's usual waiting times: hearing the words, choosing the moments, reading the framing.
import http from "node:http";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { execFile } from "node:child_process";
import { stat } from "node:fs/promises";
import { promisify } from "node:util";
import { linesFromWords, startClipsLoop, probeStretch } from "../../src/studio-clips.js";
import { youtubeStretch } from "../../src/studio-youtube.js";
import { startTmpGuard, tmpReading } from "../../src/studio-tmp-guard.js";
import { stopGracefully, watchSuccessor } from "../../src/studio-leases.js";
import { initEvents, flushEvents } from "../../src/studio-events.js";
import { currentCostRun } from "../../src/studio-costs.js";
import { capacity } from "../../src/studio-capacity.js";
import { stretchSlots } from "../../src/studio-youtube.js";
import { PLANS } from "../../src/studio.js";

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
const failNow = () => FAIL > 0 && Math.random() < FAIL;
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

const lag = monitorEventLoopDelay({ resolution: 20 }); lag.enable();
const server = http.createServer((_q, r) => { const m = lag.max / 1e6; lag.reset(); r.end(JSON.stringify({ lag_ms: Math.round(m), tmp: tmpReading(env) })); });
server.listen(Number(env.LOAD_APP_PORT), "127.0.0.1");
initEvents(() => sb);
const c = capacity(env); console.log(`[load] app up: ${c.runs} runs, ${stretchSlots(env)} downloads, ${c.cutSlots} cutters here`);
startClipsLoop(() => sb, deps); startTmpGuard(() => sb); watchSuccessor(() => sb);
for (const s of ["SIGTERM", "SIGINT"] as const) process.on(s, () => { void stopGracefully({ signal: s, sb: () => sb, server, flush: [flushEvents] }); });
