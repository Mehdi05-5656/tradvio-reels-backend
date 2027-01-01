// What the API Terms promise that the system must do (docs/api/API_TERMS_DRAFT.md; the owner decided the rules on
// Dec 27 2026): funds last 12 months and the ones that end soonest are spent first (3.6); a refunded or disputed
// payment leaves the balance (3.9, 4); an account can be paused at once and its waiting jobs stop at no charge (13);
// and a workspace agrees to the terms once before it makes a key or adds funds.
import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { apiDb, ANN, OWNER, USERS } from "./helpers/api-db.js";
import { hashKey, newKey } from "../src/api/keys.js";
import { applyApiMoneyBack, applyApiTopUp, expireFunds } from "../src/api/billing.js";
import { registerApi } from "../src/api/router.js";
import { clearAdminCacheForTests } from "../src/studio-admin-auth.js";

const USD = 1_000_000;
async function world(t: any, user = ANN) {
  const x = await apiDb(t);
  const ws = (await x.db.query<any>("INSERT INTO api_workspaces(owner_user_id) VALUES($1) RETURNING id", [user])).rows[0].id as string;
  const k = newKey("live");
  const key = (await x.db.query<any>("INSERT INTO api_keys(workspace_id,name,mode,prefix,secret_hash) VALUES($1,'k','live',$2,$3) RETURNING id", [ws, k.prefix, hashKey(k.key)])).rows[0].id as string;
  const balance = async () => Number(await x.rpc("api_balance", { p_workspace: ws }));
  const funds = () => x.rpc("api_funds", { p_workspace: ws });
  const fund = (usd: number, ref: string, o: { reason?: string; expires?: string | null; payment?: string | null } = {}) =>
    x.rpc("api_grant", { p_workspace: ws, p_micros: usd * USD, p_reason: o.reason ?? "topup", p_ref: ref, p_note: null, p_payment: o.payment ?? null, p_expires: o.expires ?? null });
  /** Move a payment back in time: made `months` ago, so it ends 12 months after that. */
  const age = (ref: string, months: number) => x.db.query(`UPDATE api_ledger SET created_at = now() - interval '${months} months', expires_at = now() - interval '${months} months' + interval '12 months' WHERE workspace_id = $1 AND ref = $2`, [ws, ref]);
  const job = async (usd: number) => (await x.rpc("api_create_job", { p_workspace: ws, p_key: key, p_mode: "live", p_endpoint: "product_video", p_request: {}, p_quote_micros: usd * USD, p_idempotency_key: null, p_request_hash: null, p_webhook_url: null })).job.id as string;
  const settle = (id: string, status: string, usd = 0) => x.rpc("api_settle_job", { p_job: id, p_status: status, p_charged_micros: usd * USD, p_result: null, p_units: null, p_error_code: null, p_error_message: null });
  const ledger = async (reason: string) => (await x.db.query<any>("SELECT delta_micros::float8 d, ref, note FROM api_ledger WHERE workspace_id=$1 AND reason=$2 ORDER BY id", [ws, reason])).rows;
  const session = (o: Record<string, any> = {}) => ({ id: "cs_1", mode: "payment", payment_status: "paid", amount_total: 2500, payment_intent: "pi_1", metadata: { user_id: user, api_topup: "1", api_workspace: ws, usd: "25" }, ...o });
  return { ...x, ws, key, balance, funds, fund, age, job, settle, ledger, session };
}

test("money in lasts 12 months, and a gift can carry its own end date", async (t) => {
  const w = await world(t);
  await w.fund(25, "a");
  const row = (await w.db.query<any>("SELECT (expires_at = created_at + interval '12 months') same FROM api_ledger WHERE ref='a'")).rows[0];
  assert.equal(row.same, true);
  const soon = new Date(Date.now() + 10 * 86400_000).toISOString();
  await w.fund(10, "gift", { reason: "grant", expires: soon });
  const f = await w.funds();
  assert.deepEqual([f.balance_micros, f.due_micros, f.next_expiry_micros], [35 * USD, 0, 10 * USD], "the gift ends first, so it is the next to end");
  assert.equal(new Date(f.next_expiry_at).toISOString(), soon);
  await assert.rejects(w.fund(5, "late", { reason: "grant", expires: new Date(Date.now() - 1000).toISOString() }), /invalid_expiry/);
  // spending takes the money that ends soonest first: $4 comes out of the gift, not out of the top-up
  await w.job(4);
  assert.deepEqual([(await w.funds()).next_expiry_micros, await w.balance()], [6 * USD, 31 * USD]);
});

