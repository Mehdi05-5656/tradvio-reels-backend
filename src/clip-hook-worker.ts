// The worker thread one Viral Hook take check runs in (clip-hook-thread.ts). Built to dist/clip-hook-worker.cjs.
import { parentPort, workerData } from "node:worker_threads";
import { runHookCall, type HookCall } from "./clip-hook-thread.js";

runHookCall(workerData as HookCall).then(
  (value) => parentPort!.postMessage({ ok: true, value }),
  (e: any) => parentPort!.postMessage({ ok: false, error: String(e?.message ?? e).slice(0, 2000) }),
);
