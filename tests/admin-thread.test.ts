// The Admin page's numbers off the server's main thread (src/admin-thread.ts, src/studio-admin.ts adminAnswerer), and
// the loop that held the server for two minutes (Dec 10 2026, docs/incidents/2026-12-10-admin-page-freezes-server.md).
import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ADMIN_READ, adminAnswerer, computeAdmin, gate, jobCost, loadAdminData, paymentsFrom, registerStudioAdmin, stripeFee, type AdminData } from "../src/studio-admin.js";
import { adminThread } from "../src/admin-thread.js";
import { clearAdminCacheForTests } from "../src/studio-admin-auth.js";

const NOW = new Date("2026-12-10T18:00:00Z");
const uid = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
/** Made-up rows in the live tables' shapes: `people` sign-ups, `events` events (a third of them paid calls), a few
 *  hundred payers and jobs. Seeded, so every run is the same. */
function rows(people: number, events: number): AdminData {
  let s = 7;
  const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  const t1 = NOW.getTime(), t0 = t1 - 40 * 86400000;
  const when = () => new Date(t0 + rnd() * (t1 - t0)).toISOString();
  const busy = Array.from({ length: Math.max(3, Math.round(people * 0.05)) }, () => Math.floor(rnd() * people));
  const someone = () => uid(rnd() < 0.7 ? busy[Math.floor(rnd() * busy.length)] : Math.floor(rnd() * people));
  const users = Array.from({ length: people }, (_, i) => ({ id: uid(i), email: `u${i}@example.com`, created_at: when(), email_confirmed_at: when(), last_sign_in_at: when() }));
  const customers = users.map((u, i) => ({ user_id: u.id, stripe_customer_id: i % 20 === 0 ? `cus_${i}` : null, plan_id: null, status: "none", onboarding: {}, created_at: u.created_at }));
  const payers = customers.filter((c) => c.stripe_customer_id);
  const stripe = Array.from({ length: 300 }, (_, i) => ({ id: `evt_${i}`, type: "invoice.paid", received_at: when(), payload: { livemode: true, data: { object: { id: `in_${i}`, customer: payers[Math.floor(rnd() * payers.length)].stripe_customer_id, amount_paid: 1900 + Math.floor(rnd() * 9000), billing_reason: "subscription_cycle", lines: { data: [] } } } } }));
  const jobs = Array.from({ length: 400 }, (_, i) => ({ id: `job-${i}`, user_id: someone(), tool: "swap", status: "done", options: { model: "light" }, credits_reserved: 80, credits_charged: 80, attempts: 1, progress: { spend_usd: Math.round(rnd() * 300) / 100, spend_priced: "billed" }, outputs: [{ duration: 10 }], error_code: null, created_at: when(), started_at: null, finished_at: null }));
  const ev = Array.from({ length: events }, (_, i) => { const paid = i % 3 === 0; return { user_id: i % 25 === 0 ? null : someone(), kind: paid ? (i % 2 ? "claude" : "vendor") : "page", name: paid ? "assistant" : "home", usd: paid ? Math.round(rnd() * 500) / 1e4 : null, props: {}, created_at: when() }; }).sort((a, b) => a.created_at.localeCompare(b.created_at));
  return { users, customers, jobs, ledger: [], stripe, conversations: [], automations: [], posts: [], profiles: [], insights: [], perfAccounts: [], assets: [], events: ev, memory: [], eventCostsInJobs: new Map(busy.slice(0, 40).map((i) => [uid(i), 0.5])) };
}