test("what is left 12 months after it was added is written off, once; newer money and held money are not touched", async (t) => {
  const w = await world(t);
  await w.fund(20, "old"); await w.fund(30, "new");
  await w.age("old", 11);                                   // still a month to go
  const done = await w.job(5), failed = await w.job(3);     // $8 held, taken from the older payment
  assert.deepEqual(await expireFunds(w.sb), { workspaces: 0, usd: "0.00" }, "nothing has reached its date");
  await w.age("old", 13);                                   // a month past its date now
  const f = await w.funds();
  assert.deepEqual([f.balance_micros, f.due_micros, f.next_expiry_micros], [42 * USD, 12 * USD, 30 * USD], "$20 less the $8 held is past its date; the $30 is next");
  assert.deepEqual(await expireFunds(w.sb), { workspaces: 1, usd: "12.00" });
  assert.equal(await w.balance(), 30 * USD);
  assert.deepEqual(await expireFunds(w.sb), { workspaces: 0, usd: "0.00" }, "running it again writes off nothing");
  assert.deepEqual((await w.ledger("expire")).map((r: any) => r.d), [-12 * USD]);
  // the job that is made is charged from the held money: nothing more leaves
  await w.settle(done, "done", 5);
  assert.deepEqual([await w.balance(), (await w.funds()).due_micros], [30 * USD, 0]);
  // the job that fails gives its $3 back with the date that money had, which has passed: the next run writes it off
  await w.settle(failed, "failed");
  assert.deepEqual([await w.balance(), (await w.funds()).due_micros], [33 * USD, 3 * USD]);
  assert.deepEqual(await expireFunds(w.sb), { workspaces: 1, usd: "3.00" });
  assert.deepEqual([await w.balance(), (await w.funds()).next_expiry_micros], [30 * USD, 30 * USD], "the newer $30 is whole");
});

test("money that was all spent before its date leaves nothing to write off", async (t) => {
  const w = await world(t);
  await w.fund(10, "old"); await w.fund(10, "new");
  await w.settle(await w.job(10), "done", 10);              // the older $10 is spent in full
  await w.age("old", 14);
  assert.deepEqual(await expireFunds(w.sb), { workspaces: 0, usd: "0.00" });
  assert.equal(await w.balance(), 10 * USD);
});

test("a top-up refunded to its card leaves the balance: once, part by part, and never below zero", async (t) => {
  const w = await world(t);
  await applyApiTopUp(w.sb, w.session());
  assert.equal((await w.db.query<any>("SELECT payment_ref FROM api_ledger WHERE reason='topup'")).rows[0].payment_ref, "pi_1", "the payment is kept beside the money");
  const refunded = (cents: number, o: Record<string, any> = {}) => ({ type: "charge.refunded", data: { object: { id: "ch_1", payment_intent: "pi_1", amount_refunded: cents, ...o } } });
  assert.equal(await applyApiMoneyBack(w.sb, refunded(1000, { payment_intent: "pi_other" })), null, "a refund of some other payment is not ours");
  assert.equal(await applyApiMoneyBack(w.sb, { type: "invoice.paid", data: { object: { payment_intent: "pi_1" } } }), null);
  assert.match(String(await applyApiMoneyBack(w.sb, refunded(1000))), /took \$10\.00 from the balance \(balance \$15\.00\)/);
  assert.match(String(await applyApiMoneyBack(w.sb, refunded(1000))), /took \$0\.00/, "Stripe sending the event again takes nothing");
  assert.equal(await w.balance(), 15 * USD);
  await w.job(12);                                           // $12 of what is left is held for a job
  // the rest of the payment is refunded: $15 more should leave, but only $3 is there
  assert.match(String(await applyApiMoneyBack(w.sb, refunded(2500))), /took \$3\.00 from the balance, \$12\.00 was already spent \(balance \$0\.00\)/);
  assert.equal(await w.balance(), 0);
  assert.deepEqual((await w.ledger("adjust")).map((r: any) => [r.d, r.ref, r.note]), [[-10 * USD, "refund:pi_1", "Refunded to the card"], [-3 * USD, "refund:pi_1", "Refunded to the card"]]);
  assert.equal((await w.db.query<any>("SELECT status FROM api_workspaces WHERE id=$1", [w.ws])).rows[0].status, "active", "a refund does not pause anything");
});

