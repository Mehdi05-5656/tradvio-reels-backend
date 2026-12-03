// Team seats on a shared pool (migrations/20261215010000_studio_business_teams.sql) on a real Postgres engine (PGlite,
// in memory): the credit functions as they are live, the credit-expiry migrations, then this one, then the rules.
// Not part of `npm test` (it needs @electric-sql/pglite). Run:
//   npm i --no-save @electric-sql/pglite@0.3.15 && node tests/sql/business-team.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";

const here = path.dirname(fileURLToPath(import.meta.url));
const db = new PGlite();
const q = async (sql, params) => (await db.query(sql, params)).rows;
const one = async (sql, params) => (await q(sql, params))[0];
let n = 0; const ok = (name) => { n++; console.log(`ok ${name}`); };
const U = (k) => `00000000-0000-4000-8000-${String(k).padStart(12, "0")}`;
const bal = async (u) => (await one("SELECT public.studio_balance($1) AS b", [u])).b;
const lots = async (u) => Number((await one("SELECT coalesce(sum(remaining),0)::int AS s FROM public.studio_credit_lots WHERE user_id = $1", [u])).s);
const job = async (u, credits, tool = "swap") => (await one("SELECT * FROM public.studio_create_job($1, $2, NULL, '{}', $3)", [u, tool, credits]));
const refuses = async (fn, code, what) => { await assert.rejects(fn, (e) => new RegExp(code).test(String(e?.message ?? e)), what); };
const mig = (f) => fs.readFileSync(path.join(here, "../../migrations", f), "utf8");

await db.exec(fs.readFileSync(path.join(here, "live-credit-functions.sql"), "utf8"));
await db.exec(mig("20261122000000_studio_credit_expiry.sql"));
await db.exec(mig("20261122000200_studio_grant_until.sql"));
// the jobs table as it is live has a progress column (parked runs); the snapshot predates it
await db.exec("ALTER TABLE public.studio_jobs ADD COLUMN IF NOT EXISTS progress jsonb");
// the roles the migration grants to and revokes from (Supabase has them; a bare Postgres does not)
for (const r of ["service_role", "anon", "authenticated"]) await db.exec(`DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${r}') THEN CREATE ROLE ${r}; END IF; END $$;`);

const SOLO = U(1), OWNER = U(2), ANA = U(3), BEN = U(4), LOOSE = U(5);
for (const u of [SOLO, OWNER, ANA, BEN, LOOSE]) await q("INSERT INTO auth.users (id) VALUES ($1)", [u]);
await q("INSERT INTO public.studio_customers (user_id, plan_id, billing_interval, status, credits_per_period, parallel_jobs) VALUES ($1,'creator','month','active',3500,2)", [SOLO]);
await q("INSERT INTO public.studio_customers (user_id, plan_id, billing_interval, status, credits_per_period, parallel_jobs) VALUES ($1,'business','month','active',10000,6)", [OWNER]);
await q("SELECT public.studio_grant($1, 3500, 'in_s1', false, 'Creator invoice')", [SOLO]);
await q("SELECT public.studio_grant($1, 10000, 'in_o1', false, 'Business invoice')", [OWNER]);
// Ana had 300 credits of her own before she joined
await q("INSERT INTO public.studio_customers (user_id, status) VALUES ($1,'none')", [ANA]);
await q("SELECT public.studio_grant($1, 300, 'gift-ana', false, 'Welcome')", [ANA]);
// a run of the solo person in flight when the migration lands
const before = await job(SOLO, 400);

await db.exec(mig("20261215010000_studio_business_teams.sql"));
await db.exec(mig("20261215010000_studio_business_teams.sql")); // safe to run twice
ok("the migration applies, twice");

// ---- a person on no team: exactly as before
{
  assert.equal(before.payer_id ?? null, null);
  assert.equal(await bal(SOLO), 3100);
  await q("SELECT public.studio_cancel($1, $2)", [SOLO, before.id]);
  assert.equal(await bal(SOLO), 3500); assert.equal(await lots(SOLO), 3500);
  const j = await job(SOLO, 250);
  assert.equal(j.payer_id, null); assert.equal(await bal(SOLO), 3250); assert.equal(await lots(SOLO), 3250);
  assert.equal((await one("SELECT public.studio_wallet($1) AS w", [SOLO])).w, SOLO);
  ok("a person on no team reserves, cancels and is refunded as before");
}