test("6,000 sign-ups and 100,000 events: the numbers come in seconds, and each person's cost and profit are what the rows say", () => {
  const d = rows(6000, 100_000);
  const t = Date.now();
  const m = computeAdmin(d, { days: 30, includeInternal: true, now: NOW }, {});
  const took = Date.now() - t;
  // looked up person by person (every event for every sign-up) this took 25 s here and two minutes on the server
  assert.ok(took < 5000, `worked out in ${took} ms`);
  assert.equal(m.users.length, 6000);
  // the direct way, for the 60 people with the most events and 60 others
  const pays = paymentsFrom(d.stripe, d.ledger, d.customers, {}).payments;
  const r2 = (x: number) => Math.round(x * 100) / 100;
  const count = new Map<string, number>();
  for (const e of d.events) if (e.user_id) count.set(e.user_id, (count.get(e.user_id) ?? 0) + 1);
  const picked = [...[...count.entries()].sort((a, b) => b[1] - a[1]).slice(0, 60).map(([u]) => u), ...Array.from({ length: 60 }, (_, i) => uid(i * 97))];
  let withCost = 0, withPay = 0;
  for (const u of picked) {
    const row = m.users.find((x) => x.user_id === u)!;
    const calls = d.events.filter((e) => e.user_id === u && (e.kind === "claude" || e.kind === "vendor")).reduce((n, e) => n + Number(e.usd ?? 0), 0);
    const cost = d.jobs.filter((j) => j.user_id === u).reduce((n, j) => n + jobCost(j, {}).usd, 0) + Math.max(0, calls - (d.eventCostsInJobs!.get(u) ?? 0));
    const mine = pays.filter((p) => p.user_id === u);
    const paid = mine.reduce((n, p) => n + p.usd, 0), fees = mine.reduce((n, p) => n + stripeFee(p.usd), 0);
    assert.equal(row.cost_usd, r2(cost), `cost of ${u}`);
    assert.equal(row.profit_usd, r2(paid - fees - cost), `profit of ${u}`);
    if (cost > 0) withCost++; if (paid > 0) withPay++;
  }
  assert.ok(withCost >= 60 && withPay >= 3, `the check covered people with costs (${withCost}) and with payments (${withPay})`);
});

test("asks that arrive together share one read of the tables; the read is kept a minute from when it ended", async () => {
  let loads = 0, clock = 1_000_000; const lines: string[] = [];
  const answer = adminAnswerer(async () => { loads++; await new Promise((r) => setTimeout(r, 30)); clock += 90_000; /* a read that took 90 s */ return rows(20, 50); }, {}, { log: (l) => lines.push(l), now: () => clock });
  const [a, b, c] = await Promise.all([answer({ fn: "metrics", days: 30, internal: false }), answer({ fn: "metrics", days: 7, internal: true }), answer({ fn: "log", q: {} })]);
  assert.equal(loads, 1, "three asks, one read");
  assert.equal(JSON.parse(a).range.days, 30); assert.equal(JSON.parse(b).include_internal, true); assert.equal(JSON.parse(c).per, 50);
  assert.match(lines[0], /^\[admin\] read \d+\.\d s \(20 sign-ups, 400 jobs, 50 events\)$/);
  clock += 59_000; await answer({ fn: "metrics", days: 30, internal: false });
  assert.equal(loads, 1, "59 s after a read that took 90 s: still the same rows (the minute counts from its end)");
  await answer({ fn: "metrics", days: 30, internal: false, fresh: true });
  assert.equal(loads, 2, "fresh=1 reads again");
  clock += 61_000; await answer({ fn: "log", q: {}, csv: true });
  assert.equal(loads, 3, "after a minute the next ask reads again");
  assert.match(await answer({ fn: "log", q: {}, csv: true }), /^time_utc,email,country,/);
});

test("a read that fails is a failed ask for everyone waiting on it, and the next ask reads again", async () => {
  let loads = 0;
  const answer = adminAnswerer(async () => { if (++loads === 1) throw new Error("the database did not answer"); return rows(5, 5); }, {}, { log: () => {} });
  const both = await Promise.allSettled([answer({ fn: "metrics", days: 30, internal: false }), answer({ fn: "metrics", days: 7, internal: false })]);
  assert.deepEqual(both.map((x) => x.status), ["rejected", "rejected"]); assert.equal(loads, 1);
  assert.equal(JSON.parse(await answer({ fn: "metrics", days: 30, internal: false })).range.days, 30);
});

const dir = mkdtempSync(join(tmpdir(), "admin-thread-"));
const worker = (body: string) => { const f = join(dir, `w${Math.random().toString(36).slice(2)}.cjs`); writeFileSync(f, `const { parentPort, threadId } = require("node:worker_threads");\n${body}`); return f; };

test("the Admin thread: the answer comes back, and the server's thread stays free while it is worked out", async () => {
  // the stand-in spins its own thread for 600 ms per ask, then answers with what it was asked
  const th = adminThread({ env: { STUDIO_ADMIN_WORKER: worker(`parentPort.on("message", (m) => { const t = Date.now(); while (Date.now() - t < 600) {} parentPort.postMessage({ id: m.id, ok: true, body: JSON.stringify({ thread: threadId, call: m.call }) }); });`) }, log: () => {} })!;
  try {
    let ticks = 0; const tick = setInterval(() => ticks++, 50);
    const [a, b] = await Promise.all([th.ask({ fn: "metrics", days: 30, internal: false }), th.ask({ fn: "log", q: { page: 2 } })]);
    clearInterval(tick);
    assert.deepEqual(JSON.parse(a).call, { fn: "metrics", days: 30, internal: false }); assert.deepEqual(JSON.parse(b).call, { fn: "log", q: { page: 2 } });
    assert.equal(JSON.parse(a).thread, JSON.parse(b).thread, "one thread answers both (it keeps the rows it read)");
    assert.ok(ticks >= 16, `this thread kept running (${ticks} ticks of 50 ms in 1.2 s)`);
  } finally { th.stop(); }
});

