import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { PLANS } from "../src/studio.js";
import { registerStudios, MAX_QUOTE_PARTS } from "../src/studio-studios.js";
import { quoteGen } from "../src/studios-gen.js";

const U = "11111111-1111-4111-8111-111111111111", P = "22222222-2222-4222-8222-222222222222", ENV = { STUDIO_EDITING_STUDIOS_ENABLED: "1", STUDIO_EDITING_STUDIOS_OPEN: "1" };

/** The real route over HTTP, on a pretend database that counts its reads. */
async function serve(o: { plan?: string | null } = {}) {
  const seen = { reads: 0 };
  const t: Record<string, any[]> = { studio_customers: o.plan === null ? [] : [{ user_id: U, status: o.plan ?? "active", owner_pass: false }], studio_projects: [{ id: P, user_id: U, composition_rev: 0 }] };
  const sb: any = { from(table: string) {
    const f: Array<[string, any]> = [];
    const q: any = { select: () => q, eq: (k: string, v: any) => { f.push([k, v]); return q; }, maybeSingle: async () => { seen.reads++; return { data: (t[table] ?? []).find((r) => f.every(([k, v]) => r[k] === v)) ?? null, error: null }; } };
    return q;
  }, auth: { admin: { getUserById: async () => ({ data: { user: null }, error: null }) } } };
  const app = express(); app.use(express.json({ limit: "5mb" }));
  app.use((req: any, _res, next) => { const u = req.headers["x-test-user"]; if (u) req.auth = { user_id: u }; next(); });
  registerStudios(app, () => sb, { env: ENV, log: () => {} });
  const server = app.listen(0, "127.0.0.1"); await new Promise((r) => server.once("listening", r));
  const ask = async (body: any, user: string | null = U, id = P) => {
    const r = await fetch(`http://127.0.0.1:${(server.address() as any).port}/api/studio/studios/${id}/quote`, { method: "POST", headers: { "content-type": "application/json", ...(user ? { "x-test-user": user } : {}) }, body: JSON.stringify(body) });
    return { status: r.status, body: (await r.json()) as any };
  };
  return { seen, ask, close: () => { server.closeAllConnections?.(); server.close(); } };
}

test("every shot in one request costs exactly what a request each costs, for every edit, quality and speed", async () => {
  const s = await serve();
  try {
    const parts = [{ from: 0, to: 0.4 }, { from: 0.4, to: 2.13 }, { from: 2.13, to: 5.13 }, { from: 5.13, to: 9.55 }, { from: 9.55, to: 19.54 }, { from: 19.54, to: 24.5 }];
    let n = 0;
    for (const op of ["swap", "restyle", "location", "brush", "remove", "relight"]) for (const res of ["720p", "1080p", undefined]) for (const speed of ["standard", "fast"]) for (const refs of [false, true]) {
      const how = { op, res, speed, refs, pad: true };
      const one = await Promise.all(parts.map((g) => s.ask({ ...how, ...g })));
      const all = await s.ask({ ...how, parts });
      const bad = one.find((r) => r.status !== 200);
      if (bad) { assert.deepEqual(all, bad, `${op}: refused with the same words`); continue; }
      n++;
      assert.equal(all.status, 200); assert.deepEqual(all.body.parts, one.map((r) => r.body), `${op} ${res} ${speed} refs ${refs}`);
      parts.forEach((g, i) => assert.equal(all.body.parts[i].credits, quoteGen(op as any, g.to - g.from, PLANS, { res: res as any, speed: speed as any, pad: true, refs }).credits));
    }
    assert.ok(n >= 12, `only ${n} kinds priced`);
  } finally { s.close(); }
});

test("a price never shows the engine or our cost", async () => {
  const s = await serve();
  try {
    const r = await s.ask({ op: "swap", pad: true, parts: [{ from: 0, to: 5 }] });
    assert.deepEqual(Object.keys(r.body), ["parts"]);
    assert.deepEqual(Object.keys(r.body.parts[0]).sort(), ["billed_note", "credits", "minutes", "res", "seconds"]);
  } finally { s.close(); }
});

test("the old request (one range) answers as before: open tabs keep working", async () => {
  const s = await serve();
  try {
    const r = await s.ask({ op: "swap", from: 1, to: 6, res: "720p", speed: "standard", refs: false });
    const q = quoteGen("swap", 5, PLANS, { res: "720p", speed: "standard" });
    assert.deepEqual(r, { status: 200, body: { credits: q.credits, seconds: 5, res: "720p", minutes: q.minutes, billed_note: q.billed_note } });
    assert.equal((await s.ask({ op: "swap", from: 1, to: 2 })).body.error, "too_short"); // no pad: the minimum holds
    assert.equal((await s.ask({ op: "swap", from: 3, to: 3 })).body.error, "bad_range");
    assert.equal((await s.ask({ op: "swap" })).body.error, "bad_range");
    assert.equal((await s.ask({ op: "extend", from: 0, to: 5 })).body.error, "op_unavailable");
  } finally { s.close(); }
});

test("a list that is not a list of ranges is refused, never priced as something else", async () => {
  const s = await serve();
  try {
    for (const parts of [[], {}, null, "x", 5, [null], [{}], [{ from: 0 }], [{ from: 5, to: 1 }], [{ from: "a", to: 4 }], [{ from: 0, to: 5 }, { from: 5, to: 5 }]]) {
      const r = await s.ask({ op: "swap", pad: true, from: 0, to: 5, parts });
      assert.equal(r.status, 400, JSON.stringify(parts)); assert.equal(r.body.error, "bad_range");
    }
    const long = await s.ask({ op: "swap", pad: true, parts: [{ from: 0, to: 5 }, { from: 5, to: 60 }] });
    assert.equal(long.body.error, "too_long");
    const many = await s.ask({ op: "swap", pad: true, parts: Array.from({ length: MAX_QUOTE_PARTS + 1 }, (_, i) => ({ from: i, to: i + 1 })) });
    assert.equal(many.status, 400); assert.equal(many.body.error, "too_many_parts");
  } finally { s.close(); }
});

test("the same people may ask: signed in, on a plan, their own project", async () => {
  const s = await serve(), none = await serve({ plan: null });
  try {
    const body = { op: "swap", pad: true, parts: [{ from: 0, to: 5 }] };
    assert.equal((await s.ask(body, null)).status, 401);
    assert.equal((await none.ask(body)).status, 402);
    assert.equal((await s.ask(body, U, "33333333-3333-4333-8333-333333333333")).status, 404);
    assert.equal((await s.ask(body, U, "not-an-id")).status, 404);
  } finally { s.close(); none.close(); }
});

test("300 shots read the database as often as one", async () => {
  const s = await serve();
  try {
    await s.ask({ op: "swap", from: 0, to: 5 }); const one = s.seen.reads;
    const parts = Array.from({ length: 300 }, (_, i) => ({ from: i * 2, to: i * 2 + 2 }));
    const r = await s.ask({ op: "swap", pad: true, parts });
    assert.equal(r.body.parts.length, 300); assert.equal(s.seen.reads - one, one);
  } finally { s.close(); }
});
