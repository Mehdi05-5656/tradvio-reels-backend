// The hourly upkeep with more people than fit in one address (Dec 28 2026: every run failed from 393 profiles on).
// A real HTTP server and the real database client: the database repeats the whole address back in a reply header
// (content-location), and Node throws away a reply whose headers pass 16 KB. A stand-in object cannot show that.
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { createClient } from "@supabase/supabase-js";
import WebSocket from "ws";
import { errorWithCause, socialUpkeep, upkeepFacts } from "../src/studio-social-upkeep.js";

const DAY = 86400_000, NOW = Date.parse("2026-12-28T05:36:00Z");
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const uid = (n: number) => `${String(n).padStart(8, "0")}-1111-4111-8111-111111111111`;

/** The database's REST door: filters by `user_id=in.(…)` and `status=in.(…)`, and answers with the headers live sends. */
async function database(tables: Record<string, any[]>, broken?: string) {
  const seen: Array<{ method: string; table: string; length: number }> = [];
  // live takes the long address and answers it; Node's own server would refuse it (431), which is another fault
  const server = createServer({ maxHeaderSize: 65_536 }, (req, res) => {
    const url = new URL(req.url!, "http://x"), table = url.pathname.split("/").pop()!;
    seen.push({ method: req.method!, table, length: req.url!.length });
    if (table === broken) { res.writeHead(400, { "content-type": "application/json" }); res.end(JSON.stringify({ message: "no answer", code: "XX000" })); return; }
    const list = (k: string) => { const v = url.searchParams.get(k); return v?.startsWith("in.(") ? new Set(v.slice(4, -1).split(",").map((x) => x.replace(/"/g, ""))) : null; };
    const users = list("user_id"), statuses = list("status");
    const all = req.method === "GET" ? (tables[table] ?? []).filter((r) => (!users || users.has(r.user_id)) && (!statuses || statuses.has(r.status))) : [];
    // never more than 1,000 rows in one answer, as live
    const from = Number(url.searchParams.get("offset") ?? 0), sorted = url.searchParams.get("order")?.startsWith("user_id") ? [...all].sort((a, b) => (a.user_id < b.user_id ? -1 : 1)) : all;
    const rows = sorted.slice(from, from + Math.min(1000, Number(url.searchParams.get("limit") ?? 1000)));
    res.writeHead(200, { "content-type": "application/json", "content-location": req.url!.replace("/rest/v1", ""), "x-other-headers": "x".repeat(850) });
    res.end(JSON.stringify(rows));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const sb = createClient(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, "test", { auth: { persistSession: false, autoRefreshToken: false }, realtime: { transport: WebSocket as any } });
  return { sb: sb as any, seen, close: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); }) };
}

test("upkeep: 509 people are all checked, and only the idle one is disconnected", async () => {
  const people = Array.from({ length: 509 }, (_, i) => uid(i));
  const idle = uid(450), scheduled = uid(500), creator = uid(501), noPlan = uid(120);
  const quiet = new Set([idle, scheduled, creator]);
  const db = await database({
    studio_social_profiles: people.map((u) => ({ user_id: u, provider: "zernio", profile_key: `k-${u}`, created_at: ago(60 * DAY), accounts: [{ platform: "tiktok", id: `a-${u}` }] })),
    studio_customers: people.map((u) => ({ user_id: u, status: u === noPlan ? "canceled" : "active" })),
    studio_social_posts: [...people.filter((u) => !quiet.has(u)).map((u) => ({ user_id: u, status: "posted", created_at: ago(DAY) })), { user_id: scheduled, status: "scheduled", created_at: ago(40 * DAY) }],
    studio_creator_accounts: [{ user_id: creator, status: "active" }],
  });
  const deleted: string[] = [];
  const provider: any = { name: "zernio", offered: () => ["tiktok"], accounts: async (k: string) => [{ platform: "tiktok", id: k.replace("k-", "a-") }], deleteProfile: async (k: string) => { deleted.push(k); } };
  try {
    // the fault itself, as on live: everybody in one address, answered 200, and the reply thrown away
    const all = await db.sb.from("studio_customers").select("user_id").in("user_id", people).retry(false);
    assert.match(String(all.error?.details), /UND_ERR_HEADERS_OVERFLOW/);
    db.seen.length = 0;
    const out = await socialUpkeep(db.sb, { env: {}, provider, now: NOW, log: () => {} } as any);
    assert.equal(out.profiles, 509);
    assert.deepEqual(out.cleared, [{ user_id: noPlan, reason: "no_plan" }, { user_id: idle, reason: "idle" }]);
    assert.deepEqual(deleted, [`k-${noPlan}`, `k-${idle}`]);
    assert.equal(out.kept, 507);
    const longest = Math.max(...db.seen.map((x) => x.length));
    assert.ok(longest < 8000, `the longest address was ${longest} characters`);
  } finally { await db.close(); }
});

test("upkeep: a read that fails says which one and why", async () => {
  const cause = "HeadersOverflowError: Headers Overflow Error (UND_ERR_HEADERS_OVERFLOW)";
  const failing = { message: "TypeError: fetch failed", details: `TypeError: fetch failed\n\nCaused by: ${cause}\nHeadersOverflowError: at x.js:1`, hint: "", code: "" };
  const q: any = new Proxy({}, { get: (_t, k) => (k === "then" ? (ok: any) => ok({ data: null, error: failing }) : () => q) });
  await assert.rejects(upkeepFacts({ from: () => q } as any, [uid(1)], 30, NOW), (e: any) => e.message === `studio_customers: TypeError: fetch failed (cause: ${cause})`);
  assert.equal(errorWithCause(new TypeError("fetch failed", { cause: Object.assign(new Error("read ECONNRESET"), { code: "ECONNRESET" }) })), "fetch failed (cause: Error: read ECONNRESET (ECONNRESET))");
  assert.equal(errorWithCause(new Error("plain")), "plain");
  assert.equal(errorWithCause({ message: "permission denied", code: "42501" }), "permission denied (cause: 42501)");
});

const linked = (u: string, days: number) => ({ user_id: u, provider: "zernio", profile_key: `k-${u}`, created_at: ago(days * DAY), accounts: [{ platform: "tiktok", id: `a-${u}` }] });
const service = (deleted: string[]): any => ({ name: "zernio", offered: () => ["tiktok"], accounts: async (k: string) => [{ platform: "tiktok", id: k.replace("k-", "a-") }], deleteProfile: async (k: string) => { deleted.push(k); } });

test("upkeep: past 1,000 people everybody is still seen", async () => {
  const people = Array.from({ length: 2130 }, (_, i) => uid(i)), idle = uid(2100), deleted: string[] = [];
  const db = await database({ studio_social_profiles: people.map((u) => linked(u, u === idle ? 60 : 1)), studio_customers: people.map((u) => ({ user_id: u, status: "active" })), studio_social_posts: [], studio_creator_accounts: [] });
  try {
    const out = await socialUpkeep(db.sb, { env: {}, provider: service(deleted), now: NOW, log: () => {} } as any);
    assert.equal(out.profiles, 2130); assert.equal(out.kept, 2129);
    assert.deepEqual(deleted, [`k-${idle}`]);
  } finally { await db.close(); }
});

test("upkeep: when the creator program cannot be read, nobody is disconnected", async () => {
  const creator = uid(1), deleted: string[] = [];
  const tables = { studio_social_profiles: [linked(creator, 60)], studio_customers: [{ user_id: creator, status: "active" }], studio_social_posts: [], studio_creator_accounts: [{ user_id: creator, status: "active" }] };
  const db = await database(tables, "studio_creator_accounts");
  try {
    await assert.rejects(socialUpkeep(db.sb, { env: {}, provider: service(deleted), now: NOW, log: () => {} } as any), /studio_creator_accounts: no answer/);
    assert.deepEqual(deleted, []);
  } finally { await db.close(); }
});