test("the Admin thread: a failed ask, a thread that dies and a thread that never answers are failed asks, never a hang; the next ask starts a new thread", async () => {
  const lines: string[] = [];
  const th = adminThread({ env: { STUDIO_ADMIN_WORKER: worker(`parentPort.on("message", (m) => { const c = m.call; if (c.days === 1) parentPort.postMessage({ id: m.id, ok: false, error: "the database did not answer" }); else if (c.days === 2) process.exit(3); else if (c.days === 3) throw new Error("boom"); else if (c.days === 4) return; else parentPort.postMessage({ id: m.id, ok: true, body: String(threadId) }); });`) }, log: (l) => lines.push(l), patience_ms: 300 })!;
  const ask = (days: number) => th.ask({ fn: "metrics", days, internal: false });
  try {
    const first = await ask(30);
    await assert.rejects(ask(1), /the database did not answer/);
    assert.equal(await ask(30), first, "a failed ask leaves the thread running");
    await assert.rejects(ask(2), /stopped \(exit 3\)/);
    const second = await ask(30);
    assert.notEqual(second, first, "a new thread after the old one died");
    await assert.rejects(Promise.all([ask(3), ask(30)]), /boom/);
    await assert.rejects(ask(4), /took too long/);
    assert.ok(lines.some((l) => /no answer in 0 s, let go/.test(l)), lines.join(" / "));
    assert.match(await ask(30), /^\d+$/);
  } finally { th.stop(); }
});

test("the Admin thread is let go when it has been quiet, and comes back with the next ask", async () => {
  const th = adminThread({ env: { STUDIO_ADMIN_WORKER: worker(`parentPort.on("message", (m) => parentPort.postMessage({ id: m.id, ok: true, body: String(threadId) }));`) }, log: () => {}, idle_ms: 150 })!;
  try {
    const first = await th.ask({ fn: "metrics", days: 30, internal: false });
    assert.equal(await th.ask({ fn: "metrics", days: 30, internal: false }), first);
    await new Promise((r) => setTimeout(r, 400));
    assert.notEqual(await th.ask({ fn: "metrics", days: 30, internal: false }), first, "a new thread after the quiet time");
  } finally { th.stop(); }
});

test("no worker file (a local run without a build) or the switch off: no thread, said in the log", () => {
  const lines: string[] = [];
  assert.equal(adminThread({ env: { STUDIO_ADMIN_WORKER: join(dir, "missing.cjs") }, log: (l) => lines.push(l) }), null);
  assert.equal(adminThread({ env: { STUDIO_ADMIN_THREAD: "off", STUDIO_ADMIN_WORKER: worker("") }, log: (l) => lines.push(l) }), null);
  assert.match(lines[0], /^\[admin\] the numbers are worked out on the main thread \(no .*missing\.cjs\)$/);
  assert.match(lines[1], /\(STUDIO_ADMIN_THREAD=off\)$/);
});

