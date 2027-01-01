// Is this server answering slowly although it has room to spare? (Dec 28 2026, docs/incidents/2026-12-28-morning-slow-server.md)
// Render gave us one server that answered about ten times slower than the others at the same load, for hours, and
// nothing told us. This knocks on our own door every 2 s with a NEW connection (/healthz: no work, no database), the
// way a visitor arrives, and every 5 minutes compares the wait with how busy we are:
//   slow answers + busy processors  = our own load (health_cpu and door_watch cover that);
//   slow answers + a busy main loop = our own code;
//   slow answers + room in both     = the machine. Twice within 15 minutes: one email to the owner, at most one an hour.
// It also times a tiny fixed sum: how much of it the machine kept us waiting for a processor (`lost_pct`), the direct
// sign that was missing that morning. One studio_events row per 5 minutes (`server_speed`). It only looks: it never
// restarts anything. STUDIO_SERVER_SPEED=off turns it off.
import { readFile } from "node:fs/promises";
import { performance } from "node:perf_hooks";
import { Worker } from "node:worker_threads";
import { recordEvent } from "./studio-events.js";
import { ownerAlert } from "./vendor-alerts.js";
import type { MailDeps } from "./studio-mail.js";

export const SPEED = { knock_ms: 2_000, window_ms: 300_000, give_up_ms: 15_000, open_max: 10, min_knocks: 30, slow_ms: 2_000, cpu_room: 0.7, main_room: 0.8, need: 2, of: 3 };

export type SpeedWindow = { knocks: number; p50_ms: number | null; p95_ms: number | null; /** share of the server's processors in use */ cpu: number | null; /** processors the main program used (1 = one whole one) */ main: number | null; lost_pct: number | null };
/** Slow with room to spare. Anything unreadable is never called weak. */
export const looksWeak = (w: SpeedWindow) => w.knocks >= SPEED.min_knocks && w.p95_ms != null && w.p95_ms >= SPEED.slow_ms && w.cpu != null && w.cpu < SPEED.cpu_room && w.main != null && w.main < SPEED.main_room;
/** Weak now, and in at least one of the two windows before (newest last). */
export const isWeak = (w: SpeedWindow[]) => { const l = w.slice(-SPEED.of); return l.length > 0 && looksWeak(l[l.length - 1]) && l.filter(looksWeak).length >= SPEED.need; };

export const percentile = (v: number[], p: number): number | null => { if (!v.length) return null; const s = [...v].sort((a, b) => a - b); return Math.round(s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)]); };

/** Processor time the whole container has used (microseconds) and how many processors it may use (cgroup v2). */
export async function containerCpu(read: (p: string) => Promise<string> = (p) => readFile(p, "utf8")): Promise<{ usec: number; cpus: number } | null> {
  try {
    const usec = Number(/^usage_usec (\d+)$/m.exec(await read("/sys/fs/cgroup/cpu.stat"))?.[1]);
    const [q, p] = (await read("/sys/fs/cgroup/cpu.max")).trim().split(/\s+/), cpus = Number(q) / Number(p);
    return Number.isFinite(usec) && cpus > 0 && Number.isFinite(cpus) ? { usec, cpus } : null;
  } catch { return null; }
}

/** The visitor, on its own thread: were it on the main one, it could only knock when the main loop is free and would
 *  never see the wait. A visit is due every `every` ms and its wait counts from when it was DUE, so a machine that stops
 *  this thread too is still seen; visits missed meanwhile share the next one. Given up = the full wait.
 *  Every fifth time it does a fixed sum of about 2 ms: wall time against processor time is the time spent waiting for a
 *  processor. Plain JavaScript in a string: nothing extra to build or ship. */
