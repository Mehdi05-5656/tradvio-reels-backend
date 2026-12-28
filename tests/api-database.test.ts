import test from "node:test";
import assert from "node:assert/strict";
import { apiDb, ANN, OWNER } from "./helpers/api-db.js";
import { hashKey, newKey } from "../src/api/keys.js";

const USD = 1_000_000;
async function world(t: any, user = ANN) {
  const x = await apiDb(t);
  const ws = (await x.db.query<any>("INSERT INTO api_workspaces(owner_user_id) VALUES($1) RETURNING id", [user])).rows[0].id as string;
  const key = async (mode: "live" | "test" = "live", cap: number | null = null) => {
    const k = newKey(mode);
    return (await x.db.query<any>("INSERT INTO api_keys(workspace_id,name,mode,prefix,secret_hash,spend_cap_micros) VALUES($1,'k',$2,$3,$4,$5) RETURNING id", [ws, mode, k.prefix, hashKey(k.key), cap])).rows[0].id as string;
  };
  const balance = async () => Number(await x.rpc("api_balance", { p_workspace: ws }));
  const create = (keyId: string, mode: string, quote: number, o: { idem?: string | null; hash?: string | null; hook?: string | null; endpoint?: string } = {}) =>
    x.rpc("api_create_job", { p_workspace: ws, p_key: keyId, p_mode: mode, p_endpoint: o.endpoint ?? "clips", p_request: { count: 8 }, p_quote_micros: quote, p_idempotency_key: o.idem ?? null, p_request_hash: o.hash ?? null, p_webhook_url: o.hook ?? null });
  const settle = (job: string, status: string, charged = 0) => x.rpc("api_settle_job", { p_job: job, p_status: status, p_charged_micros: charged, p_result: { files: [] }, p_units: { clip: 1 }, p_error_code: status === "failed" ? "render_failed" : null, p_error_message: null });
  const fund = (usd: number, ref: string, reason = "topup") => x.rpc("api_grant", { p_workspace: ws, p_micros: usd * USD, p_reason: reason, p_ref: ref, p_note: null });
  return { ...x, ws, key, balance, create, settle, fund };
}

test("the migration runs twice, and nothing is reachable without the service role", async (t) => {
  const { db } = await apiDb(t);
  const tables = (await db.query<any>("SELECT tablename, rowsecurity FROM pg_tables WHERE schemaname='public' AND tablename LIKE 'api_%' ORDER BY 1")).rows;
  assert.deepEqual(tables.map((r: any) => r.tablename), ["api_jobs", "api_keys", "api_ledger", "api_rate_windows", "api_requests", "api_takebacks", "api_webhook_deliveries", "api_webhook_endpoints", "api_workspaces"]);
  assert.ok(tables.every((r: any) => r.rowsecurity), "row security is on for every table");
  for (const role of ["anon", "authenticated"]) {
    const t1 = (await db.query<any>("SELECT count(*)::int n FROM information_schema.role_table_grants WHERE grantee = $1 AND table_name LIKE 'api_%'", [role])).rows[0].n;
    assert.equal(t1, 0, `${role} holds no grant on an api_ table`);
    const f = (await db.query<any>("SELECT count(*)::int n FROM pg_proc p WHERE p.proname LIKE 'api_%' AND has_function_privilege($1, p.oid, 'EXECUTE')", [role])).rows[0].n;
    assert.equal(f, 0, `${role} cannot call an api_ function`);
  }
});

test("money in is counted once per reference", async (t) => {
  const w = await world(t);
  assert.deepEqual(await w.fund(25, "pi_1"), { granted: true, balance_micros: 25 * USD });
  assert.deepEqual(await w.fund(25, "pi_1"), { granted: false, balance_micros: 25 * USD }, "a replayed payment adds nothing");
  assert.equal((await w.fund(5, "pi_1", "grant")).granted, true, "the same reference under another reason is a different entry");
  assert.equal(await w.balance(), 30 * USD);
  await assert.rejects(w.fund(0, "pi_2"), /invalid_amount/);
  await assert.rejects(w.fund(5, ""), /ref_required/);
  await assert.rejects(w.fund(5, "x", "hold"), /invalid_reason/);
});

