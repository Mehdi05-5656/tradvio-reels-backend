import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readdir, rm, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sweepLeftovers, whatFills, bookingFor, duBytes, guardTick, noteRunDir, resetTmpGuard, runSettled, startTmpGuard, tmpAdmission, tmpReading, tmpGuardConfig, trackRun, trackedRuns, untrackRun, TMP_GUARD } from "../src/studio-tmp-guard.js";
import { ytdlpTemps } from "../src/ytdlp-temps.js";
import { roomForAnother } from "../src/studio-capacity.js";

const GB = 1e9;
const quiet = () => undefined;
/** A fake database that records the calls the guard makes. */
function fakeSb() {
  const calls: Array<{ fn: string; args: any }> = [];
  return { calls, rpc: async (fn: string, args: any) => { calls.push({ fn, args }); return { data: true, error: null }; } };
}
/** Sizes by path: the root's own reading, and each run folder's. */
const sizes = (m: Record<string, number | null>) => async (p: string) => (p in m ? m[p] : 0);

test("config: defaults, env overrides, admit and trim never above stop, off switch", () => {
  const d = tmpGuardConfig({});
  assert.equal(d.cap, 2 * GB); assert.equal(d.admit, 0.85); assert.equal(d.trim, 0.75); assert.equal(d.stop, 0.9); assert.equal(d.on, true);
  const o = tmpGuardConfig({ STUDIO_TMP_ADMIT: "0.95", STUDIO_TMP_STOP: "0.92", STUDIO_TMP_LIMIT_GB: "4" });
  assert.equal(o.cap, 4 * GB); assert.equal(o.admit, 0.92); assert.equal(o.stop, 0.92);
  assert.equal(tmpGuardConfig({ STUDIO_TMP_ADMIT: "7" }).admit, 0.85); // nonsense ignored
  assert.equal(tmpGuardConfig({ STUDIO_TMP_GUARD: "off" }).on, false);
});

test("bookings: lean runs small, whole videos big and capped, streams fixed", () => {
  assert.ok(bookingFor({ lean: true, seconds: 3600 }) < 100e6);
  assert.equal(bookingFor({ seconds: 3600 }), 3600 * 210_000);
  assert.equal(bookingFor({ seconds: 20 * 3600 }), 1.5e9);
  assert.equal(bookingFor({ stream: { id: "1" }, seconds: 30000 }), 300e6);
});

test("admission lets everything through until the guard has a reading", () => {
  resetTmpGuard();
  assert.deepEqual(tmpAdmission({}), { ok: true });
});

test("admission counts what runs booked and have not written yet", async () => {
  resetTmpGuard();
  trackRun("a", { token: "t", booked: 700e6, stop: quiet });
  noteRunDir("a", "/tmp/run-a");
  // the folder holds 900 MB, 200 MB of it the run's own: 500 MB still to come
  await guardTick(fakeSb(), {}, quiet, { root: "/tmp", measure: sizes({ "/tmp": 900e6, "/tmp/run-a": 200e6 }), cacheDir: "/nowhere" });
  // 900 + 500 + 150 (a new run) = 1550 MB, under 85 % of 2 GB (1700 MB)
  assert.equal(tmpAdmission({}).ok, true);
  await guardTick(fakeSb(), {}, quiet, { root: "/tmp", measure: sizes({ "/tmp": 1.1e9, "/tmp/run-a": 200e6 }), cacheDir: "/nowhere" });
  const r = tmpAdmission({});
  assert.equal(r.ok, false); assert.match(r.why!, /temp folder 55% used, 500 MB booked/);
  // and the check before a new run says so (the memory and disk probes have room)
  const room = await roomForAnother({}, { memory: async () => null, disk: async () => null });
  assert.equal(room.ok, false);
  // STUDIO_TMP_GUARD=off: through, as before
  assert.equal(tmpAdmission({ STUDIO_TMP_GUARD: "off" }).ok, true);
  resetTmpGuard();
});

