import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { apiDb, ANN, OWNER, USERS } from "./helpers/api-db.js";
import { registerApi } from "../src/api/router.js";
import { deliverDue } from "../src/api/dispatcher.js";
import { verify } from "../src/api/webhooks.js";
import { clearAdminCacheForTests } from "../src/studio-admin-auth.js";

const ON = { STUDIO_API_ENABLED: "true" }, OPEN = { ...ON, STUDIO_API_OPEN: "true" };
const safeUrl = async (url: string) => { const u = new URL(url); if (u.protocol !== "https:" || u.username || /^(localhost|10\.|127\.)/.test(u.hostname)) throw new Error("link_unsafe"); return u; };

/** The API on a real HTTP server over a real (in-memory) database. `as` signs a portal request in as that person. */
async function serve(t: any, env: Record<string, string>) {
  clearAdminCacheForTests();
  const x = await apiDb(t);
  const app = express();
  app.use(express.json());
  // what auth.ts does for /api: the signed-in person from a verified token (here: a test header)
  app.use("/api", (req: any, _res, next) => { const u = req.header("x-test-user"); req.auth = u ? { user_id: u, email: USERS[u]?.email } : null; next(); });
  const logs: string[] = [];
  registerApi(app, () => x.sb, { env, safeUrl, ownerEmail: async (_sb, id) => USERS[id]?.email ?? null, log: (l) => logs.push(l) });
  const server = createServer(app);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => server.close(() => r(null))));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async (method: string, path: string, o: { key?: string; as?: string; body?: unknown; headers?: Record<string, string> } = {}) => {
    const r = await fetch(base + path, { method, headers: { ...(o.body !== undefined ? { "content-type": "application/json" } : {}), ...(o.key ? { authorization: `Bearer ${o.key}` } : {}), ...(o.as ? { "x-test-user": o.as } : {}), ...(o.headers ?? {}) }, body: o.body !== undefined ? JSON.stringify(o.body) : undefined });
    return { status: r.status, headers: r.headers, json: (await r.json().catch(() => null)) as any };
  };
  /** A workspace for `user` with one key of each mode. */
  const account = async (user: string) => {
    assert.equal((await call("GET", "/api/studio/dev/workspace", { as: user })).status, 200);
    const mk = async (mode: string) => (await call("POST", "/api/studio/dev/keys", { as: user, body: { name: `${mode} key`, mode } })).json.secret as string;
    return { live: await mk("live"), test: await mk("test") };
  };
  return { ...x, call, account, logs };
}
const CLIPS = { endpoint: "clips", input: { source_url: "https://files.example.com/show.mp4", duration_seconds: 3600, count: 10 } };

test("with the switch off there is no API at all", async (t) => {
  const s = await serve(t, {});
  assert.equal((await s.call("GET", "/v1/me", { key: "c8_live_" + "A".repeat(40) })).status, 404);
  assert.equal((await s.call("GET", "/api/studio/dev/workspace", { as: OWNER })).status, 404);
});

test("before it opens, only the owner's account gets in", async (t) => {
  const s = await serve(t, ON);
  const denied = await s.call("GET", "/api/studio/dev/workspace", { as: ANN });
  assert.deepEqual([denied.status, denied.json.error.code], [403, "api_not_open"]);
  assert.equal((await s.call("GET", "/api/studio/dev/workspace", {})).status, 401);
  const owner = await s.account(OWNER);
  assert.equal((await s.call("GET", "/v1/me", { key: owner.test })).status, 200);
  // a key that somehow exists for someone else is still refused while the API is closed
  const ws = (await s.db.query<any>("INSERT INTO api_workspaces(owner_user_id) VALUES($1) RETURNING id", [ANN])).rows[0].id;
  const { newKey } = await import("../src/api/keys.js"); const k = newKey("test");
  await s.db.query("INSERT INTO api_keys(workspace_id,name,mode,prefix,secret_hash) VALUES($1,'x','test',$2,$3)", [ws, k.prefix, k.hash]);
  const r = await s.call("GET", "/v1/me", { key: k.key });
  assert.deepEqual([r.status, r.json.error.code], [403, "api_not_open"]);
});

