import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import express from "express";
import { createClient } from "@supabase/supabase-js";
import { dbBody, dbFetch } from "../src/db-body.js";
import { registerStudio } from "../src/studio.js";

const ANN = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const JOB = "11111111-1111-4111-8111-111111111111", COL = "22222222-2222-4222-8222-222222222222";
// the title a customer could not clip on Dec 27 2026: the 100th character is the first half of 🎄
const TITLE = "🎄 STREAM FROM HOME 🎄 FIRST EVER OG SETUP 🎄 HANGING WITH MY BROTHER 🎄 SHORT STREAM 🎄 2027 SOON 🎄 !CLIPPING";
const HALF = "🎄".slice(0, 1), END = "🎄".slice(1);
const clean = (x: any) => JSON.parse(JSON.stringify(x));

test("only a lone half of an emoji is dropped; every other body is the very same string", () => {
  for (const x of [{ t: "plain" }, { t: "🎄 whole 👨‍👩‍👧 🇫🇷 é 漢字" }, { t: 'quotes " and \\ and \n \t \u0001 \u2028' }, { t: "someone typed \\ud83c on purpose" }, { t: "\\\\ud83c" }, { n: 1.5, b: null, a: [1, "x"] }, "x", []]) {
    const j = JSON.stringify(x); assert.equal(dbBody(j), j); assert.deepEqual(JSON.parse(dbBody(j)), clean(x));
  }
  assert.deepEqual(JSON.parse(dbBody(JSON.stringify({ t: "SOON " + HALF }))), { t: "SOON " });
  assert.deepEqual(JSON.parse(dbBody(JSON.stringify({ t: END + " tail" }))), { t: " tail" });
  assert.deepEqual(JSON.parse(dbBody(JSON.stringify({ ["k" + HALF]: ["🎄", HALF, { d: "a" + HALF + "b🎄" }] }))), { k: ["🎄", "", { d: "ab🎄" }] });
  assert.deepEqual(JSON.parse(dbBody(JSON.stringify({ t: "\\" + HALF + "\\ud83c" }))), { t: "\\\\ud83c" }); // a real half beside a typed one
});

test("a title cut at any length is saved as readable text", () => {
  for (let n = 0; n <= TITLE.length; n++) {
    const got = JSON.parse(dbBody(JSON.stringify({ name: TITLE.slice(0, n) }))).name;
    assert.equal((got as any).isWellFormed(), true); assert.ok(TITLE.startsWith(got)); assert.ok(n - got.length <= 1);
  }
});

/** A database as strict as the real API: a body with a lone half is refused with PGRST102, whatever the table. */
async function strictDb() {
  const got: { method: string; path: string; body: any }[] = [];
  const s = createServer((req, res) => {
    let b = ""; req.setEncoding("utf8"); req.on("data", (c) => (b += c)); req.on("end", () => {
      const path = String(req.url).split("?")[0]!.replace("/rest/v1/", ""), one = String(req.headers.accept).includes("pgrst.object");
      const send = (code: number, x: any) => { res.writeHead(code, { "content-type": "application/json", "content-range": "*/0" }); res.end(req.method === "HEAD" ? undefined : JSON.stringify(x)); };
      let body: any = null;
      if (b) {
        let bad = false;
        try { body = JSON.parse(b, (k, v) => { if (!(k as any).isWellFormed() || (typeof v === "string" && !(v as any).isWellFormed())) bad = true; return v; }); } catch { bad = true; }
        if (bad) return send(400, { code: "PGRST102", message: "Empty or invalid json", details: null, hint: null });
      }
      got.push({ method: req.method!, path, body });
      if (path === "rpc/studio_create_job") return send(200, { id: JOB, status: "queued", tool: body.p_tool });
      if (path === "studio_customers" && req.method === "GET") return send(200, one ? { plan_id: "starter", status: "active" } : [{ plan_id: "starter", status: "active" }]);
      if (path === "studio_collections" && req.method === "POST") return send(201, one ? { id: COL } : [{ id: COL }]);
      return send(200, path.startsWith("rpc/") ? null : []);
    });
  });
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  return { got, url: `http://127.0.0.1:${(s.address() as any).port}`, close: () => { s.closeAllConnections(); s.close(); } };
}