test("a job holds its quote, is charged what was made and never more, and the rest comes back", async (t) => {
  const w = await world(t); const k = await w.key();
  await w.fund(10, "pi_1");
  const made = await w.create(k, "live", 4_100_000);
  assert.equal(made.replayed, false);
  assert.deepEqual([made.job.status, made.job.reserved_micros], ["queued", 4_100_000]);
  assert.equal(await w.balance(), 5_900_000, "the quote is held");
  await w.rpc("api_start_job", { p_job: made.job.id, p_studio_job: null });
  const done = await w.settle(made.job.id, "done", 3_840_000);
  assert.deepEqual([done.status, done.charged_micros], ["done", 3_840_000]);
  assert.equal(await w.balance(), 6_160_000, "the unused part came back");
  const again = await w.settle(made.job.id, "failed");
  assert.equal(again.status, "done", "settling a finished job changes nothing");
  assert.equal(await w.balance(), 6_160_000);

  const over = await w.create(k, "live", 1_000_000);
  assert.equal((await w.settle(over.job.id, "done", 9_000_000)).charged_micros, 1_000_000, "never more than the quote");
  assert.equal(await w.balance(), 5_160_000);
});

test("a failed, refused or canceled job costs nothing", async (t) => {
  const w = await world(t); const k = await w.key();
  await w.fund(10, "pi_1");
  for (const status of ["failed", "refused"]) {
    const j = (await w.create(k, "live", 2_000_000)).job;
    const s = await w.settle(j.id, status, 2_000_000);
    assert.deepEqual([s.status, s.charged_micros], [status, 0]);
  }
  const j = (await w.create(k, "live", 2_000_000)).job;
  assert.equal((await w.rpc("api_cancel_job", { p_workspace: w.ws, p_job: j.id })).status, "canceled");
  assert.equal(await w.balance(), 10 * USD);
  const running = (await w.create(k, "live", 1_000_000)).job;
  await w.rpc("api_start_job", { p_job: running.id, p_studio_job: null });
  await assert.rejects(w.rpc("api_cancel_job", { p_workspace: w.ws, p_job: running.id }), /job_not_cancelable/);
  await assert.rejects(w.rpc("api_start_job", { p_job: running.id, p_studio_job: null }), /job_not_queued/);
});

test("a job is refused without the funds, and holds cannot be spent twice", async (t) => {
  const w = await world(t); const k = await w.key();
  await assert.rejects(w.create(k, "live", 1), /insufficient_funds/);
  await w.fund(3, "pi_1");
  await w.create(k, "live", 2_000_000);
  await assert.rejects(w.create(k, "live", 2_000_000), /insufficient_funds/, "held money is not there to spend again");
  assert.equal((await w.db.query<any>("SELECT count(*)::int n FROM api_jobs")).rows[0].n, 1, "the refused job was not written");
});

test("an idempotency key returns the first job for the same request and refuses a different one", async (t) => {
  const w = await world(t); const k = await w.key();
  await w.fund(10, "pi_1");
  const h1 = "a".repeat(64), h2 = "b".repeat(64);
  const first = await w.create(k, "live", 1_000_000, { idem: "order-1", hash: h1 });
  const replay = await w.create(k, "live", 1_000_000, { idem: "order-1", hash: h1 });
  assert.equal(replay.replayed, true);
  assert.equal(replay.job.id, first.job.id);
  assert.equal(await w.balance(), 9 * USD, "held once");
  await assert.rejects(w.create(k, "live", 1_000_000, { idem: "order-1", hash: h2 }), /idempotency_mismatch/);
  assert.equal((await w.create(k, "live", 1_000_000, { idem: "order-2", hash: h1 })).replayed, false, "another key is another job");
});

test("a test key never bills, and a key cannot be used in the other mode", async (t) => {
  const w = await world(t); const live = await w.key("live"), tk = await w.key("test");
  const j = (await w.create(tk, "test", 5_000_000)).job;
  assert.deepEqual([j.mode, j.quoted_micros, j.reserved_micros], ["test", 5_000_000, 0], "the quote is shown, nothing is held");
  assert.equal((await w.settle(j.id, "done", 5_000_000)).charged_micros, 0);
  assert.equal(await w.balance(), 0);
  await assert.rejects(w.create(tk, "live", 1), /key_mode_mismatch/);
  await assert.rejects(w.create(live, "test", 1), /key_mode_mismatch/);
});