// ---- a team: Ana and Ben run on the owner's pool
const seat = async (u, email, cap = null) => {
  await q("INSERT INTO public.studio_customers (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING", [u]);
  await q("UPDATE public.studio_customers SET team_owner = $2, status = 'active', plan_id = 'business', parallel_jobs = 6, credits_per_period = 0 WHERE user_id = $1", [u, OWNER]);
  await q("INSERT INTO public.studio_team_members (owner_id, email, user_id, status, monthly_cap, joined_at) VALUES ($1, $2, $3, 'active', $4, now())", [OWNER, email, u, cap]);
};
await seat(ANA, "ana@example.com"); await seat(BEN, "ben@example.com", 600);
{
  assert.equal((await one("SELECT public.studio_wallet($1) AS w", [ANA])).w, OWNER);
  const j = await job(ANA, 500);
  assert.equal(j.user_id, ANA); assert.equal(j.payer_id, OWNER);
  assert.equal(await bal(OWNER), 9500); assert.equal(await lots(OWNER), 9500);
  assert.equal(await bal(ANA), 300); assert.equal(await lots(ANA), 300); // her own credits are untouched
  ok("a member's run is paid from the pool; her own credits stay hers");
  await q("SELECT public.studio_cancel($1, $2)", [ANA, j.id]);
  assert.equal(await bal(OWNER), 10000); assert.equal(await lots(OWNER), 10000); assert.equal(await bal(ANA), 300);
  ok("cancelling it puts the credits back in the pool, batch for batch");
}
{
  // finishing for less than was held, and failing: what comes back goes to the pool
  const a = await job(ANA, 800); const tok = "11111111-1111-4111-8111-111111111111";
  await q("UPDATE public.studio_jobs SET status = 'running', lease_token = $2, lease_until = now() + interval '5 minutes' WHERE id = $1", [a.id, tok]);
  await q("SELECT public.studio_complete($1, $2, '[]', 500)", [a.id, tok]);
  assert.equal(await bal(OWNER), 9500); assert.equal(await lots(OWNER), 9500); assert.equal(await bal(ANA), 300);
  const b = await job(ANA, 700);
  await q("UPDATE public.studio_jobs SET status = 'running', lease_token = $2, lease_until = now() + interval '5 minutes' WHERE id = $1", [b.id, tok]);
  await q("SELECT public.studio_fail($1, $2, 'provider_error', false)", [b.id, tok]);
  assert.equal(await bal(OWNER), 9500); assert.equal(await lots(OWNER), 9500); assert.equal(await bal(ANA), 300);
  ok("a run that finishes under its hold, or fails, returns the difference to the pool");
}
{
  // Ben's limit: 600 credits a calendar month
  const j = await job(BEN, 500);
  await refuses(() => job(BEN, 200), "member_limit_reached", "over the limit");
  await job(BEN, 100);
  assert.equal((await one("SELECT public.studio_team_spent($1, $2, date_trunc('month', now())) AS s", [OWNER, BEN])).s, 600);
  await q("SELECT public.studio_cancel($1, $2)", [BEN, j.id]); // what is refunded is his to spend again
  await job(BEN, 450);
  await refuses(() => job(BEN, 100), "member_limit_reached", "over the limit again");
  ok("a member's monthly limit holds, and a refund gives the room back");
  const usage = await q("SELECT * FROM public.studio_team_usage($1, date_trunc('month', now())) ORDER BY credits DESC", [OWNER]);
  assert.deepEqual(usage.map((r) => [r.user_id, r.credits]), [[BEN, 550], [ANA, 500]]);
  ok("usage by person adds up");
}
{
  // the pool is the limit for everyone, the owner included
  const left = await bal(OWNER);
  await refuses(() => job(ANA, left + 1), "insufficient_credits", "more than the pool");
  const own = await job(OWNER, 1000);
  assert.equal(own.payer_id, null); assert.equal(await bal(OWNER), left - 1000);
  ok("nobody can spend more than the pool holds; the owner's own runs are plain");
}
{
  // leaving the team: no more runs on the pool; a run still in flight returns its credits to the pool, not to her
  const j = await job(ANA, 300); const poolNow = await bal(OWNER);
  await q("UPDATE public.studio_team_members SET status = 'removed', removed_at = now() WHERE owner_id = $1 AND user_id = $2", [OWNER, ANA]);
  await q("UPDATE public.studio_customers SET team_owner = NULL, status = 'canceled', plan_id = NULL WHERE user_id = $1", [ANA]);
  await refuses(() => job(ANA, 10), "subscription_required", "removed member");
  await q("SELECT public.studio_cancel($1, $2)", [ANA, j.id]);
  assert.equal(await bal(OWNER), poolNow + 300); assert.equal(await bal(ANA), 300); assert.equal(await lots(ANA), 300);
  ok("a removed member cannot spend; her run in flight is refunded to the pool; her own 300 are still hers");
}
{
  // a row pointing at a team without a seat on it spends nothing
  await q("INSERT INTO public.studio_customers (user_id, status, team_owner, plan_id, parallel_jobs) VALUES ($1,'active',$2,'business',6)", [LOOSE, OWNER]);
  await refuses(() => job(LOOSE, 10), "subscription_required", "no seat");
  ok("no seat, no spending");
}
assert.equal(await lots(OWNER), await bal(OWNER));
console.log(`\n${n} checks passed`);