/** The real start of a run (POST /api/studio/jobs) on the customer's stream, through the real database client. */
async function start(title: string, fix: boolean) {
  const db = await strictDb();
  const opts = { auth: { persistSession: false, autoRefreshToken: false }, ...(fix ? { global: { fetch: dbFetch } } : {}) };
  const sb = createClient(db.url, "test", opts as any), real = globalThis.fetch;
  globalThis.fetch = (async (input: any, init?: any) => {
    const u = String(input?.url ?? input); if (u.startsWith("http://127.0.0.1")) return real(input, init);
    const j = (x: any) => new Response(JSON.stringify(x), { status: 200, headers: { "content-type": "application/json" } });
    if (u.includes("id.twitch.tv")) return j({ access_token: "t", expires_in: 3600 });
    if (u.includes("helix/videos")) return j({ data: [{ id: "2969699999", type: "archive", user_id: "1", user_login: "ann", user_name: "Ann", title, created_at: "2026-12-26T10:00:00Z", duration: "9h7m24s", url: "https://www.twitch.tv/videos/2969699999", thumbnail_url: "" }] });
    return j({ data: [] });
  }) as any;
  const app = express(); app.use(express.json());
  app.use((req: any, _r, next) => { req.auth = { user_id: ANN, email: "ann@synthetic.invalid" }; req.profile = { role: "user", user_id: ANN }; next(); });
  registerStudio(app, () => sb as any, { stripe: null, log: () => {}, env: { STUDIO_LIVE_CLIPS_ENABLED: "true", STUDIO_LIVE_CLIPS_OPEN: "true", ANTHROPIC_API_KEY: "a", ELEVENLABS_API_KEY: "e", TWITCH_CLIENT_ID: "c", TWITCH_CLIENT_SECRET: "s" } });
  const srv = app.listen(0, "127.0.0.1"); await new Promise((r) => srv.once("listening", r));
  try {
    // each call its own link: a broadcast looked up is remembered for 45 s
    const r = await real(`http://127.0.0.1:${(srv.address() as any).port}/api/studio/jobs`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ tool: "clips", options: { url: `https://www.twitch.tv/videos/29696${String(++nth).padStart(5, "0")}`, count: 10 } }) });
    return { status: r.status, body: await r.json() as any, got: db.got };
  } finally { globalThis.fetch = real; srv.closeAllConnections(); srv.close(); db.close(); }
}
let nth = 0;

test("the customer's stream: refused before, started now, and its title is kept", async () => {
  const before = await start(TITLE, false);
  assert.equal(before.status, 500, JSON.stringify(before.body)); assert.match(before.body.detail, /Empty or invalid json/);
  const after = await start(TITLE, true);
  assert.equal(after.status, 201, JSON.stringify(after.body)); assert.equal(after.body.job.id, JOB);
  const col = after.got.find((x) => x.path === "studio_collections" && x.method === "POST")!.body;
  assert.equal(col.name, "🎄 STREAM FROM HOME 🎄 FIRST EVER OG SETUP 🎄 HANGING WITH MY BROTHER 🎄 SHORT STREAM 🎄 2027 SOON ");
  assert.equal(after.got.find((x) => x.path === "rpc/studio_create_job")!.body.p_options.source.title, TITLE);
});

test("an ordinary title sends exactly the same requests with and without the fix", async () => {
  for (const t of ["A plain stream title", "🎄 Christmas 🎄 é 漢字 \\ud83c \"quoted\""]) {
    const [a, b] = [await start(t, false), await start(t, true)];
    assert.equal(a.status, 201); assert.equal(b.status, 201);
    const norm = (x: any) => JSON.stringify(x).replace(/29696\d{5}/g, "ID").replace(/20\d\d-\d\d-\d\dT[\d:.]+Z/g, "T");
    assert.equal(norm(a.got), norm(b.got));
  }
});

test("only saves to the tables are looked at: files, sign-in and other hosts go through as they are", async () => {
  const real = globalThis.fetch, seen: any[] = [], bad = JSON.stringify({ t: HALF });
  globalThis.fetch = (async (i: any, init: any) => { seen.push([String(i), init]); return new Response("{}"); }) as any;
  try {
    const file = new Uint8Array([1, 2]), a = { method: "POST", body: file }, b = { method: "POST", body: bad }, c = { method: "GET" };
    await dbFetch("https://x/storage/v1/object/a", a as any); await dbFetch("https://x/storage/v1/object/b", b); await dbFetch("https://x/rest/v1/t", c);
    assert.equal(seen[0][1], a); assert.equal(seen[1][1], b); assert.equal(seen[2][1], c);
    const sig = new AbortController().signal, h = { "x-a": "1" };
    await dbFetch("https://x/rest/v1/t", { method: "PATCH", headers: h, signal: sig, body: bad });
    assert.deepEqual(seen[3][1], { method: "PATCH", headers: h, signal: sig, body: '{"t":""}' });
  } finally { globalThis.fetch = real; }
});