test("a key is shown once, stored only as a hash, and a bad or dead key is refused", async (t) => {
  const s = await serve(t, OPEN);
  await s.call("GET", "/api/studio/dev/workspace", { as: ANN });
  const made = await s.call("POST", "/api/studio/dev/keys", { as: ANN, body: { name: "production", mode: "live", spend_cap_usd: 50 } });
  assert.equal(made.status, 201);
  assert.match(made.json.secret, /^c8_live_[A-Za-z0-9]{40}$/);
  assert.deepEqual([made.json.key.prefix, made.json.key.spend_cap_usd], [made.json.secret.slice(0, 14), "50.00"]);
  const stored = (await s.db.query<any>("SELECT * FROM api_keys")).rows[0];
  assert.ok(!JSON.stringify(stored).includes(made.json.secret), "the key itself is nowhere in the database");
  const list = await s.call("GET", "/api/studio/dev/workspace", { as: ANN });
  assert.ok(!JSON.stringify(list.json).includes(made.json.secret) && !JSON.stringify(list.json).includes("secret_hash"));

  for (const [key, code] of [[undefined, "invalid_api_key"], ["c8_live_" + "B".repeat(40), "invalid_api_key"]] as const) {
    const r = await s.call("GET", "/v1/me", { key });
    assert.deepEqual([r.status, r.json.error.code], [401, code]);
    assert.match(r.json.error.request_id, /^req_[a-f0-9]{32}$/);
  }
  const id = made.json.key.id;
  assert.equal((await s.call("PATCH", `/api/studio/dev/keys/${id}`, { as: ANN, body: { disabled: true } })).json.key.disabled, true);
  assert.equal((await s.call("GET", "/v1/me", { key: made.json.secret })).json.error.code, "key_disabled");
  await s.call("PATCH", `/api/studio/dev/keys/${id}`, { as: ANN, body: { disabled: false } });
  assert.equal((await s.call("GET", "/v1/me", { key: made.json.secret })).status, 200);
  // rotation: both keys work for a day, then only the new one
  const rot = await s.call("POST", `/api/studio/dev/keys/${id}/rotate`, { as: ANN });
  assert.equal(rot.status, 201);
  assert.equal((await s.call("GET", "/v1/me", { key: rot.json.secret })).status, 200);
  assert.equal((await s.call("GET", "/v1/me", { key: made.json.secret })).status, 200);
  await s.db.query("UPDATE api_keys SET expires_at = now() - interval '1 minute' WHERE id = $1", [id]);
  assert.equal((await s.call("GET", "/v1/me", { key: made.json.secret })).json.error.code, "key_expired");
  assert.equal((await s.call("DELETE", `/api/studio/dev/keys/${rot.json.key.id}`, { as: ANN })).status, 200);
  assert.equal((await s.call("GET", "/v1/me", { key: rot.json.secret })).json.error.code, "key_revoked");
  // one person cannot touch another's key
  await s.account(OWNER);
  assert.equal((await s.call("PATCH", `/api/studio/dev/keys/${id}`, { as: OWNER, body: { name: "mine now" } })).status, 404);
});

test("the catalogue shows prices and nothing about our costs; the generation catalogue stays hidden until switched on", async (t) => {
  const s = await serve(t, OPEN);
  const { test: key } = await s.account(ANN);
  const c = await s.call("GET", "/v1/catalog", { key });
  assert.deepEqual(c.json.endpoints.map((e: any) => e.id), ["product_video", "captions", "clips"]);
  assert.ok(!/cost|margin|basis|higgsfield|seedance|genjutsu/i.test(JSON.stringify(c.json)));
  const hidden = await s.call("POST", "/v1/quote", { key, body: { endpoint: "swap", input: {} } });
  assert.deepEqual([hidden.status, hidden.json.error.code], [404, "unknown_endpoint"]);

  // switched on for the owner's account only: a customer still cannot see it, even though the API itself is open
  const g = await serve(t, { ...OPEN, STUDIO_API_GENERATE_ENABLED: "true" });
  const ann = await g.account(ANN), owner = await g.account(OWNER);
  assert.deepEqual((await g.call("GET", "/v1/catalog", { key: ann.test })).json.endpoints.map((e: any) => e.id), ["product_video", "captions", "clips"]);
  assert.deepEqual((await g.call("GET", "/v1/catalog", { key: owner.test })).json.endpoints.map((e: any) => e.id), ["product_video", "captions", "clips", "swap", "restyle", "character"]);
  assert.equal((await g.call("POST", "/v1/jobs", { key: ann.test, body: { endpoint: "character", input: { prompt: "a friendly robot chef" } } })).status, 404);
  assert.equal((await g.call("POST", "/v1/jobs", { key: owner.test, body: { endpoint: "character", input: { prompt: "a friendly robot chef" } } })).status, 201);
});