test("a refund can never take more than its own top-up added", async (t) => {
  const w = await world(t);
  await applyApiTopUp(w.sb, w.session());
  await w.fund(40, "other");
  await applyApiMoneyBack(w.sb, { type: "charge.refunded", data: { object: { payment_intent: "pi_1", amount_refunded: 999_900 } } });
  assert.equal(await w.balance(), 40 * USD);
});

test("a disputed top-up pauses the account, stops its waiting jobs and takes the disputed money", async (t) => {
  const w = await world(t);
  await applyApiTopUp(w.sb, w.session());
  const waiting = await w.job(6);
  const said = String(await applyApiMoneyBack(w.sb, { type: "charge.dispute.created", data: { object: { id: "dp_1", charge: "ch_1", payment_intent: "pi_1", amount: 2500 } } }));
  assert.match(said, /took \$25\.00 from the balance \(balance \$0\.00\), account paused \(1 waiting jobs stopped\)/);
  const ws = (await w.db.query<any>("SELECT status, suspended_note, suspended_at FROM api_workspaces WHERE id=$1", [w.ws])).rows[0];
  assert.equal(ws.status, "suspended"); assert.match(ws.suspended_note, /disputed/); assert.ok(ws.suspended_at);
  const j = (await w.db.query<any>("SELECT status, error_code FROM api_jobs WHERE id=$1", [waiting])).rows[0];
  assert.deepEqual([j.status, j.error_code], ["canceled", "workspace_suspended"]);
  assert.equal(await w.balance(), 0, "the stopped job's hold came back first, so all $25 could be taken");
  await assert.rejects(w.job(1), /workspace_suspended/);
  // Stripe sending it again changes nothing
  await applyApiMoneyBack(w.sb, { type: "charge.dispute.created", data: { object: { id: "dp_1", payment_intent: "pi_1", amount: 2500 } } });
  assert.equal((await w.ledger("adjust")).length, 1);
});

test("the Stripe webhook leaves refunds alone while the API is off, and handles them when it is on", async (t) => {
  const { applyStripeEvent } = await import("../src/studio.js");
  const w = await world(t);
  await applyApiTopUp(w.sb, w.session());
  const event = { type: "charge.refunded", data: { object: { payment_intent: "pi_1", amount_refunded: 2500 } } };
  const before = process.env.STUDIO_API_ENABLED;
  t.after(() => { if (before === undefined) delete process.env.STUDIO_API_ENABLED; else process.env.STUDIO_API_ENABLED = before; });
  delete process.env.STUDIO_API_ENABLED;
  assert.equal(await applyStripeEvent(w.sb, {} as any, event), "ignored");
  assert.equal(await w.balance(), 25 * USD);
  process.env.STUDIO_API_ENABLED = "true";
  assert.match(await applyStripeEvent(w.sb, {} as any, event), /api refund → took \$25\.00/);
  assert.equal(await applyStripeEvent(w.sb, {} as any, { type: "charge.refunded", data: { object: { payment_intent: "pi_studio", amount_refunded: 500 } } }), "ignored", "a refund of a Studio payment is not ours");
});

