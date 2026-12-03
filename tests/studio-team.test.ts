import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { registerTeam, syncTeam, teamsOn, walletOf, cleanCap, cleanEmail, teamSummary } from "../src/studio-team.js";

const ENV = { STUDIO_BUSINESS: "open", STUDIO_BUSINESS_TEAMS: "on" };
const OWNER = "00000000-0000-4000-8000-000000000001", ANA = "00000000-0000-4000-8000-000000000002", BEN = "00000000-0000-4000-8000-000000000003", PAYER = "00000000-0000-4000-8000-000000000004";
const EMAILS: Record<string, string> = { [OWNER]: "boss@acme.com", [ANA]: "ana@acme.com", [BEN]: "ben@acme.com", [PAYER]: "payer@acme.com" };

/** A small in-memory stand-in for the tables this module touches. */
function fakeDb(tables: Record<string, any[]>, spent: Record<string, number> = {}) {
  let ids = 0;
  const sb: any = {
    auth: { admin: { getUserById: async (id: string) => ({ data: { user: { email: EMAILS[id] ?? null } } }) } },
    rpc: async (name: string, a: any) => name === "studio_balance" ? { data: a.p_user === OWNER ? 20_000 : 0, error: null }
      : name === "studio_team_usage" ? { data: Object.entries(spent).map(([user_id, credits]) => ({ user_id, credits, runs: 1 })), error: null }
      : name === "studio_team_spent" ? { data: spent[a.p_user] ?? 0, error: null } : { data: null, error: null },
    from(table: string) {
      const rows = (tables[table] ??= []); const filters: Array<(r: any) => boolean> = [];
      let op: "select" | "update" | "insert" | "upsert" = "select", payload: any = null, mode: "many" | "maybe" | "single" = "many", head = false;
      const q: any = {
        select(_c?: string, o?: any) { if (o?.head) head = true; return q; }, order() { return q; }, limit() { return q; },
        eq(k: string, v: any) { filters.push((r) => (r[k] ?? null) === v); return q; }, in(k: string, v: any[]) { filters.push((r) => v.includes(r[k])); return q; },
        maybeSingle() { mode = "maybe"; return q; }, single() { mode = "single"; return q; },
        update(v: any) { op = "update"; payload = v; return q; }, insert(v: any) { op = "insert"; payload = v; return q; }, upsert(v: any) { op = "upsert"; payload = v; return q; },
        then(resolve: any) {
          let out: any[];
          if (op === "insert") {
            if (table === "studio_team_members" && rows.some((r) => r.owner_id === payload.owner_id && r.email === payload.email && r.status !== "removed")) return resolve({ data: null, error: { message: "duplicate key value violates unique constraint" } });
            const row = { id: `m${++ids}`, invited_at: new Date(ids * 1000).toISOString(), user_id: null, joined_at: null, ...payload }; rows.push(row); out = [row];
          } else if (op === "upsert") { const i = rows.findIndex((r) => r.user_id === payload.user_id); if (i >= 0) rows[i] = { ...rows[i], ...payload }; else rows.push({ ...payload }); out = [payload]; }
          else { out = rows.filter((r) => filters.every((f) => f(r))); if (op === "update") for (const r of out) Object.assign(r, payload); }
          if (head) return resolve({ data: null, count: out.length, error: null });
          resolve({ data: mode === "many" ? out : out[0] ?? null, error: null });
        },
      };
      return q;
    },
  };
  return sb;
}
async function serve(t: any, sb: any, env: Record<string, string> = ENV) {
  const app = express(); app.use(express.json());
  registerTeam(app, { sbFn: () => sb, env, log: () => {}, dashboard: () => "https://app.clone8.io", fail: (res, e) => res.status(500).json({ error: String(e?.message ?? e) }),
    requireUser: (req, res) => { const u = String(req.headers["x-user"] ?? ""); if (!u) { res.status(401).end(); return null; } return u; }, emailOfRequest: (req) => EMAILS[String(req.headers["x-user"] ?? "")] ?? null });
  const server = app.listen(0); await new Promise((r) => server.once("listening", r)); t.after(() => server.close());
  const base = `http://127.0.0.1:${(server.address() as any).port}`;
  return async (user: string, method: string, path: string, body?: any) => { const r = await fetch(base + path, { method, headers: { "x-user": user, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, body: (await r.json().catch(() => ({}))) as any }; };
}
const business = (credits = 10_000) => ({ user_id: OWNER, plan_id: "business", status: "active", credits_per_period: credits, parallel_jobs: 6, period_start: "2026-12-01T00:00:00Z", period_end: "2026-12-31T00:00:00Z", team_owner: null });

test("team seats: off unless both switches are set, and then nothing is asked of the database", async () => {
  assert.equal(teamsOn({}), false); assert.equal(teamsOn({ STUDIO_BUSINESS_TEAMS: "on" }), false); assert.equal(teamsOn({ STUDIO_BUSINESS: "owner", STUDIO_BUSINESS_TEAMS: "on" }), true);
  const boom: any = { from() { throw new Error("no query while off"); } };
  assert.equal(await walletOf(boom, ANA, {}), ANA); assert.equal(await syncTeam(boom, OWNER, {}), 0); assert.equal(await teamSummary(boom, ANA, {}), null);
  assert.equal(cleanEmail("  Ana@Acme.com "), "ana@acme.com"); assert.equal(cleanEmail("nope"), null);
  assert.equal(cleanCap(""), null); assert.equal(cleanCap("500"), 500); assert.equal(cleanCap(-1), undefined); assert.equal(cleanCap("1.5"), undefined);
});

test("inviting: only the owner and admins, never past the seats of the size, never the same address twice", async (t) => {
  const tables: Record<string, any[]> = { studio_customers: [business(10_000), { user_id: PAYER, plan_id: "creator", status: "active", team_owner: null }], studio_team_members: [] };
  const call = await serve(t, fakeDb(tables));
  assert.equal((await call(PAYER, "POST", "/api/studio/team/invite", { email: "x@y.com" })).status, 403); // not on Business
  const a = await call(OWNER, "POST", "/api/studio/team/invite", { email: "Ana@Acme.com", monthly_cap: 2000 });
  assert.equal(a.status, 200); assert.match(a.body.link, /^https:\/\/app\.clone8\.io\/#studio\/account\?join=[\w-]{20,}$/);
  assert.deepEqual([a.body.member.email, a.body.member.monthly_cap, a.body.member.status], ["ana@acme.com", 2000, "invited"]);
  assert.ok(tables.studio_team_members[0].token_hash && !a.body.link.includes(tables.studio_team_members[0].token_hash)); // only the hash is kept
  assert.equal((await call(OWNER, "POST", "/api/studio/team/invite", { email: "ana@acme.com" })).body.error, "already_invited");
  assert.equal((await call(OWNER, "POST", "/api/studio/team/invite", { email: "boss@acme.com" })).body.error, "is_owner");
  assert.equal((await call(OWNER, "POST", "/api/studio/team/invite", { email: "ben@acme.com" })).status, 200);
  // 10,000 credits seat three: the owner and two more
  const full = await call(OWNER, "POST", "/api/studio/team/invite", { email: "cy@acme.com" });
  assert.deepEqual([full.status, full.body.error], [409, "team_full"]);
  const team = (await call(OWNER, "GET", "/api/studio/team")).body.team;
  assert.deepEqual([team.role, team.seats, team.seats_used, team.pool, team.members.length], ["owner", 3, 3, 20_000, 2]);
});

test("joining: the invited address only, no plan of one's own, once; then the account runs on the team's plan", async (t) => {
  const tables: Record<string, any[]> = { studio_customers: [business(20_000), { user_id: ANA, status: "none", team_owner: null }, { user_id: PAYER, plan_id: "creator", status: "active", stripe_subscription_id: "sub_1", team_owner: null }], studio_team_members: [] };
  const sb = fakeDb(tables, { [ANA]: 700, [OWNER]: 1200 }), call = await serve(t, sb);
  const token = new URL((await call(OWNER, "POST", "/api/studio/team/invite", { email: "ana@acme.com", monthly_cap: 1000 })).body.link.replace("/#studio/account", "/x")).searchParams.get("join")!;
  assert.deepEqual((await call(ANA, "GET", `/api/studio/team/invitation?token=${token}`)).body, { team_email: "boss@acme.com", email: "ana@acme.com", role: "member", yours: true });
  assert.equal((await call(BEN, "POST", "/api/studio/team/join", { token })).body.error, "other_email");
  assert.equal((await call(ANA, "POST", "/api/studio/team/join", { token: "x".repeat(32) })).body.error, "invitation_gone");
  const j = await call(ANA, "POST", "/api/studio/team/join", { token });
  assert.deepEqual([j.status, j.body.joined], [200, true]);
  const row = tables.studio_customers.find((c) => c.user_id === ANA);
  assert.deepEqual([row.team_owner, row.plan_id, row.status, row.parallel_jobs, row.credits_per_period], [OWNER, "business", "active", 6, 0]);
  assert.equal(tables.studio_team_members[0].token_hash, null); // the link is spent
  assert.equal((await call(ANA, "POST", "/api/studio/team/join", { token })).body.error, "invitation_gone");
  assert.equal(await walletOf(sb, ANA, ENV), OWNER);
  // what she sees: her limit and use, and the pool; and she cannot manage the team
  const mine = (await call(ANA, "GET", "/api/studio/team")).body.team;
  assert.deepEqual([mine.role, mine.owner_email, mine.monthly_cap, mine.spent, mine.pool, mine.members], ["member", "boss@acme.com", 1000, 700, 20_000, undefined]);
  assert.equal((await call(ANA, "POST", "/api/studio/team/invite", { email: "ben@acme.com" })).status, 403);
  assert.deepEqual(await teamSummary(sb, ANA, ENV), { role: "member", pool: 20_000, monthly_cap: 1000, spent: 700 });
  // someone paying for their own plan is told to end it first
  tables.studio_team_members.push({ id: "mp", owner_id: OWNER, email: "payer@acme.com", role: "member", status: "invited", token_hash: null });
  const t2 = new URL((await call(OWNER, "POST", "/api/studio/team/member/mp/link")).body.link.replace("/#studio/account", "/x")).searchParams.get("join")!;
  assert.equal((await call(PAYER, "POST", "/api/studio/team/join", { token: t2 })).body.error, "own_plan");
});

test("limits, roles and removing: the owner decides; a removed person is back to no plan and off the pool", async (t) => {
  const tables: Record<string, any[]> = { studio_customers: [business(20_000), { user_id: ANA, plan_id: "business", status: "active", team_owner: OWNER, parallel_jobs: 8 }, { user_id: BEN, plan_id: "business", status: "active", team_owner: OWNER, parallel_jobs: 8 }],
    studio_team_members: [{ id: "ma", owner_id: OWNER, email: "ana@acme.com", user_id: ANA, role: "admin", status: "active", monthly_cap: null }, { id: "mb", owner_id: OWNER, email: "ben@acme.com", user_id: BEN, role: "member", status: "active", monthly_cap: null }] };
  const sb = fakeDb(tables), call = await serve(t, sb);
  assert.equal((await call(ANA, "POST", "/api/studio/team/member/mb", { monthly_cap: 500 })).body.member.monthly_cap, 500); // an admin sets limits
  assert.equal((await call(ANA, "POST", "/api/studio/team/member/mb", { role: "admin" })).body.error, "owner_only");          // but not roles
  assert.equal((await call(BEN, "POST", "/api/studio/team/member/ma", { monthly_cap: 1 })).status, 403);
  assert.equal((await call(OWNER, "POST", "/api/studio/team/member/mb", { monthly_cap: "abc" })).body.error, "invalid_limit");
  assert.equal((await call(OWNER, "POST", "/api/studio/team/member/mb/remove")).body.removed, true);
  const ben = tables.studio_customers.find((c) => c.user_id === BEN);
  assert.deepEqual([ben.team_owner, ben.status, ben.plan_id], [null, "canceled", null]);
  assert.equal(await walletOf(sb, BEN, ENV), BEN);
  assert.equal((await call(ANA, "POST", "/api/studio/team/leave")).body.left, true);
  assert.equal(tables.studio_team_members.find((m) => m.id === "ma").status, "removed");
});

test("the team follows the owner's plan: off when it ends, on again when it is back", async () => {
  const tables: Record<string, any[]> = { studio_customers: [business(40_000), { user_id: ANA, plan_id: "business", status: "active", team_owner: OWNER, parallel_jobs: 6 }] };
  const sb = fakeDb(tables), owner = tables.studio_customers[0], ana = tables.studio_customers[1];
  owner.parallel_jobs = 10; assert.equal(await syncTeam(sb, OWNER, ENV), 1); assert.deepEqual([ana.status, ana.parallel_jobs, ana.credits_per_period], ["active", 10, 0]);
  owner.status = "canceled"; await syncTeam(sb, OWNER, ENV); assert.deepEqual([ana.status, ana.parallel_jobs], ["canceled", 1]);
  owner.status = "active"; owner.plan_id = "studio"; await syncTeam(sb, OWNER, ENV); assert.equal(ana.status, "canceled"); // not Business: no seats
  owner.plan_id = "business"; await syncTeam(sb, OWNER, ENV); assert.equal(ana.status, "active");
});