test("the routes pass the thread's answer on as it is: JSON for the numbers and the log, a spreadsheet for the download; only to the owner", async () => {
  clearAdminCacheForTests();
  const ME = "cccccccc-0000-4000-8000-000000000003", A = "aaaaaaaa-0000-4000-8000-000000000001";
  const app = express();
  let who: any = null;
  app.use((req, _res, next) => { (req as any).auth = who; next(); });
  const sb = { auth: { admin: { getUserById: async (id: string) => ({ data: { user: id === ME ? { id: ME, email: "support@clone8.io", email_confirmed_at: NOW.toISOString() } : { id, email: "ann@example.com", email_confirmed_at: NOW.toISOString() } } }) } } } as any;
  const asked: any[] = [];
  let fail = false;
  registerStudioAdmin(app, () => sb, { env: {}, thread: { ask: async (c) => { asked.push(c); if (fail) throw new Error("the Admin thread stopped (exit 1)"); return c.fn === "log" && c.csv ? "time_utc,email\r\n" : JSON.stringify({ from: "the thread", fn: c.fn }); }, stop: () => {} } });
  const srv = app.listen(0); const at = `http://127.0.0.1:${(srv.address() as any).port}/api/studio/admin`;
  try {
    who = { user_id: A, email: "ann@example.com" };
    assert.equal((await fetch(`${at}/metrics`)).status, 404); assert.equal((await fetch(`${at}/log`)).status, 404);
    assert.equal(asked.length, 0, "nobody but the owner reaches the thread");
    who = { user_id: ME, email: "support@clone8.io" };
    const m = await fetch(`${at}/metrics?days=all&internal=1&fresh=1`);
    assert.equal(m.status, 200); assert.match(m.headers.get("content-type")!, /^application\/json/); assert.deepEqual(await m.json(), { from: "the thread", fn: "metrics" });
    assert.deepEqual(asked[0], { fn: "metrics", days: null, internal: true, fresh: true });
    const l = await fetch(`${at}/log?page=3&user=${A}`);
    assert.match(l.headers.get("content-type")!, /^application\/json/); assert.deepEqual(await l.json(), { from: "the thread", fn: "log" });
    assert.deepEqual(asked[1], { fn: "log", q: { user: A, from: null, to: null, includeInternal: false, page: 3 }, csv: false, fresh: false });
    const c = await fetch(`${at}/log?format=csv`);
    assert.match(c.headers.get("content-type")!, /^text\/csv/); assert.match(c.headers.get("content-disposition")!, /clone8-activity-/); assert.equal(await c.text(), "time_utc,email\r\n");
    fail = true;
    const f = await fetch(`${at}/metrics`);
    assert.equal(f.status, 500); assert.deepEqual(await f.json(), { error: "admin_failed" });
  } finally { srv.close(); }
});

// a stand-in database: each table's rows, filtered, put in order and served in the pages the read asks for, each ask
// taking a moment; it counts the asks and how many were in flight at once. A table set to null is "not there yet".
type Asks = { now: number; most: number; n: number };
const fakeDb = (tables: Record<string, any[] | null>, users: any[], asks: Asks = { now: 0, most: 0, n: 0 }) => {
  const ask = async <T>(f: () => T): Promise<T> => { asks.n++; asks.most = Math.max(asks.most, ++asks.now); await new Promise((r) => setTimeout(r, 2)); asks.now--; return f(); };
  return {
    auth: { admin: { listUsers: ({ page, perPage }: any) => ask(() => ({ data: { users: users.slice((page - 1) * perPage, page * perPage) } })) } },
    from: (t: string) => {
      const keep: Array<(r: any) => boolean> = [], by: string[] = []; let top: number | null = null;
      const rows = () => {
        if (tables[t] === null) return { data: null, error: { message: `relation "public.${t}" does not exist` } };
        const out = (tables[t] ?? []).filter((r) => keep.every((k) => k(r)));
        if (by.length) out.sort((a, b) => { for (const c of by) { if (a[c] < b[c]) return -1; if (a[c] > b[c]) return 1; } return 0; });
        return { data: out, error: null };
      };
      const q: any = {
        select: () => q, in: () => q, not: () => q,
        order: (c: string) => { by.push(c); return q; }, limit: (n: number) => { top = n; return q; },
        gte: (c: string, v: string) => { keep.push((r) => r[c] >= v); return q; }, lt: (c: string, v: string) => { keep.push((r) => r[c] < v); return q; },
        range: (from: number, to: number) => ask(() => { const r = rows(); return r.error ? r : { data: r.data!.slice(from, to + 1), error: null }; }),
        then: (ok: any, bad: any) => ask(() => { const r = rows(); return r.error ? r : { data: r.data!.slice(0, top ?? undefined), error: null }; }).then(ok, bad),
      };
      return q;
    },
  } as any;
};
// events as the table holds them: an id each, many written at the same instant (one insert carries a batch), and the
// ids of a batch not in the order the rows sit in
const withIds = (events: any[]) => events.map((e, i) => ({ ...e, id: i ^ 3, created_at: events[i - (i % 7)].created_at }));
const inOrder = (events: any[]) => [...events].sort((a, b) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : a.id - b.id));

test("events are read past the 200,000th (the newest were missing from the numbers from Dec 2 to Dec 10 2026)", async () => {
  assert.ok(ADMIN_READ.events >= 2_000_000 && ADMIN_READ.sign_ups >= 200_000);
  const d = rows(30, 4500), events = withIds(d.events);
  const got = await loadAdminData(fakeDb({ studio_events: events, studio_jobs: d.jobs }, d.users), { events: 6000 });
  assert.equal(got.events.length, 4500); assert.equal(got.users.length, 30); assert.equal(got.cut, undefined);
  assert.equal(got.events[4499].created_at, inOrder(events)[4499].created_at, "the newest event is there");
  assert.ok(!computeAdmin(got, { days: 30, includeInternal: true, now: NOW }, {}).notes.some((n) => /Not everything/.test(n)));
});

