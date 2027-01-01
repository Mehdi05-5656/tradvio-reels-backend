// The Admin page's numbers off the server's main thread (Dec 10 2026).
//
// WHY: answering GET /api/studio/admin/metrics reads every sign-up, job and event (250,000 rows) and works the whole
// panel out of them in plain JavaScript. On the web server's own thread that held every request of every customer:
// 120 to 153 s each time, eight times between 10:30 and 10:58 PT on Dec 10 2026, named by the stall watch ("[stall]
// the main thread was held 137.3 s; open: GET /api/studio/admin/metrics 171s"), and again every time the page, left
// open, asked a minute later. The two minutes themselves were one loop (studio-admin.ts computeAdmin, fixed there);
// what is left (0.5 s of maths here, more on the server, and 250 pages of rows to parse) still does not belong on the
// thread that answers customers. Incident: docs/incidents/2026-12-10-admin-page-freezes-server.md.
//
// HOW: one worker thread (dist/admin-worker.cjs, built by `npm run build` next to the server) reads the tables with
// its own database client, keeps them a minute, works the answer out and hands back the finished text; the server's
// thread only passes it on. The thread starts with the first ask and is let go after three quiet minutes, which also
// gives back the memory the rows take (before, the server kept the last read for good).
// Off with STUDIO_ADMIN_THREAD=off; when the worker file is missing (a local run without a build) the caller answers
// on its own thread as before, said once in the log.
import { Worker } from "node:worker_threads";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import type { AdminCall } from "./studio-admin.js";
import type { ContentCall } from "./studio-content-answer.js";

type Env = Record<string, string | undefined>;
export const adminWorkerFile = (env: Env = process.env) => env.STUDIO_ADMIN_WORKER || resolve(process.cwd(), "dist/admin-worker.cjs");

export type WorkThread<C> = { /** the finished answer (JSON, or the spreadsheet's text) */ ask: (c: C) => Promise<string>;
  /** a word to a running thread, no answer awaited; nothing when none runs (it would have kept nothing) */ tell: (c: C) => void; stop: () => void };
export type AdminThread = Omit<WorkThread<AdminCall>, "tell">;
export type ContentThread = WorkThread<ContentCall>;
type Opts = { env?: Env; log?: (l: string) => void; idle_ms?: number; patience_ms?: number };

/** The Admin thread, or null when it is off or not built (the caller then answers on its own thread). */
export function adminThread(o: Opts = {}): AdminThread | null {
  return workThread<AdminCall>({ ...o, tag: "admin", name: "Admin", off: "STUDIO_ADMIN_THREAD", file: adminWorkerFile(o.env) });
}

/** The Content page's numbers, the same way (dist/content-worker.cjs, Dec 28 2026: opening the page held customers'
 *  requests up to 20 s). Off with STUDIO_CONTENT_THREAD=off. */
export const contentWorkerFile = (env: Env = process.env) => env.STUDIO_CONTENT_WORKER || resolve(process.cwd(), "dist/content-worker.cjs");
export function contentThread(o: Opts = {}): ContentThread | null {
  return workThread<ContentCall>({ ...o, tag: "content", name: "Content", off: "STUDIO_CONTENT_THREAD", file: contentWorkerFile(o.env) });
}

function workThread<C>(o: Opts & { tag: string; name: string; off: string; file: string }): WorkThread<C> | null {
  const env = o.env ?? process.env, log = o.log ?? console.log, { file, tag } = o;
  if (env[o.off] === "off" || !existsSync(file)) {
    log(`[${tag}] the numbers are worked out on the main thread (${env[o.off] === "off" ? `${o.off}=off` : `no ${file}`})`);
    return null;
  }
  const idleMs = o.idle_ms ?? 3 * 60_000, patienceMs = o.patience_ms ?? 5 * 60_000;
  let w: Worker | null = null, seq = 0, idle: NodeJS.Timeout | null = null;
  const waiting = new Map<number, { done: (s: string) => void; fail: (e: Error) => void; timer: NodeJS.Timeout }>();
  const settle = (id: number) => { const p = waiting.get(id); if (!p) return null; clearTimeout(p.timer); waiting.delete(id); return p; };
  const drop = (why: string) => {
    const old = w; w = null;
    if (idle) { clearTimeout(idle); idle = null; }
    for (const id of [...waiting.keys()]) settle(id)!.fail(new Error(why));
    if (old) void old.terminate().catch(() => {});
  };
  const rest = () => {
    if (waiting.size || !w) return;
    w.unref(); // a quiet thread never keeps the server from stopping
    if (idle) clearTimeout(idle);
    idle = setTimeout(() => { if (!waiting.size) drop("let go"); }, idleMs);
    idle.unref();
  };
  const start = () => {
    const me = new Worker(file);
    me.on("message", (m: { id: number; ok: boolean; body?: string; error?: string }) => {
      const p = settle(m.id);
      if (p) { if (m.ok) p.done(m.body ?? ""); else p.fail(new Error(m.error ?? "the numbers could not be worked out")); }
      rest();
    });
    me.once("error", (e) => { if (w === me) { log(`[${tag}] thread: ${String(e?.message ?? e).slice(0, 200)}`); drop(String(e?.message ?? e)); } });
    me.once("exit", (code) => { if (w === me) drop(`the ${o.name} thread stopped (exit ${code})`); });
    return me;
  };
  return {
    ask: (c) => new Promise<string>((done, fail) => {
      if (!w) w = start();
      if (idle) { clearTimeout(idle); idle = null; }
      w.ref();
      const id = ++seq;
      // a thread that never answers is let go, and the next ask starts a new one
      const timer = setTimeout(() => { if (waiting.has(id)) { log(`[${tag}] thread: no answer in ${Math.round(patienceMs / 1000)} s, let go`); drop("the numbers took too long"); } }, patienceMs);
      timer.unref();
      waiting.set(id, { done, fail, timer });
      w.postMessage({ id, call: c });
    }),
    tell: (c) => { w?.postMessage({ id: 0, call: c }); },
    stop: () => drop("stopped"),
  };
}
