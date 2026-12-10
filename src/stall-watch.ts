// Says when the server's main thread stops answering, and what it was doing (Dec 10 2026).
//
// WHY: on Dec 8-10 2026 the server stopped answering every request for up to two minutes at a time, and nothing in
// the log said so or why (incident docs/incidents/2026-12-10-server-freezes-main-thread.md). Five of six were a
// Viral Hook take check doing picture maths on this thread (now in a worker: clip-hook-thread.ts); the sixth (Dec 10
// 09:59-10:03 PT) could not be named from the logs. This makes the next one name itself.
//
// HOW:
//   - this thread writes a heartbeat into shared memory twice a second;
//   - a small watcher thread reads it every second and, once it is 5 s old, writes "[stall] ... not answered for
//     5 s" straight to stdout (writeSync: a worker's console.log goes through the main thread and would wait),
//     again at 30 s and every 60 s after;
//   - when this thread runs again it logs how long it was held, the requests that were open (method, path without the
//     query string, seconds open) and the last log lines before it stopped.
// Cost: one small thread, a timer, a map of open requests. Off with STALL_WATCH=off.
import { Worker } from "node:worker_threads";
import type { Express, Request, Response, NextFunction } from "express";

export const STALL = { beat_ms: 500, report_s: 5, again_s: [30, 60], recent_lines: 12, line_chars: 160 };

const WATCHER = `
const { workerData } = require("node:worker_threads");
const { writeSync } = require("node:fs");
const beat = new Int32Array(workerData.sab), t0 = workerData.t0, first = workerData.report_s, again = workerData.again_s;
let said = 0;
setInterval(() => {
  const now = Math.round((Date.now() - t0) / 100), gap = (now - Atomics.load(beat, 0)) / 10;
  if (gap < first) { said = 0; return; }
  const next = said === 0 ? first : said < again[0] ? again[0] : said + again[1];
  if (gap >= next) { said = next; try { writeSync(1, "[stall] the server's main thread has not answered for " + Math.floor(gap) + " s\\n"); } catch {} }
}, 1000);
`;

const open = new Map<number, { method: string; path: string; at: number }>();
let seq = 0;
const recent: string[] = [];
let kept = false;

/** Remember the last log lines (cut short), so a stall can say what came just before it. */
function keepRecent() {
  for (const k of ["log", "warn", "error"] as const) {
    const orig = console[k].bind(console);
    console[k] = (...a: any[]) => {
      try { recent.push(`${new Date().toISOString().slice(11, 19)} ${a.map((x) => (typeof x === "string" ? x : (() => { try { return JSON.stringify(x); } catch { return String(x); } })())).join(" ").slice(0, STALL.line_chars)}`); if (recent.length > STALL.recent_lines) recent.shift(); } catch { /* never let logging fail */ }
      orig(...a);
    };
  }
}

/** Express middleware: the requests open right now (for the stall report). */
export function trackOpen(req: Request, res: Response, next: NextFunction) {
  const id = ++seq;
  open.set(id, { method: req.method, path: String(req.originalUrl ?? req.url ?? "").split("?")[0].slice(0, 120), at: Date.now() });
  const done = () => open.delete(id);
  res.once("finish", done); res.once("close", done);
  next();
}

/** What was open, longest first: "GET /api/x 12s". */
export function openRequests(now = Date.now(), max = 8): string[] {
  return [...open.values()].sort((a, b) => a.at - b.at).slice(0, max).map((r) => `${r.method} ${r.path} ${Math.round((now - r.at) / 1000)}s`);
}

/** Start watching (once, in the web server). */
export function startStallWatch(app: Pick<Express, "use">, o: { env?: Record<string, string | undefined>; log?: (l: string) => void; /** seconds held before it is said (tests) */ report_s?: number } = {}): (() => void) | null {
  const env = o.env ?? process.env, log = o.log ?? ((l: string) => console.log(l)), report_s = o.report_s ?? STALL.report_s;
  if (env.STALL_WATCH === "off") return null;
  app.use(trackOpen as any);
  if (!kept) { kept = true; keepRecent(); }
  const sab = new SharedArrayBuffer(4), beat = new Int32Array(sab), t0 = Date.now();
  const stamp = () => Atomics.store(beat, 0, Math.round((Date.now() - t0) / 100));
  stamp();
  let last = Date.now();
  const timer = setInterval(() => {
    const now = Date.now(), held = now - last - STALL.beat_ms;
    stamp();
    if (held >= report_s * 1000) log(`[stall] the main thread was held ${(held / 1000).toFixed(1)} s; open: ${openRequests(now).join(", ") || "none"}; before it: ${recent.slice(-6).join(" | ") || "nothing"}`);
    last = now;
  }, STALL.beat_ms);
  timer.unref();
  let w: Worker | null = null;
  try {
    w = new Worker(WATCHER, { eval: true, workerData: { sab, t0, report_s, again_s: STALL.again_s } });
    w.unref();
    w.on("error", (e) => log(`[stall] the watcher stopped: ${String((e as any)?.message ?? e).slice(0, 160)}`));
  } catch (e: any) { log(`[stall] no watcher thread: ${String(e?.message ?? e).slice(0, 160)}`); }
  return () => { clearInterval(timer); void w?.terminate(); };
}