test("a read that stops at its limit is never silent: the notes say what is missing, first, and so does the log", async () => {
  const d = rows(2500, 4500), events = withIds(d.events);
  const got = await loadAdminData(fakeDb({ studio_events: events, studio_jobs: d.jobs }, d.users), { events: 3000, sign_ups: 2000 });
  assert.equal(got.events.length, 3000); assert.equal(got.users.length, 2000);
  assert.deepEqual(got.events.map((e) => e.id), inOrder(events).slice(0, 3000).map((e) => e.id), "the oldest 3,000 are kept; the newest are the ones missing");
  assert.deepEqual(got.cut, ["sign-ups", "events (pages opened, Claude and other paid calls, emails, checkouts)"]);
  const m = computeAdmin(got, { days: 30, includeInternal: true, now: NOW }, {});
  assert.equal(m.notes[0], "Not everything is counted: the read of sign-ups and of events (pages opened, Claude and other paid calls, emails, checkouts) stopped at its limit, so the newest are missing from these numbers.");
  const lines: string[] = [];
  await adminAnswerer(async () => got, {}, { log: (l) => lines.push(l) })({ fn: "metrics", days: 30, internal: false });
  assert.match(lines[0], /; NOT READ TO THE END: sign-ups, events \(pages opened/);
});

test("the tables are read side by side, the events a day at a time, never more than six asks of the database in flight; every row once, in order", async () => {
  // 12,000 events over 40 days, a third of them on two busy days (pages of one day are asked several at a time);
  // 5,300 sign-ups and customers (6 pages each); an event dated tomorrow (a clock ahead of ours)
  const d = rows(5300, 12_000), busy = ["2026-11-25", "2026-11-26"];
  const events = withIds(d.events.map((e, i) => (i % 3 === 0 ? { ...e, created_at: `${busy[i % 2]}T${e.created_at.slice(11)}` } : e)).sort((a, b) => a.created_at.localeCompare(b.created_at)));
  events.push({ ...events[0], id: 999_999, created_at: new Date(Date.now() + 86_400_000 + 5000).toISOString() });
  const asks: Asks = { now: 0, most: 0, n: 0 };
  const got = await loadAdminData(fakeDb({ studio_events: events, studio_jobs: d.jobs, studio_customers: d.customers }, d.users, asks));
  assert.deepEqual(got.events.map((e) => e.id), inOrder(events).map((e) => e.id), "every event once, oldest first, same-instant rows by id");
  assert.equal(got.users.length, 5300); assert.deepEqual(got.users.map((u) => u.id), d.users.map((u) => u.id));
  assert.deepEqual(got.customers.map((c) => c.user_id), [...d.customers].sort((a, b) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0)).map((c) => c.user_id), "customers oldest first, each once");
  assert.equal(got.jobs.length, 400); assert.equal(got.cut, undefined);
  assert.equal(asks.most, 6, `six in flight at the most (${asks.most})`);
  assert.ok(asks.n < 110, `${asks.n} asks`);
  // one after the other this is some 95 asks of 2 ms and more; side by side it is a fraction of that
  const same = computeAdmin(got, { days: 30, includeInternal: true, now: NOW }, {});
  assert.equal(same.users.length, 5300);
});

test("no events yet, or no events table yet: the read is empty, not an error", async () => {
  const d = rows(10, 5);
  assert.deepEqual((await loadAdminData(fakeDb({ studio_events: [], studio_jobs: d.jobs }, d.users))).events, []);
  assert.deepEqual((await loadAdminData(fakeDb({ studio_events: null, studio_jobs: d.jobs }, d.users))).events, []);
});

test("the gate: no more than its number at once, everyone gets a turn, a failure frees the place", async () => {
  const go = gate(3); let now = 0, most = 0;
  const work = (i: number) => go(async () => { most = Math.max(most, ++now); await new Promise((r) => setTimeout(r, 3)); now--; if (i === 4) throw new Error("this one failed"); return i; });
  const got = await Promise.allSettled(Array.from({ length: 12 }, (_, i) => work(i)));
  assert.equal(most, 3);
  assert.deepEqual(got.map((x) => (x.status === "fulfilled" ? x.value : "failed")), [0, 1, 2, 3, "failed", 5, 6, 7, 8, 9, 10, 11]);
});