test("a quote is free and exact; a test key's job finishes at once with a sample and bills nothing", async (t) => {
  const s = await serve(t, OPEN);
  const { test: key } = await s.account(ANN);
  const q = await s.call("POST", "/v1/quote", { key, body: CLIPS });
  assert.equal(q.status, 200);
  assert.equal(q.json.lines.length, 2);
  assert.ok(Number(q.json.quote_usd) > 1.5 && Number(q.json.quote_usd) < 2.5, `an hour with ten clips is about $1.70 to $2 (${q.json.quote_usd})`);
  const j = await s.call("POST", "/v1/jobs", { key, body: CLIPS });
  assert.equal(j.status, 201);
  assert.deepEqual([j.json.job.status, j.json.job.mode, j.json.job.charged_usd, j.json.job.held_usd, j.json.job.quote_usd], ["done", "test", "0.00", "0.00", q.json.quote_usd]);
  assert.equal(j.json.job.output.sample, true);
  assert.equal((await s.call("GET", `/v1/jobs/${j.json.job.id}`, { key })).json.job.status, "done");
  assert.equal((await s.call("GET", "/v1/jobs?limit=5", { key })).json.jobs.length, 1);
  assert.equal((await s.call("GET", "/v1/me", { key })).json.balance_usd, "0.00");
  const bad = await s.call("POST", "/v1/jobs", { key, body: { endpoint: "clips", input: { source_url: "http://x.example/a.mp4", duration_seconds: 3600 } } });
  assert.deepEqual([bad.status, bad.json.error.code], [422, "invalid_input"]);
  assert.equal((await s.call("GET", "/v1/nope", { key })).json.error.code, "not_found");
});

test("live jobs: closed until an endpoint is wired; then held, queued, replayed by key, and refused without funds", async (t) => {
  const closed = await serve(t, OPEN);
  const c = await closed.account(ANN);
  const r = await closed.call("POST", "/v1/jobs", { key: c.live, body: CLIPS });
  assert.deepEqual([r.status, r.json.error.code], [503, "endpoint_not_open"]);
  assert.equal((await closed.db.query<any>("SELECT count(*)::int n FROM api_jobs")).rows[0].n, 0, "nothing was written or held");

  const s = await serve(t, { ...OPEN, STUDIO_API_LIVE_ENDPOINTS: "clips" });
  const { live } = await s.account(ANN);
  const broke = await s.call("POST", "/v1/jobs", { key: live, body: CLIPS });
  assert.deepEqual([broke.status, broke.json.error.code], [402, "insufficient_funds"]);
  // the owner adds funds by hand; a customer cannot do that for themselves
  assert.equal((await s.call("POST", "/api/studio/dev/grant", { as: ANN, body: { usd: 100 } })).status, 403);
  const ws = (await s.db.query<any>("SELECT id FROM api_workspaces")).rows[0].id;
  await s.rpc("api_grant", { p_workspace: ws, p_micros: 10_000_000, p_reason: "grant", p_ref: "test", p_note: null });
  const first = await s.call("POST", "/v1/jobs", { key: live, body: CLIPS, headers: { "idempotency-key": "ep-441" } });
  assert.deepEqual([first.status, first.json.job.status, first.json.job.held_usd], [201, "queued", first.json.job.quote_usd]);
  const again = await s.call("POST", "/v1/jobs", { key: live, body: CLIPS, headers: { "idempotency-key": "ep-441" } });
  assert.deepEqual([again.status, again.headers.get("idempotent-replayed"), again.json.job.id], [200, "true", first.json.job.id]);
  const other = await s.call("POST", "/v1/jobs", { key: live, body: { ...CLIPS, input: { ...CLIPS.input, count: 3 } }, headers: { "idempotency-key": "ep-441" } });
  assert.deepEqual([other.status, other.json.error.code], [422, "idempotency_mismatch"]);
  const me = await s.call("GET", "/v1/me", { key: live });
  assert.equal(Number(me.json.balance_usd), 10 - Number(first.json.job.quote_usd), "held once");
  assert.deepEqual(me.json.jobs_at_once, { limit: 2, running: 0, waiting: 1 });
  const canceled = await s.call("POST", `/v1/jobs/${first.json.job.id}/cancel`, { key: live });
  assert.deepEqual([canceled.json.job.status, canceled.json.job.charged_usd], ["canceled", "0.00"]);
  assert.equal((await s.call("GET", "/v1/me", { key: live })).json.balance_usd, "10.00");
  assert.equal((await s.call("POST", `/v1/jobs/${first.json.job.id}/cancel`, { key: live })).status, 409);
  // a key without the scope cannot start that kind of work
  const narrow = await s.call("POST", "/api/studio/dev/keys", { as: ANN, body: { name: "read only", mode: "live", scopes: ["usage:read"] } });
  assert.equal((await s.call("POST", "/v1/jobs", { key: narrow.json.secret, body: CLIPS })).json.error.code, "missing_scope");
});

test("one workspace never sees another's jobs", async (t) => {
  const s = await serve(t, OPEN);
  const ann = await s.account(ANN), owner = await s.account(OWNER);
  const j = await s.call("POST", "/v1/jobs", { key: ann.test, body: CLIPS });
  assert.equal((await s.call("GET", `/v1/jobs/${j.json.job.id}`, { key: owner.test })).status, 404);
  assert.equal((await s.call("GET", "/v1/jobs", { key: owner.test })).json.jobs.length, 0);
  assert.equal((await s.call("GET", "/api/studio/dev/jobs", { as: OWNER })).json.jobs.length, 0);
  assert.equal((await s.call("GET", "/api/studio/dev/jobs", { as: ANN })).json.jobs.length, 1);
});

