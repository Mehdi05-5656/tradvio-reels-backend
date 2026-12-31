import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { buildSync } from "esbuild";
import { containerCpu, isWeak, looksWeak, percentile, SPEED, startServerSpeed, startVisitor, weakEmail, type SpeedWindow } from "../src/server-speed.js";

const real = JSON.parse(readFileSync(resolve("tests/fixtures/server-speed-windows.json"), "utf8")) as { weak: number[][]; healthy: number[][][] };
const win = ([s, cpu, main]: number[]): SpeedWindow => ({ knocks: 150, p50_ms: 10, p95_ms: s * 1000, cpu, main, lost_pct: null });
const alarms = (rows: number[][]) => rows.map((_, i) => isWeak(rows.slice(Math.max(0, i - SPEED.of + 1), i + 1).map(win)));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("the real slow morning server is caught, and none of the healthy servers of those two days", () => {
  const weak = alarms(real.weak);
  assert.ok(weak.filter(Boolean).length >= 30, String(weak.filter(Boolean).length));
  assert.ok(weak.indexOf(true) * 5 <= 185, "within about three hours of its start, long before the 6:49 outage");
  for (const h of real.healthy) assert.equal(alarms(h).filter(Boolean).length, 0);
  assert.ok(real.healthy.flat().length > 200);
});
test("our own load, our own code, one bad window and unreadable numbers are never called weak", () => {
  const bad = win([5, 0.5, 0.6]);
  assert.equal(looksWeak(bad), true);
  assert.equal(looksWeak({ ...bad, cpu: 0.95 }), false); assert.equal(looksWeak({ ...bad, main: 0.95 }), false); assert.equal(looksWeak({ ...bad, p95_ms: 900 }), false);
  for (const k of ["cpu", "main", "p95_ms"] as const) assert.equal(looksWeak({ ...bad, [k]: null }), false);
  assert.equal(looksWeak({ ...bad, knocks: 5 }), false);
  const ok = win([0.2, 0.5, 0.5]);
  assert.equal(isWeak([]), false); assert.equal(isWeak([bad]), false); assert.equal(isWeak([bad, bad]), true); assert.equal(isWeak([bad, ok, bad]), true);
  assert.equal(isWeak([bad, bad, ok]), false, "over by now"); assert.equal(isWeak([bad, ok, ok, bad]), false, "too far apart");
});
test("reading the processors, the percentiles and the fixed sum", async () => {
  const files: Record<string, string> = { "/sys/fs/cgroup/cpu.stat": "usage_usec 5000000\nuser_usec 1\n", "/sys/fs/cgroup/cpu.max": "800000 100000\n" };
  assert.deepEqual(await containerCpu(async (p) => files[p]), { usec: 5_000_000, cpus: 8 });
  assert.equal(await containerCpu(async (p) => (p.endsWith("max") ? "max 100000" : files[p])), null);
  assert.equal(await containerCpu(async () => { throw new Error("none"); }), null);
  assert.equal(percentile([], 0.95), null); assert.equal(percentile(Array.from({ length: 100 }, (_, i) => i + 1), 0.95), 95);
  assert.match(weakEmail(win([10.2, 0.61, 0.7]), "abc").text, /10\.2 s.*61 %/s);
});
test("the visitor: answered, never answered, refused", async () => {
  const s = createServer((q, r) => { if (q.url === "/healthz") r.end("ok"); }); await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const port = (s.address() as any).port, see = async () => { const v: number[] = [], lost: any[] = []; const stop = startVisitor(port, 20, (m) => { v.push(...m.waits); lost.push(m.lost); }, () => {}, 150); await sleep(700); stop(); return { v, lost }; };
  const ok = await see(); assert.ok(ok.v.length >= 5 && percentile(ok.v, 0.5)! < 100, JSON.stringify(ok.v));
  if (typeof (process as any).threadCpuUsage === "function") assert.ok(ok.lost.some((l) => l != null && l >= 0 && l <= 100), "the fixed sum is timed on live's Node");
  s.removeAllListeners("request"); const mute = await see(); assert.ok(mute.v.length >= 5 && mute.v.every((x) => x === 150));
  s.closeAllConnections(); await new Promise((r) => s.close(r)); const shut = await see(); assert.ok(shut.v.length >= 5 && shut.v.every((x) => x === 150));
});
test("a healthy server is not charged for the gap between visits", async () => {
  const s = createServer((_q, r) => r.end("ok")); await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const v: number[] = [], stop = startVisitor((s.address() as any).port, 500, (m) => v.push(...m.waits), () => {}); await sleep(5200); stop(); s.close();
  assert.ok(v.length >= 9 && v.length <= 11 && Math.max(...v) < 250, JSON.stringify(v));
});
test("off means off; a failing record or reading does not throw", async () => {
  assert.equal(startServerSpeed(1, { env: { STUDIO_SERVER_SPEED: "off" } }), null);
  const said: string[] = [];
  const stop = startServerSpeed(1, { env: {}, log: (l) => said.push(l), visitor: () => () => {}, cpu: async () => { throw new Error("no cgroup"); }, record: (() => {}) as any, knockMs: 5, windowMs: 40 })!;
  await sleep(150); stop(); assert.ok(said.some((l) => l.includes("no cgroup")));
});

