// The Viral Hook take check in a worker thread of its own (src/clip-hook-thread.ts), and the stall watch (src/stall-watch.ts).
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { onHookThread } from "../src/clip-hook-thread.js";
import { startStallWatch, openRequests } from "../src/stall-watch.js";

const dir = mkdtempSync(join(tmpdir(), "hook-thread-"));
const worker = (body: string) => { const f = join(dir, `w${Math.random().toString(36).slice(2)}.cjs`); writeFileSync(f, `const { parentPort, workerData } = require("node:worker_threads");\n${body}`); return f; };

test("a check runs in its own thread: the answer comes back, and the server's thread stays free while it works", async () => {
  // the stand-in check spins its thread for 600 ms, then answers with what it was asked
  const file = worker(`const t = Date.now(); while (Date.now() - t < 600) {} parentPort.postMessage({ ok: true, value: { echo: workerData } });`);
  let ticks = 0; const tick = setInterval(() => ticks++, 50);
  const r = await onHookThread<any>({ fn: "camera", base: "/x.mp4", seconds: 3 }, { env: { STUDIO_HOOK_WORKER: file } });
  clearInterval(tick);
  assert.deepEqual(r, { echo: { fn: "camera", base: "/x.mp4", seconds: 3 } });
  assert.ok(ticks >= 8, `this thread kept running (${ticks} ticks of 50 ms)`);
});

test("a check that fails or stops is a failed check, never a hang", async () => {
  await assert.rejects(onHookThread({ fn: "probe" }, { env: { STUDIO_HOOK_WORKER: worker(`parentPort.postMessage({ ok: false, error: "the take could not be read" });`) } }), /the take could not be read/);
  await assert.rejects(onHookThread({ fn: "probe" }, { env: { STUDIO_HOOK_WORKER: worker(`throw new Error("boom");`) } }), /boom/);
  await assert.rejects(onHookThread({ fn: "probe" }, { env: { STUDIO_HOOK_WORKER: worker(`process.exit(3);`) } }), /stopped \(exit 3\)/);
});

test("no worker file (a local run without a build) or the switch off: the check runs here, said once", async () => {
  const lines: string[] = [];
  // runs the real roomProbe here; it may pass or fail on this machine, but it must be attempted and said
  await onHookThread({ fn: "probe" }, { env: { STUDIO_HOOK_WORKER: join(dir, "missing.cjs") }, log: (l) => lines.push(l) }).catch(() => null);
  await onHookThread({ fn: "probe" }, { env: { STUDIO_HOOK_THREAD: "off" }, log: (l) => lines.push(l) }).catch(() => null);
  assert.equal(lines.length, 1); assert.match(lines[0], /take checks run on the main thread \(no .*missing\.cjs\)/);
});

test("stall watch: a held main thread is said, with the requests open and the last log lines; nothing when it is free", async () => {
  const lines: string[] = []; const uses: any[] = [];
  const stop = startStallWatch({ use: (f: any) => uses.push(f) } as any, { report_s: 1, log: (l) => lines.push(l), env: {} })!;
  try {
    // a request that is open while the thread is held
    const res: any = { once: (_e: string, f: () => void) => { res.done = f; } };
    uses[0]({ method: "GET", originalUrl: "/api/studio/admin/content?tz=-480&days=1" }, res, () => {});
    console.log("[test] just before the hold");
    await new Promise((r) => setTimeout(r, 700));
    assert.equal(lines.length, 0, "free: nothing said");
    const t = Date.now(); while (Date.now() - t < 1700) { /* held */ }
    await new Promise((r) => setTimeout(r, 700));
    assert.equal(lines.length, 1, lines.join(" / "));
    assert.match(lines[0], /^\[stall\] the main thread was held \d+\.\d s; open: GET \/api\/studio\/admin\/content \d+s; before it: .*\[test\] just before the hold/);
    res.done();
    assert.deepEqual(openRequests(), [], "a finished request is no longer open");
  } finally { stop(); }
});
