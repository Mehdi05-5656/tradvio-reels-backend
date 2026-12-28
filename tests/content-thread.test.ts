// The Content page's numbers off the server's main thread (src/admin-thread.ts contentThread, src/studio-content-answer.ts).
import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { contentThread } from "../src/admin-thread.js";
import { contentAnswerer, type ContentAsk } from "../src/studio-content-answer.js";
import { registerContentPerf } from "../src/studio-content-perf-routes.js";
import { clearAdminCacheForTests } from "../src/studio-admin-auth.js";

const T0 = Date.parse("2026-12-28T18:00:00Z");
const empty = { accounts: [], videos: [], snapshots: [], account_snapshots: [], signups: [], pulls: [], spike_flags: [] };
const noSales = { rows: [], error: null, creatorPay: { rows: [], ready: true }, tools: new Map(), firstTools: new Map() };
const ask = (over: Partial<ContentAsk> = {}): ContentAsk => ({ fn: "page", days: 7, tz: -480, from: null, to: null, hide_pre: false, internal: false, fresh: false, pulling: false, now: T0, ...over });
const dir = mkdtempSync(join(tmpdir(), "content-thread-"));
const worker = (body: string) => { const f = join(dir, `w${Math.random().toString(36).slice(2)}.cjs`); writeFileSync(f, `const { parentPort, threadId } = require("node:worker_threads");\n${body}`); return f; };

test("a read is kept a minute from when it ended; a change drops it, also when it is made while the read runs", async () => {
  let loads = 0, hold: Promise<void> | null = null;
  const answer = contentAnswerer(() => ({}) as any, { env: {}, log: () => {}, load: (async () => { loads++; if (hold) await hold; return empty; }) as any, sales: async () => noSales as any });
  await Promise.all([answer(ask()), answer(ask({ days: 30 })), answer(ask({ fn: "features" }))]);
  assert.equal(loads, 1, "three asks, one read");
  await answer(ask({ now: T0 + 55_000 })); assert.equal(loads, 1);
  await answer(ask({ now: T0 + 70_000 })); assert.equal(loads, 2, "after a minute it is read again");
  await answer(ask({ now: T0 + 70_000, fresh: true })); assert.equal(loads, 3, "fresh=1 reads again");
  await answer({ fn: "drop", what: "data" });
  let go!: () => void; hold = new Promise((r) => { go = r; });
  const slow = answer(ask({ now: T0 + 71_000 })); await new Promise((r) => setTimeout(r, 10));
  await answer({ fn: "drop", what: "data" }); go(); hold = null; await slow;
  assert.equal(loads, 4);
  await answer(ask({ now: T0 + 72_000 })); assert.equal(loads, 5, "the read that began before the change is not shown after it");
});

test("a range that makes no sense is a 400 with the same words; a good one is 200", async () => {
  const answer = contentAnswerer(() => ({}) as any, { env: {}, log: () => {}, load: (async () => empty) as any, sales: async () => noSales as any });
  const bad = await answer(ask({ from: "2026-12-20", to: "2026-12-01" }));
  assert.equal(bad.status, 400); assert.equal(JSON.parse(bad.body).error, "invalid_range");
  assert.equal((await answer(ask({ fn: "features", from: "2026-12-20" }))).status, 400);
  assert.equal((await answer(ask({ from: "2026-12-01", to: "2026-12-20" }))).status, 200);
});

test("the Content thread: the server's thread stays free while it works; a word to it needs no answer, and none is started for one", async () => {
  const file = worker(`let said = 0; parentPort.on("message", (m) => { if (m.call.fn === "drop") { said++; parentPort.postMessage({ id: m.id, ok: true, body: "{}" }); return; } const t = Date.now(); while (Date.now() - t < 500) {} parentPort.postMessage({ id: m.id, ok: true, body: JSON.stringify({ said, threadId }) }); });`);
  const th = contentThread({ env: { STUDIO_CONTENT_WORKER: file }, log: () => {} })!;
  try {
    th.tell({ fn: "drop", what: "data" });
    let ticks = 0; const tick = setInterval(() => ticks++, 25);
    const a = JSON.parse(await th.ask(ask())); clearInterval(tick);
    assert.equal(a.said, 0, "no thread ran, so there was nothing to tell"); assert.ok(ticks >= 12, `${ticks} ticks`);
    th.tell({ fn: "drop", what: "sales" });
    assert.deepEqual(JSON.parse(await th.ask(ask())), { said: 1, threadId: a.threadId });
  } finally { th.stop(); }
});