test("pausing stops what has not started and gives its hold back; running jobs finish; resuming opens it again", async (t) => {
  const w = await world(t);
  await w.fund(30, "a");
  const running = await w.job(10), waiting = await w.job(8);
  await w.rpc("api_start_job", { p_job: running, p_studio_job: null });
  assert.deepEqual(await w.rpc("api_set_status", { p_workspace: w.ws, p_status: "suspended", p_note: "Under review" }), { status: "suspended", stopped: 1, was: "active" });
  assert.equal(await w.balance(), 20 * USD, "the waiting job's $8 is back; the running job's $10 is still held");
  await assert.rejects(w.job(1), /workspace_suspended/);
  await w.settle(running, "done", 10);
  assert.equal((await w.db.query<any>("SELECT status FROM api_jobs WHERE id=$1", [waiting])).rows[0].status, "canceled");
  assert.deepEqual(await w.rpc("api_set_status", { p_workspace: w.ws, p_status: "active", p_note: null }), { status: "active", stopped: 0, was: "suspended" });
  assert.deepEqual((await w.db.query<any>("SELECT suspended_at, suspended_note FROM api_workspaces WHERE id=$1", [w.ws])).rows[0], { suspended_at: null, suspended_note: null });
  assert.ok(await w.job(1));
  await assert.rejects(w.rpc("api_set_status", { p_workspace: w.ws, p_status: "gone", p_note: null }), /invalid_status/);
});

// ---------------------------------------------------------------------------------------------------
// The routes
// ---------------------------------------------------------------------------------------------------
const OPEN = { STUDIO_API_ENABLED: "true", STUDIO_API_OPEN: "true" };
async function serve(t: any, env: Record<string, string>) {
  clearAdminCacheForTests();
  const x = await apiDb(t);
  const app = express();
  app.use(express.json());
  app.use("/api", (req: any, _res, next) => { const u = req.header("x-test-user"); req.auth = u ? { user_id: u, email: USERS[u]?.email } : null; next(); });
  const logs: string[] = [];
  const sent: any[] = [];
  const stripe = { checkout: { sessions: { create: async (p: any) => { sent.push(p); return { id: "cs_t", url: "https://checkout.test/cs_t" }; } } } };
  registerApi(app, () => x.sb, { env, ownerEmail: async (_sb, id) => USERS[id]?.email ?? null, log: (l) => logs.push(l), stripe });
  const server = createServer(app);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => new Promise((r) => server.close(() => r(null))));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async (method: string, path: string, o: { key?: string; as?: string; body?: unknown; origin?: string } = {}) => {
    const r = await fetch(base + path, { method, headers: { ...(o.body !== undefined ? { "content-type": "application/json" } : {}), ...(o.key ? { authorization: `Bearer ${o.key}` } : {}), ...(o.as ? { "x-test-user": o.as } : {}), ...(o.origin ? { origin: o.origin } : {}) }, body: o.body !== undefined ? JSON.stringify(o.body) : undefined });
    return { status: r.status, json: (await r.json().catch(() => null)) as any };
  };
  const D = "/api/studio/dev";
  const wsOf = async (user: string) => (await call("GET", `${D}/workspace`, { as: user })).json;
  return { ...x, call, logs, D, wsOf, sent };
}

test("while the terms are a draft nobody is asked to agree, and agreeing records nothing", async (t) => {
  const s = await serve(t, OPEN);
  const ws = await s.wsOf(ANN);
  assert.deepEqual(ws.terms, { version: null, required: false });
  assert.equal((await s.call("POST", `${s.D}/keys`, { as: ANN, body: { name: "k", mode: "test" } })).status, 201);
  const p = await s.call("PATCH", `${s.D}/workspace`, { as: ANN, body: { terms_accepted: true } });
  assert.deepEqual([p.json.workspace.terms_accepted, p.json.workspace.terms_accepted_version], [false, null]);
});