test("past the trim line the kept videos go; the runs' own files stay", async () => {
  resetTmpGuard();
  const root = await mkdtemp(join(tmpdir(), "guard-test-"));
  const cache = join(root, "clone8-clips-cache"); await mkdir(cache);
  await writeFile(join(cache, "abc-720-orig.mp4"), "x"); await writeFile(join(cache, "def-720-orig.mp4"), "x");
  await writeFile(join(root, "keep.txt"), "x");
  const r = await guardTick(fakeSb(), {}, quiet, { root, measure: sizes({ [root]: 1.6 * GB }) });
  assert.equal(r.trimmed, 2); assert.equal(r.stopped, undefined);
  assert.deepEqual(await readdir(cache), []);
  assert.deepEqual((await readdir(root)).sort(), ["clone8-clips-cache", "keep.txt"]);
  await rm(root, { recursive: true, force: true });
});

test("past the stop line the run using the most space is stopped, then handed back once it has left", async () => {
  resetTmpGuard();
  const order: string[] = [];
  let leave!: () => void;
  const gone = new Promise<void>((ok) => { leave = ok; });
  trackRun("small", { token: "ts", booked: 0, stop: () => order.push("stop small") });
  trackRun("big", { token: "tb", booked: 0, stop: () => { order.push("stop big"); setTimeout(() => { order.push("big left"); leave(); }, 20); } });
  runSettled("big", gone);
  noteRunDir("small", "/t/s"); noteRunDir("big", "/t/b");
  const sb = fakeSb();
  const r = await guardTick(sb, {}, quiet, { root: "/t", measure: sizes({ "/t": 1.85 * GB, "/t/s": 100e6, "/t/b": 1.2e9 }), cacheDir: "/nowhere" });
  assert.equal(r.stopped, "big");
  assert.deepEqual(order, ["stop big", "big left"]);
  assert.deepEqual(sb.calls, [{ fn: "studio_release", args: { p_job: "big", p_token: "tb", p_reason: "tmp_full" } }]);
  // the stopped run is no longer tracked; the other one is untouched
  assert.deepEqual(trackedRuns().map((x) => x.id), ["small"]);
  resetTmpGuard();
});

test("a run stopped more than max_stops times ends with its credits back instead of going round forever", async () => {
  resetTmpGuard();
  const sb = fakeSb();
  for (let i = 1; i <= TMP_GUARD.max_stops + 1; i++) {
    trackRun("huge", { token: `t${i}`, booked: 0, stop: quiet }); noteRunDir("huge", "/t/h");
    await guardTick(sb, {}, quiet, { root: "/t", measure: sizes({ "/t": 1.9 * GB, "/t/h": 1.5e9 }), cacheDir: "/nowhere" });
  }
  assert.deepEqual(sb.calls.map((c) => c.fn), ["studio_release", "studio_release", "studio_fail"]);
  const fail = sb.calls[2].args;
  assert.equal(fail.p_job, "huge"); assert.equal(fail.p_token, `t${TMP_GUARD.max_stops + 1}`); assert.equal(fail.p_retry, false); assert.equal(fail.p_reason, "tmp_too_big");
  resetTmpGuard();
});

test("under the lines nothing happens; a folder that cannot be read changes nothing", async () => {
  resetTmpGuard();
  let stopped = false;
  trackRun("a", { token: "t", booked: 0, stop: () => { stopped = true; } });
  const sb = fakeSb();
  assert.deepEqual(await guardTick(sb, {}, quiet, { root: "/t", measure: sizes({ "/t": 1.0 * GB }), cacheDir: "/nowhere" }), { used: 1e9, booked: 0 });
  assert.deepEqual(await guardTick(sb, {}, quiet, { root: "/t", measure: sizes({ "/t": null }), cacheDir: "/nowhere" }), { used: null, booked: 0 });
  assert.equal(stopped, false); assert.equal(sb.calls.length, 0);
  assert.equal(tmpAdmission({}).ok, true); // (no reading: through)
  untrackRun("a"); resetTmpGuard();
});

test("duBytes reads a real folder", async () => {
  const d = await mkdtemp(join(tmpdir(), "guard-du-"));
  await writeFile(join(d, "f"), Buffer.alloc(300_000));
  const n = await duBytes(d);
  assert.ok(n != null && n >= 300_000 && n < 1_000_000, String(n));
  assert.equal(await duBytes(join(d, "missing")), null);
  await rm(d, { recursive: true, force: true });
});