test("off or not built: no thread, said in the log", () => {
  const lines: string[] = [], log = (l: string) => lines.push(l);
  assert.equal(contentThread({ env: { STUDIO_CONTENT_THREAD: "off", STUDIO_CONTENT_WORKER: worker("") }, log }), null);
  assert.equal(contentThread({ env: { STUDIO_CONTENT_WORKER: join(dir, "none.cjs") }, log }), null);
  assert.match(lines[0], /^\[content\] .*\(STUDIO_CONTENT_THREAD=off\)$/); assert.match(lines[1], /none\.cjs\)$/);
});

test("the routes pass the thread's answer on, owner only; a change reaches it; a failed ask is a 500 as before", async () => {
  clearAdminCacheForTests();
  const ME = "cccccccc-0000-4000-8000-00000000000c", app = express(), asked: any[] = [], told: any[] = [];
  let who: any = { user_id: "aaaaaaaa-0000-4000-8000-00000000000a" }, mode = "ok";
  app.use(express.json(), (req, _r, next) => { (req as any).auth = who; next(); });
  const sb: any = { auth: { admin: { getUserById: async (id: string) => ({ data: { user: { id, email: id === ME ? "support@clone8.io" : "ann@example.com", email_confirmed_at: "2026-01-01T00:00:00Z" } } }) } },
    from: () => ({ upsert: async () => ({ error: null }) }) };
  registerContentPerf(app, () => sb, { env: { STUDIO_CONTENT_PERF_ENABLED: "true" }, log: () => {}, now: () => T0,
    thread: { ask: async (c) => { asked.push(c); if (mode === "die") throw new Error("the Content thread stopped (exit 1)"); return JSON.stringify(mode === "bad" ? { status: 400, body: '{"error":"invalid_range"}' } : { status: 200, body: '{"n":1}' }); }, tell: (c) => { told.push(c); }, stop: () => {} } });
  const srv = app.listen(0), at = `http://127.0.0.1:${(srv.address() as any).port}/api/studio/admin/content`;
  try {
    assert.equal((await fetch(at)).status, 404); assert.equal(asked.length, 0);
    who = { user_id: ME, email: "support@clone8.io" };
    const r = await fetch(`${at}?days=all&tz=-480&hide_pre=1&internal=1&fresh=1`);
    assert.equal(r.status, 200); assert.equal(r.headers.get("content-type"), "application/json; charset=utf-8"); assert.equal(r.headers.get("cache-control"), "private, no-store"); assert.equal(await r.text(), '{"n":1}');
    assert.deepEqual(asked[0], { fn: "page", days: null, tz: -480, from: null, to: null, hide_pre: true, internal: true, fresh: true, pulling: false, now: T0 });
    await fetch(`${at}/features?from=2026-12-01&to=2026-12-02`);
    assert.deepEqual([asked[1].fn, asked[1].days, asked[1].from, asked[1].to], ["features", 30, "2026-12-01", "2026-12-02"]);
    assert.equal((await fetch(`${at}/creator-pay`, { method: "POST", headers: { "content-type": "application/json" }, body: '{"month":"2026-12","usd":5}' })).status, 200);
    assert.deepEqual(told, [{ fn: "drop", what: "sales" }]);
    mode = "bad"; assert.equal((await fetch(at)).status, 400);
    mode = "die"; const f = await fetch(at); assert.equal(f.status, 500); assert.deepEqual(await f.json(), { error: "content_failed" });
  } finally { srv.close(); }
});