test("once the terms are in force, a workspace agrees once before it makes a key or adds funds", async (t) => {
  const s = await serve(t, { ...OPEN, STUDIO_API_TERMS_VERSION: "2027-01-15" });
  assert.deepEqual((await s.wsOf(ANN)).terms, { version: "2027-01-15", required: true });
  for (const [path, body] of [["keys", { name: "k", mode: "test" }], ["topup", { usd: 25 }]] as const) {
    const r = await s.call("POST", `${s.D}/${path}`, { as: ANN, body });
    assert.deepEqual([r.status, r.json.error.code], [403, "terms_required"], path);
  }
  const p = await s.call("PATCH", `${s.D}/workspace`, { as: ANN, body: { terms_accepted: true } });
  assert.deepEqual([p.json.workspace.terms_accepted, p.json.workspace.terms_accepted_version], [true, "2027-01-15"]);
  const row = (await s.db.query<any>("SELECT terms_accepted_by, terms_accepted_at FROM api_workspaces WHERE owner_user_id=$1", [ANN])).rows[0];
  assert.equal(row.terms_accepted_by, ANN); assert.ok(row.terms_accepted_at);
  assert.deepEqual((await s.wsOf(ANN)).terms, { version: "2027-01-15", required: false });
  assert.equal((await s.call("POST", `${s.D}/keys`, { as: ANN, body: { name: "k", mode: "test" } })).status, 201);
  assert.equal((await s.call("POST", `${s.D}/topup`, { as: ANN, body: { usd: 25 } })).json.url, "https://checkout.test/cs_t");
  // agreeing again does not move the date or the version
  await s.db.query("UPDATE api_workspaces SET terms_version='first' WHERE owner_user_id=$1", [ANN]);
  assert.equal((await s.call("PATCH", `${s.D}/workspace`, { as: ANN, body: { terms_accepted: true } })).json.workspace.terms_accepted_version, "first");
});

test("the console and the API say what is left and when the next of it ends", async (t) => {
  const s = await serve(t, OPEN);
  const ws = await s.wsOf(ANN);
  assert.deepEqual([ws.balance_usd, ws.next_expiry, ws.owner], ["0.00", null, false]);
  await s.rpc("api_grant", { p_workspace: ws.workspace.id, p_micros: 25 * USD, p_reason: "topup", p_ref: "cs_1", p_note: null, p_payment: null, p_expires: null });
  const after = await s.wsOf(ANN);
  assert.deepEqual([after.balance_usd, after.next_expiry.amount_usd], ["25.00", "25.00"]);
  const days = (Date.parse(after.next_expiry.at) - Date.now()) / 86400_000;
  assert.ok(days > 364 && days < 367, `about a year away, got ${days}`);
  const led = (await s.call("GET", `${s.D}/ledger`, { as: ANN })).json;
  assert.deepEqual([led.balance_usd, led.next_expiry.amount_usd, led.entries[0].reason, led.entries[0].expires_at !== null], ["25.00", "25.00", "topup", true]);
  const key = (await s.call("POST", `${s.D}/keys`, { as: ANN, body: { name: "k", mode: "live" } })).json.secret;
  const me = (await s.call("GET", "/v1/me", { key })).json;
  assert.deepEqual([me.balance_usd, me.next_expiry.amount_usd], ["25.00", "25.00"]);
  assert.equal((await s.wsOf(OWNER)).owner, true);
});