export const VISITOR = `
const { parentPort, workerData: o } = require("node:worker_threads"); const { request } = require("node:http"); const { performance } = require("node:perf_hooks");
const knock = () => new Promise((done) => {
  let over = false; const end = (ok) => { if (over) return; over = true; clearTimeout(t); done(ok); };
  const r = request({ host: "127.0.0.1", port: o.port, path: "/healthz", agent: false, headers: { connection: "close" } }, (res) => { res.resume(); res.on("end", () => end(true)); res.on("error", () => end(false)); });
  const t = setTimeout(() => { r.destroy(); end(false); }, o.give_up_ms);
  r.on("error", () => end(false)); r.end();
});
const lost = () => {
  if (typeof process.threadCpuUsage !== "function") return null;
  const a = process.threadCpuUsage(), t = performance.now(); let x = 1;
  for (let i = 0; i < 1500000; i++) x = (Math.imul(x, 1103515245) + 12345) & 0x7fffffff;
  const wall = performance.now() - t, b = process.threadCpuUsage(), cpu = (b.user - a.user + b.system - a.system) / 1000;
  return x < 0 || !(wall > 0) ? null : Math.max(0, Math.min(100, Math.round((1 - cpu / wall) * 100)));
};
let due = performance.now() + o.every, open = 0, n = 0;
const next = () => setTimeout(() => { void look(); next(); }, Math.max(1, Math.ceil(due - performance.now()))); // (aimed at the due time: a plain interval drifts and would count up to a whole gap as waiting)
const look = async () => {
  const slots = []; while (due <= performance.now()) { slots.push(due); due += o.every; }
  if (!slots.length) return;
  const l = n++ % 5 === 0 ? lost() : null;
  if (open >= o.open_max) { parentPort.postMessage({ waits: slots.map(() => o.give_up_ms), lost: l }); return; } // ten still waiting: do not add to the line
  open++; const ok = await knock(); open--;
  const now = performance.now(); parentPort.postMessage({ waits: slots.map((d) => (ok ? Math.min(o.give_up_ms, now - d) : o.give_up_ms)), lost: l });
};
next();`;
export type Seen = { waits: number[]; lost: number | null };
export function startVisitor(port: number, every: number, seen: (m: Seen) => void, log: (l: string) => void, giveUp = SPEED.give_up_ms): () => void {
  const w = new Worker(VISITOR, { eval: true, workerData: { port, every, give_up_ms: giveUp, open_max: SPEED.open_max }, resourceLimits: { maxOldGenerationSizeMb: 32 } });
  w.on("message", seen); w.on("error", (e: any) => log(`[speed] the visitor stopped: ${String(e?.message ?? e).slice(0, 120)}`)); w.unref();
  return () => { void w.terminate(); };
}

export function weakEmail(w: SpeedWindow, instance: string): { subject: string; text: string } {
  const s = (ms: number | null) => `${((ms ?? 0) / 1000).toFixed(1)} s`;
  return { subject: "Clone8 is answering slowly and the server looks weak", text:
    `The slowest 1 in 20 of our own test visits took ${s(w.p95_ms)} or more (normally well under a second), although only ${Math.round((w.cpu ?? 0) * 100)} % of the server's processors are in use.\n` +
    `That was true in at least two of the last three 5-minute checks, so it is probably the machine Render gave us, not too many visitors.\n\n` +
    `What usually ends it: restart the web service tradvio-reels-backend in Render on the same code. Runs that are going lose some time. A restart does not promise a better machine.\n\n` +
    `Nothing was restarted by itself. Server: ${instance}. This email comes at most once an hour while it lasts.` };
}

export function startServerSpeed(port: number, deps: MailDeps & { record?: typeof recordEvent; alert?: typeof ownerAlert; cpu?: typeof containerCpu; main?: () => number; visitor?: typeof startVisitor; knockMs?: number; windowMs?: number } = {}): (() => void) | null {
  const env = deps.env ?? process.env, log = deps.log ?? ((l: string) => console.log(l));
  if (env.STUDIO_SERVER_SPEED === "off") return null;
  const record = deps.record ?? recordEvent, alert = deps.alert ?? ownerAlert, cpuNow = deps.cpu ?? containerCpu, visitor = deps.visitor ?? startVisitor;
  const mainUs = deps.main ?? (() => { const u = process.cpuUsage(); return u.user + u.system; });
  const instance = (env.RENDER_INSTANCE_ID ?? "local").slice(-12);
  let waits: number[] = [], lost: number[] = [], busy = false, windows: SpeedWindow[] = [];
  let at = performance.now(), main = mainUs(), cpu: Awaited<ReturnType<typeof containerCpu>> = null;
  void cpuNow().then((c) => { cpu ??= c; }).catch(() => {});
  const close = async () => {
    if (busy) return; busy = true;
    try {
      const now = performance.now(), took = (now - at) * 1000, m = mainUs(), c = await cpuNow(), v = waits, l = lost;
      const w: SpeedWindow = { knocks: v.length, p50_ms: percentile(v, 0.5), p95_ms: percentile(v, 0.95), cpu: c && cpu ? Math.round(((c.usec - cpu.usec) / took / c.cpus) * 1000) / 1000 : null, main: Math.round(((m - main) / took) * 100) / 100, lost_pct: l.length ? Math.round(l.reduce((a, b) => a + b, 0) / l.length) : null };
      at = now; main = m; cpu = c; waits = []; lost = [];
      windows = [...windows, w].slice(-SPEED.of);
      const weak = isWeak(windows);
      record({ kind: "vendor", name: "server_speed", props: { instance, ...w, weak } });
      if (weak) { log(`[speed] weak server: ${JSON.stringify(w)}`); const e = weakEmail(w, instance); await alert("weak_server", e.subject, e.text, 3_600_000, { ...deps, env, log }); }
    } catch (e: any) { log(`[speed] ${String(e?.message ?? e).slice(0, 120)}`); }
    finally { busy = false; }
  };
  const stop = visitor(port, deps.knockMs ?? SPEED.knock_ms, (m) => { waits.push(...m.waits); if (m.lost != null) lost.push(m.lost); }, log);
  const timer = setInterval(() => void close(), deps.windowMs ?? SPEED.window_ms); timer.unref?.();
  return () => { clearInterval(timer); stop(); };
}