// A real server in its own process. "frozen": something outside keeps taking the processor away, as a weak machine does.
// "busy": the program itself is busy. The container's processors are said to be half used in both (no cgroup on a Mac).
const program = `
import { createServer } from "node:http"; import { startServerSpeed } from ${JSON.stringify(resolve("src/server-speed.ts"))};
const s = createServer((_q, r) => r.end("ok")); const t0 = Date.now();
if (process.argv[2] === "busy") setInterval(() => { const e = Date.now() + 700; while (Date.now() < e); }, 710);
s.listen(0, "127.0.0.1", () => { console.log("up"); startServerSpeed((s.address() as any).port, { env: {}, log: () => {}, knockMs: 40, windowMs: 4000,
  cpu: async () => ({ usec: (Date.now() - t0) * 4000, cpus: 8 }),
  record: ((e: any) => console.log("ROW " + JSON.stringify(e.props))) as any, alert: (async (k: string, sub: string) => { console.log("ALERT " + k + " " + sub); return true; }) as any }); });`;
const live = async (mode: string, ms: number) => {
  const dir = mkdtempSync(join(tmpdir(), "speed-")); writeFileSync(join(dir, "p.ts"), program);
  buildSync({ entryPoints: [join(dir, "p.ts")], bundle: true, platform: "node", format: "cjs", outfile: join(dir, "p.cjs"), external: ["pg-native", "cardinal", "@babel/preset-typescript"], logLevel: "silent", nodePaths: [resolve("node_modules")] });
  const c = spawn(process.execPath, [join(dir, "p.cjs"), mode], { stdio: ["ignore", "pipe", "inherit"] }); let out = "";
  c.stdout.on("data", (b) => { out += b; });
  while (!out.includes("up")) await sleep(20);
  const end = Date.now() + ms;
  while (Date.now() < end) { if (mode === "frozen") { c.kill("SIGSTOP"); await sleep(3000); c.kill("SIGCONT"); await sleep(250); } else await sleep(100); }
  c.kill("SIGKILL");
  return { rows: out.split("\n").filter((l) => l.startsWith("ROW ")).map((l) => JSON.parse(l.slice(4))), alerts: out.split("\n").filter((l) => l.startsWith("ALERT ")) };
};
test("a real server: kept from its processor it raises the alarm; quiet or busy with its own work it does not", async () => {
  const [frozen, busy, calm] = await Promise.all([live("frozen", 17_000), live("busy", 13_000), live("calm", 13_000)]);
  console.log(JSON.stringify({ frozen: frozen.rows, busy: busy.rows, calm: calm.rows }));
  for (const r of [frozen, busy, calm]) assert.ok(r.rows.length >= 2);
  assert.ok(frozen.alerts.length >= 1, JSON.stringify(frozen.rows)); assert.match(frozen.alerts[0], /^ALERT weak_server /);
  assert.equal(busy.alerts.length, 0, JSON.stringify(busy.rows)); assert.ok(busy.rows.at(-1).main >= SPEED.main_room);
  assert.equal(calm.alerts.length, 0); assert.ok(calm.rows.at(-1).p95_ms < 1000);
});