test("only Clone8 sees every account, pauses one with a reason, and corrects a balance", async (t) => {
  const s = await serve(t, OPEN);
  const ann = await s.wsOf(ANN), id = ann.workspace.id;
  const key = (await s.call("POST", `${s.D}/keys`, { as: ANN, body: { name: "k", mode: "live" } })).json;
  for (const [m, p, b] of [["GET", "accounts", undefined], ["POST", `accounts/${id}/status`, { status: "suspended", note: "why" }], ["POST", `accounts/${id}/adjust`, { usd: 5, note: "gift" }]] as const) {
    const r = await s.call(m, `${s.D}/admin/${p}`, { as: ANN, body: b });
    assert.deepEqual([r.status, r.json.error.code], [403, "forbidden"], p);
  }
  await s.wsOf(OWNER);
  const list = (await s.call("GET", `${s.D}/admin/accounts`, { as: OWNER })).json.accounts;
  assert.deepEqual(list.map((a: any) => a.email).sort(), [USERS[ANN].email, USERS[OWNER].email].sort());
  // a correction up is a gift that lasts 12 months; a correction down is refused when the money is not there
  const adj = (usd: unknown, note = "Refund made in Stripe") => s.call("POST", `${s.D}/admin/accounts/${id}/adjust`, { as: OWNER, body: { usd, note } });
  assert.equal((await adj(20, "A gift to try it")).json.account.balance_usd, "20.00");
  assert.equal((await adj(-7.5)).json.account.balance_usd, "12.50");
  const much = await adj(-50);
  assert.deepEqual([much.status, much.json.error.code], [422, "takeback_too_much"]);
  for (const bad of [0, "x", 0.001, 6000]) assert.equal((await adj(bad)).status, 422, String(bad));
  assert.equal((await adj(-1, "")).status, 422, "a correction always says what it is for");
  const led = (await s.call("GET", `${s.D}/ledger`, { as: ANN })).json.entries;
  assert.deepEqual(led.map((e: any) => [e.reason, e.direction, e.amount_usd, e.note]), [["adjust", "out", "7.50", "Refund made in Stripe"], ["grant", "in", "20.00", "A gift to try it"]], "the account's owner reads each correction and its note");
  // pausing needs a reason, and its owner reads it
  const st = (body: unknown) => s.call("POST", `${s.D}/admin/accounts/${id}/status`, { as: OWNER, body });
  assert.equal((await st({ status: "suspended" })).status, 422);
  assert.equal((await st({ status: "nope", note: "because" })).status, 422);
  const paused = await st({ status: "suspended", note: "A payment was disputed" });
  assert.deepEqual([paused.json.account.status, paused.json.account.paused_note, paused.json.stopped], ["suspended", "A payment was disputed", 0]);
  const seen = await s.wsOf(ANN);
  assert.deepEqual([seen.workspace.status, seen.workspace.paused_note, seen.balance_usd], ["suspended", "A payment was disputed", "12.50"], "a paused account still reads its own numbers");
  // while paused: no API calls, no new keys, no rotation, no top-ups
  const refused = [await s.call("GET", "/v1/me", { key: key.secret }), await s.call("POST", `${s.D}/keys`, { as: ANN, body: { name: "k2", mode: "test" } }), await s.call("POST", `${s.D}/keys/${key.key.id}/rotate`, { as: ANN }), await s.call("POST", `${s.D}/topup`, { as: ANN, body: { usd: 25 } })];
  assert.deepEqual(refused.map((r) => [r.status, r.json.error.code]), Array(4).fill([403, "workspace_suspended"]));
  assert.match(refused[0].json.error.message, /paused/);
  const back = await st({ status: "active" });
  assert.deepEqual([back.json.account.status, back.json.account.paused_note], ["active", null]);
  assert.equal((await s.call("GET", "/v1/me", { key: key.secret })).status, 200);
  assert.equal((await s.call("POST", `${s.D}/admin/accounts/not-an-id/status`, { as: OWNER, body: { status: "active" } })).status, 404);
});

test("a top-up started from dev.clone8.io comes back to dev.clone8.io; from anywhere else, to the app", async (t) => {
  const s = await serve(t, { ...OPEN, DASHBOARD_URL: "https://app.clone8.io" });
  await s.wsOf(ANN);
  const back = async (origin?: string) => { await s.call("POST", `${s.D}/topup`, { as: ANN, body: { usd: 25 }, origin }); const p = s.sent[s.sent.length - 1]; return [p.success_url, p.cancel_url]; };
  assert.deepEqual(await back("https://dev.clone8.io"), ["https://dev.clone8.io/?api_topup=success#api/billing", "https://dev.clone8.io/?api_topup=canceled#api/billing"]);
  assert.deepEqual(await back("https://app.clone8.io"), ["https://app.clone8.io/?api_topup=success#api/billing", "https://app.clone8.io/?api_topup=canceled#api/billing"]);
  assert.deepEqual(await back("https://evil.example"), ["https://app.clone8.io/?api_topup=success#api/billing", "https://app.clone8.io/?api_topup=canceled#api/billing"], "never to an address that is not ours");
  assert.deepEqual((await back())[0], "https://app.clone8.io/?api_topup=success#api/billing", "no origin sent: the app");
});
