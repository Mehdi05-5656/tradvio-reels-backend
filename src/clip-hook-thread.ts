// The Viral Hook take check off the server's main thread (Dec 10 2026).
//
// WHY: finishHook, cameraOf and roomProbe (clip-hook-finish.ts) do their picture maths in plain JavaScript: blurs,
// growing and shrinking shapes, connected regions, colour fits over 90 frames. Run on the web server's own thread, a
// check held every request of every customer until it ended: measured locally at 6.4 s of a blocked thread on an M4
// Pro for one sky take; on the 2-CPU server, next to ffmpeg, the server stopped answering for up to a minute (Dec 8
// 13:15 and 20:10 PT, Dec 9 18:18 and 19:33 PT, each while a take was checked; /api/me took 16 to 59 s at the 99th
// percentile). Incident: docs/incidents/2026-12-10-server-freezes-main-thread.md.
//
// HOW: each check runs in a worker thread of its own (dist/clip-hook-worker.cjs, built by `npm run build` next to the
// server) and is gone after it. The people's outline (rooms) is made inside that thread too (clip-hook-people.ts: it
// already runs its model in a child process). Results are plain numbers, copied back.
// Off with STUDIO_HOOK_THREAD=off; when the worker file is missing (a local run without a build) the check runs here
// as before, said once in the log.
import { Worker } from "node:worker_threads";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { finishHook, cameraOf, roomProbe, type FinishResult } from "./clip-hook-finish.js";
import { peopleOutline } from "./clip-hook-people.js";

type FinishArgs = Parameters<typeof finishHook>;
export type HookCall =
  | { fn: "finish"; base: string; take: string; out: string; o: FinishArgs[3] }
  | { fn: "camera"; base: string; seconds: number }
  | { fn: "probe" };

/** The check itself, on whichever thread calls it (the worker, or here as the fallback). */
export function runHookCall(c: HookCall): Promise<unknown> {
  const people = peopleOutline({});
  if (c.fn === "finish") return finishHook(c.base, c.take, c.out, c.o, { people });
  if (c.fn === "camera") return cameraOf(c.base, c.seconds);
  return roomProbe({ people });
}

export const hookWorkerFile = (env: Record<string, string | undefined> = process.env) => env.STUDIO_HOOK_WORKER || resolve(process.cwd(), "dist/clip-hook-worker.cjs");
let said = false;
/** Run a check in a worker thread of its own; here when the thread is off or not built. */
export function onHookThread<T>(c: HookCall, o: { env?: Record<string, string | undefined>; log?: (l: string) => void } = {}): Promise<T> {
  const env = o.env ?? process.env, file = hookWorkerFile(env);
  if (env.STUDIO_HOOK_THREAD === "off" || !existsSync(file)) {
    if (!said) { said = true; (o.log ?? console.log)(`[clip-hook] take checks run on the main thread (${env.STUDIO_HOOK_THREAD === "off" ? "STUDIO_HOOK_THREAD=off" : `no ${file}`})`); }
    return runHookCall(c) as Promise<T>;
  }
  return new Promise<T>((done, fail) => {
    let over = false;
    const w = new Worker(file, { workerData: c });
    w.once("message", (m: { ok: boolean; value?: T; error?: string }) => { over = true; if (m.ok) done(m.value as T); else fail(new Error(m.error ?? "the take check failed")); });
    w.once("error", (e) => { if (!over) { over = true; fail(e); } });
    w.once("exit", (code) => { if (!over) { over = true; fail(new Error(`the take check stopped (exit ${code})`)); } });
  });
}

export const finishHookOff = (base: string, take: string, out: string, o: FinishArgs[3]) => onHookThread<FinishResult>({ fn: "finish", base, take, out, o });
export const cameraOfOff = (base: string, seconds: number) => onHookThread<Awaited<ReturnType<typeof cameraOf>>>({ fn: "camera", base, seconds });
export const roomProbeOff = () => onHookThread<Awaited<ReturnType<typeof roomProbe>>>({ fn: "probe" });