test("requests are limited per key, logged, and counted in usage", async (t) => {
  const s = await serve(t, { ...OPEN, STUDIO_API_RPM: "3" });
  const { test: key } = await s.account(ANN);
  const a = await s.call("GET", "/v1/me", { key });
  assert.deepEqual([a.headers.get("ratelimit-limit"), a.headers.get("ratelimit-remaining")], ["3", "2"]);
  await s.call("GET", "/v1/me", { key }); await s.call("GET", "/v1/jobs/not-a-job", { key });
  const over = await s.call("GET", "/v1/me", { key });
  assert.deepEqual([over.status, over.json.error.code], [429, "rate_limited"]);
  assert.ok(Number(over.headers.get("retry-after")) >= 1);
  await new Promise((r) => setTimeout(r, 50)); // the log line is written after the answer leaves
  const log = (await s.call("GET", "/api/studio/dev/requests", { as: ANN })).json.requests;
  assert.deepEqual(log.map((r: any) => [r.route, r.status, r.error_code]).reverse(), [["/v1/me", 200, null], ["/v1/me", 200, null], ["/v1/jobs/:id", 404, "job_not_found"], ["/v1/me", 429, "rate_limited"]]);
  assert.ok(!JSON.stringify(log).includes(key), "no key in the log");
  assert.deepEqual((await s.call("GET", "/api/studio/dev/usage", { as: ANN })).json.total, { jobs: 0, done: 0, failed: 0, spend_usd: "0.00" });
});

test("a finished job is announced with a signature the receiver can check; trouble is retried, a refusal is final", async (t) => {
  const s = await serve(t, OPEN);
  const { test: key } = await s.account(ANN);
  const badHook = await s.call("POST", "/v1/jobs", { key, body: { ...CLIPS, webhook_url: "https://localhost/hook" } });
  assert.deepEqual([badHook.status, badHook.json.error.code], [422, "invalid_webhook_url"]);
  assert.equal((await s.call("POST", "/api/studio/dev/webhooks/endpoints", { as: ANN, body: { url: "https://hooks.example.com/all" } })).status, 201);
  const secret = (await s.call("POST", "/api/studio/dev/webhooks/secret", { as: ANN, body: {} })).json.secret;
  assert.match(secret, /^whsec_/);
  const job = (await s.call("POST", "/v1/jobs", { key, body: { ...CLIPS, webhook_url: "https://hooks.example.com/job" } })).json.job;

  const sent: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
  let answer = (url: string) => (url.endsWith("/job") ? 500 : 200);
  const fakeFetch: any = async (url: string, init: any) => { sent.push({ url, headers: init.headers, body: init.body }); return { status: answer(url) }; };
  let now = Date.now() + 1000;
  const pass = () => deliverDue(s.sb, { fetch: fakeFetch, safeUrl, now: () => now, log: () => undefined });
  assert.deepEqual(await pass(), { delivered: 1, retried: 1, failed: 0 });
  assert.equal(sent.length, 2);
  for (const d of sent) {
    assert.ok(verify(secret, d.headers, d.body, now), "signed with the workspace's secret");
    const body = JSON.parse(d.body);
    assert.deepEqual([body.type, body.data.job.id, body.data.job.status], ["job.done", job.id, "done"]);
    assert.equal(body.id, d.headers["webhook-id"]);
  }
  assert.deepEqual(await pass(), { delivered: 0, retried: 0, failed: 0 }, "nothing is due yet");
  now += 11_000; answer = () => 410;
  assert.deepEqual(await pass(), { delivered: 0, retried: 0, failed: 1 }, "a refusal stops the retries");
  assert.equal(sent[2].headers["webhook-id"], sent.find((d) => d.url.endsWith("/job"))!.headers["webhook-id"], "the same id on every try");
  const view = (await s.call("GET", "/api/studio/dev/webhooks", { as: ANN })).json;
  assert.deepEqual(view.deliveries.map((d: any) => d.status).sort(), ["delivered", "failed"]);
  // a rotation keeps the old secret signing for a day
  const rotated = (await s.call("POST", "/api/studio/dev/webhooks/secret", { as: ANN, body: { rotate: true } })).json;
  assert.notEqual(rotated.secret, secret);
  await s.call("POST", "/v1/jobs", { key, body: CLIPS });
  sent.length = 0; answer = () => 200; now += 1000;
  await pass();
  assert.ok(verify(secret, sent[0].headers, sent[0].body, now) && verify(rotated.secret, sent[0].headers, sent[0].body, now));
});
