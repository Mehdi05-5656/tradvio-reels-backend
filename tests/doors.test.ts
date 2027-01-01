import test from "node:test"; import assert from "node:assert/strict";
import http from "node:http"; import net from "node:net";
import { doorCount, keepAliveSeconds, openDoors } from "../src/doors.js";
import { heldUs, startDoorWatch, sumLooks, waitingAt } from "../src/door-watch.js";

const app = () => http.createServer((q, r) => { if (q.url === "/slow") setTimeout(() => r.end("slow"), 300); else r.end("ok"); });
const get = (port: number, path = "/", agent: http.Agent | false = false) => new Promise<string>((ok, no) => { http.get({ port, host: "127.0.0.1", path, agent: agent as any }, (r) => { let s = ""; r.on("data", (d) => { s += d; }); r.on("end", () => ok(s)); }).on("error", no); });
const portOf = (s: http.Server) => (s.address() as net.AddressInfo).port;

test("settings: unset is one door and Node's own keep-alive", () => {
  assert.equal(doorCount({}), 1); assert.equal(doorCount({ STUDIO_DOORS: "16" }), 16); assert.equal(doorCount({ STUDIO_DOORS: "500" }), 32);
  for (const x of ["0", "-3", "x", ""]) assert.equal(doorCount({ STUDIO_DOORS: x }), 1);
  assert.equal(keepAliveSeconds({}), null); assert.equal(keepAliveSeconds({ STUDIO_KEEPALIVE_S: "120" }), 120); assert.equal(keepAliveSeconds({ STUDIO_KEEPALIVE_S: "1" }), 5); assert.equal(keepAliveSeconds({ STUDIO_KEEPALIVE_S: "no" }), null);
});
test("one door: nothing about the server changes", async () => {
  const s = app(), was = [s.keepAliveTimeout, s.headersTimeout]; const d = await openDoors(s, 0, "127.0.0.1", { env: {}, log: () => {} });
  assert.equal(d.count, 1); assert.deepEqual([s.keepAliveTimeout, s.headersTimeout], was); assert.equal(await get(portOf(s)), "ok");
  await new Promise<void>((ok) => { d.close(() => ok()); d.closeIdleConnections(); });
});
test("several doors: every one answers; where the system refuses there is one and it answers", async () => {
  const s = app(), said: string[] = []; const d = await openDoors(s, 0, "127.0.0.1", { env: { STUDIO_DOORS: "4", STUDIO_KEEPALIVE_S: "120" }, log: (l) => said.push(l) });
  assert.equal(d.count, process.platform === "linux" ? 4 : 1); assert.equal(s.keepAliveTimeout, 120_000); assert.ok(s.headersTimeout > 120_000);
  assert.deepEqual([...new Set(await Promise.all(Array.from({ length: 60 }, () => get(portOf(s)))))], ["ok"]);
  // stopping: requests in flight finish, idle ones are let go, nobody new gets in
  const port = portOf(s), agent = new http.Agent({ keepAlive: true }); await get(port, "/", agent);
  const going = Promise.all(Array.from({ length: 12 }, () => get(port, "/slow"))); await new Promise((r) => setTimeout(r, 80));
  const closed = new Promise<void>((ok) => { d.close(() => ok()); d.closeIdleConnections(); });
  assert.ok((await going).every((x) => x === "slow")); await closed; await assert.rejects(get(port)); agent.destroy();
});
test("a taken port is an error, not a second try", async () => {
  const a = app(); await openDoors(a, 0, "127.0.0.1", { env: {}, log: () => {} });
  await assert.rejects(openDoors(app(), portOf(a), "127.0.0.1", { env: {}, log: () => {} }), /EADDRINUSE/); a.close();
});
test("the line outside is read from the listening sockets of our port only", () => {
  const t = "  sl  local_address rem_address   st tx_queue rx_queue tr\n   0: 00000000:2710 00000000:0000 0A 00000000:00000007 00:0\n   1: 00000000:2710 00000000:0000 0A 00000000:0000000A 00:0\n   2: 00000000:1F90 00000000:0000 0A 00000000:00000063 00:0\n   3: 0100007F:2710 0100007F:C001 01 00000000:00000020 00:0\n";
  assert.equal(waitingAt(t, 10000), 17); assert.equal(waitingAt("", 10000), 0);
  assert.equal(heldUs("usage_usec 5\nnr_throttled 2\nthrottled_usec 12345\n"), 12345); assert.equal(heldUs("usage_usec 5\n"), null);
});
test("the recorder counts, sums and records; off means off", async () => {
  const s = app(); await openDoors(s, 0, "127.0.0.1", { env: {}, log: () => {} }); const got: any[] = [], said: string[] = [];
  assert.equal(startDoorWatch(s, 1, 1, { env: { STUDIO_DOOR_WATCH: "off" } }), null);
  const stop = startDoorWatch(s, portOf(s), 1, { env: {}, log: (l) => said.push(l), record: ((e: any) => got.push(e)) as any, everyMs: 100 })!;
  for (let i = 0; i < 8; i++) await get(portOf(s));
  const e = performance.now() + 250; while (performance.now() < e); // a long turn
  while (!got.length) await new Promise((r) => setTimeout(r, 20));
  stop(); s.close(); const p = got[0].props;
  assert.equal(got[0].name, "door_watch"); assert.equal(p.looks, 30); assert.equal(p.conns, 8); assert.equal(p.reqs, 8); assert.ok(p.delay_ms_max >= 100, String(p.delay_ms_max)); assert.ok(p.turn_ms_max > 0);
  assert.deepEqual(sumLooks([]), { looks: 0, turn_ms: null, turn_ms_max: null, delay_ms_max: null, conns: 0, reqs: 0, waiting_max: null, held_pct: null, held_pct_max: null });
});