test("the reading for the health snapshot: null before the guard runs, then its share, bookings and age; null share when unreadable", async () => {
  resetTmpGuard();
  assert.equal(tmpReading({}), null);
  trackRun("a", { token: "t", booked: 300e6, stop: quiet });
  await guardTick(fakeSb(), {}, quiet, { root: "/t", measure: sizes({ "/t": 0.5 * GB }), cacheDir: "/nowhere", now: () => 1_000 });
  assert.deepEqual(tmpReading({}, 4_000), { used: 0.25, booked_mb: 300, age_s: 3 });
  await guardTick(fakeSb(), {}, quiet, { root: "/t", measure: sizes({ "/t": null }), cacheDir: "/nowhere", now: () => 1_000 });
  assert.equal(tmpReading({}, 1_000)!.used, null);
  resetTmpGuard();
});

test("the guard says its first reading once, and off means it never starts", async () => {
  resetTmpGuard();
  const lines: string[] = [];
  const t = startTmpGuard(() => fakeSb(), {}, (l) => lines.push(l), { root: "/t", measure: sizes({ "/t": 0.04 * GB }), cacheDir: "/nowhere" });
  await new Promise((ok) => setTimeout(ok, 20)); clearInterval(t!);
  assert.deepEqual(lines, ["[tmp-guard] on: 40 MB of 2000 MB used"]);
  assert.equal(startTmpGuard(() => fakeSb(), { STUDIO_TMP_GUARD: "off" }), null);
  resetTmpGuard();
});

test("small runs are never stopped for a folder something else filled (Dec 25: 6-135 MB runs were ended)", async () => {
  resetTmpGuard();
  let stopped = false; const sb = fakeSb();
  trackRun("tiny", { token: "t", booked: 0, stop: () => { stopped = true; } }); noteRunDir("tiny", "/t/x");
  const r = await guardTick(sb, {}, quiet, { root: "/t", measure: sizes({ "/t": 1.9 * GB, "/t/x": 6e6 }), cacheDir: "/nowhere" });
  assert.equal(r.stopped, undefined); assert.equal(stopped, false); assert.equal(sb.calls.length, 0);
  resetTmpGuard();
});

test("a middling run may be stopped to save the server but is never ended for it", async () => {
  resetTmpGuard();
  const sb = fakeSb();
  for (let i = 0; i < 5; i++) {
    trackRun("mid", { token: `t${i}`, booked: 0, stop: quiet }); noteRunDir("mid", "/t/m");
    await guardTick(sb, {}, quiet, { root: "/t", measure: sizes({ "/t": 1.9 * GB, "/t/m": 200e6 }), cacheDir: "/nowhere" });
  }
  assert.deepEqual(sb.calls.map((c) => c.fn), Array(5).fill("studio_release"));
  resetTmpGuard();
});

test("leftover yt-dlp folders are cleared before any run is stopped; ones in use, fresh copies and other folders stay", async () => {
  resetTmpGuard();
  const root = await mkdtemp(join(tmpdir(), "guard-sweep-"));
  for (const d of ["ytdlp-dead01", "ytdlp-live01", "_MEIold", "_MEInew", "studio-clips-abc123"]) { await mkdir(join(root, d)); await writeFile(join(root, d, "f"), "x"); }
  const old = new Date(Date.now() - 20 * 60_000); await utimes(join(root, "_MEIold"), old, old);
  ytdlpTemps.add(join(root, "ytdlp-live01"));
  let stopped = false;
  trackRun("big", { token: "t", booked: 0, stop: () => { stopped = true; } }); noteRunDir("big", "/b");
  const r = await guardTick(fakeSb(), {}, quiet, { root, measure: sizes({ [root]: 1.9 * GB, "/b": 900e6 }), cacheDir: "/nowhere" });
  assert.equal(r.stopped, undefined); assert.equal(stopped, false);
  assert.deepEqual((await readdir(root)).sort(), ["_MEInew", "studio-clips-abc123", "ytdlp-live01"]);
  assert.equal(await sweepLeftovers(root, quiet), 0);
  assert.match(await whatFills(root), /studio-clips- x1/);
  ytdlpTemps.clear(); resetTmpGuard();
  await rm(root, { recursive: true, force: true });
});