test("spend caps stop a key or a workspace for the month, counting what came back", async (t) => {
  const w = await world(t); const capped = await w.key("live", 3 * USD), free = await w.key("live");
  await w.fund(100, "pi_1");
  const a = (await w.create(capped, "live", 2 * USD)).job;
  await assert.rejects(w.create(capped, "live", 2 * USD), /key_spend_cap/);
  await w.settle(a.id, "done", 0.5 * USD);
  assert.equal(Number(await w.rpc("api_spent_this_month", { p_workspace: w.ws, p_key: capped })), 0.5 * USD, "only what was charged counts");
  await w.create(capped, "live", 2 * USD);
  await w.db.query("UPDATE api_workspaces SET spend_cap_micros = $1 WHERE id = $2", [3 * USD, w.ws]);
  await assert.rejects(w.create(free, "live", 1 * USD), /workspace_spend_cap/);
});

test("a suspended workspace cannot start work, and one workspace cannot use another's key", async (t) => {
  const w = await world(t); const k = await w.key();
  await w.fund(10, "pi_1");
  const other = (await w.db.query<any>("INSERT INTO api_workspaces(owner_user_id) VALUES($1) RETURNING id", [OWNER])).rows[0].id;
  await assert.rejects(w.rpc("api_create_job", { p_workspace: other, p_key: k, p_mode: "live", p_endpoint: "clips", p_request: {}, p_quote_micros: 1, p_idempotency_key: null, p_request_hash: null, p_webhook_url: null }), /key_not_found/);
  await w.db.query("UPDATE api_workspaces SET status='suspended' WHERE id=$1", [w.ws]);
  await assert.rejects(w.create(k, "live", 1), /workspace_suspended/);
});

test("jobs at once follow the money added in 28 days, and the waiting line is bounded", async (t) => {
  const w = await world(t); const k = await w.key();
  const cap = async () => (await w.rpc("api_capacity", { p_workspace: w.ws })).limit;
  assert.equal(await cap(), 2);
  await w.fund(25, "pi_1"); assert.equal(await cap(), 5);
  await w.fund(225, "pi_2"); assert.equal(await cap(), 10);
  await w.fund(750, "pi_3"); assert.equal(await cap(), 20);
  await w.db.query("UPDATE api_ledger SET created_at = now() - interval '29 days' WHERE reason='topup'");
  assert.equal(await cap(), 2, "old top-ups stop counting");
  await w.fund(500, "gift", "grant"); assert.equal(await cap(), 2, "money we gave does not raise it");
  await w.db.query("UPDATE api_workspaces SET max_running = 1 WHERE id = $1", [w.ws]);
  assert.equal(await cap(), 1, "a limit set by hand wins");
  for (let i = 0; i < 20; i++) await w.create(k, "live", 1000);
  await assert.rejects(w.create(k, "live", 1000), /queue_full/);
  const c = await w.rpc("api_capacity", { p_workspace: w.ws });
  assert.deepEqual([c.running, c.queued], [0, 20]);
});

test("a finished job lines up one signed delivery per address, without doubles", async (t) => {
  const w = await world(t); const k = await w.key();
  await w.fund(10, "pi_1");
  await w.db.query("INSERT INTO api_webhook_endpoints(workspace_id,url) VALUES($1,'https://hooks.example/all'),($1,'https://hooks.example/job')", [w.ws]);
  await w.db.query("INSERT INTO api_webhook_endpoints(workspace_id,url,events) VALUES($1,'https://hooks.example/failures', ARRAY['job.failed'])", [w.ws]);
  await w.db.query("INSERT INTO api_webhook_endpoints(workspace_id,url,disabled_at) VALUES($1,'https://hooks.example/off', now())", [w.ws]);
  const j = (await w.create(k, "live", 1_000_000, { hook: "https://hooks.example/job" })).job;
  await w.settle(j.id, "done", 1_000_000);
  await w.settle(j.id, "done", 1_000_000);
  const rows = (await w.db.query<any>("SELECT url, event, status FROM api_webhook_deliveries ORDER BY url")).rows;
  assert.deepEqual(rows.map((r: any) => [r.url, r.event, r.status]), [["https://hooks.example/all", "job.done", "pending"], ["https://hooks.example/job", "job.done", "pending"]]);
});

test("requests per minute are counted per key across callers", async (t) => {
  const w = await world(t); const k = await w.key();
  const hit = () => w.rpc("api_rate_hit", { p_key: k, p_limit: 3, p_window_seconds: 3600 });
  assert.deepEqual([(await hit()).remaining, (await hit()).remaining, (await hit()).allowed], [2, 1, true]);
  const over = await hit();
  assert.deepEqual([over.allowed, over.remaining], [false, 0]);
  assert.ok(over.reset_seconds >= 1 && over.reset_seconds <= 3600);
  assert.equal((await w.db.query<any>("SELECT count(*)::int n FROM api_rate_windows")).rows[0].n, 1);
});
