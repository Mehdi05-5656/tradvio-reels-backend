// Clone8 Business, team seats (owner, Dec 3 2026). A Business account seats people (how many: businessSeats of its
// size). Each person has their own login, library and runs; every run is paid from the one pool of credits the Business
// account holds. The pool itself lives in the database (migrations/20261215010000_studio_business_teams.sql: the
// wallet, the member's monthly limit, where refunds go); this file is the people side: inviting, joining, roles,
// limits, removing, and who used what.
//
// Roles: the owner (the account that pays) and admins manage the team; members only make things. Billing stays with
// the owner: a member cannot buy a plan, top up or redeem a code while seated (their money would land on credits
// they cannot see).
// Invitations: a link the inviter passes on (no email is sent by Clone8). It is single-use, holds a secret we keep only
// the hash of, and can be used only by an account signed in with the invited email address.
//
// Switch: STUDIO_BUSINESS_TEAMS = "on", and Business itself not off. Set it only after the migration is applied.
import type { Express, Request, Response } from "express";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createHash, randomBytes } from "node:crypto";
import { BUSINESS_ID, businessGate, businessSeats } from "./studio-business.js";

type Env = Record<string, string | undefined>;
export const teamsOn = (env: Env = process.env) => businessGate(env) !== "off" && String(env.STUDIO_BUSINESS_TEAMS ?? "").toLowerCase() === "on";
const LIVE = ["active", "trialing"];
const hash = (token: string) => createHash("sha256").update(token).digest("hex");
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,24}$/;
export const cleanEmail = (v: unknown): string | null => { const e = typeof v === "string" ? v.trim().toLowerCase() : ""; return EMAIL_RE.test(e) && e.length <= 254 ? e : null; };
/** A member's monthly limit as sent by the page: a whole number of credits, or none. */
export const cleanCap = (v: unknown): number | null | undefined => (v === null || v === "" ? null : Number.isInteger(Number(v)) && Number(v) >= 0 && Number(v) <= 100_000_000 ? Number(v) : undefined);
const monthStart = (now = Date.now()) => { const d = new Date(now); return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1)).toISOString(); };

/** The account that pays for this person's runs: their team's, or their own. No query while teams are off. */
export async function walletOf(sb: SupabaseClient, userId: string, env: Env = process.env): Promise<string> {
  if (!teamsOn(env)) return userId;
  try { const r = await sb.from("studio_customers").select("team_owner").eq("user_id", userId).maybeSingle(); return (r.data as any)?.team_owner ?? userId; } catch { return userId; }
}
/** Whether this person is seated on someone else's team (then billing is not theirs). */
export const onTeam = async (sb: SupabaseClient, userId: string, env: Env = process.env) => (await walletOf(sb, userId, env)) !== userId;

/** Members follow the account that seats them: on while it holds a live Business plan, off the moment it does not.
 *  Their rows carry no credits of their own (the pool is the owner's) and no billing. Returns how many rows it set. */
export async function syncTeam(sb: SupabaseClient, ownerId: string, env: Env = process.env): Promise<number> {
  if (!teamsOn(env)) return 0;
  const o = await sb.from("studio_customers").select("plan_id,status,parallel_jobs,period_start,period_end").eq("user_id", ownerId).maybeSingle();
  if (o.error) throw o.error;
  const live = o.data?.plan_id === BUSINESS_ID && LIVE.includes(String(o.data?.status));
  const w = await sb.from("studio_customers").update({ plan_id: BUSINESS_ID, status: live ? "active" : "canceled", parallel_jobs: live ? Math.min(16, Math.max(1, Number(o.data?.parallel_jobs) || 1)) : 1, credits_per_period: 0, billing_interval: null,
    period_start: o.data?.period_start ?? null, period_end: o.data?.period_end ?? null, updated_at: new Date().toISOString() }).eq("team_owner", ownerId).select("user_id");
  if (w.error) throw w.error;
  return (w.data ?? []).length;
}

type Who = { ownerId: string; role: "owner" | "admin" | "member"; owner: any };
/** The team this person is on and their part in it; null when they are on none (and hold no Business plan). */
async function teamOf(sb: SupabaseClient, u: string): Promise<Who | null> {
  const c = await sb.from("studio_customers").select("plan_id,status,credits_per_period,parallel_jobs,period_start,period_end,team_owner").eq("user_id", u).maybeSingle();
  if (c.error) throw c.error;
  const row: any = c.data;
  if (row?.team_owner) {
    const [o, m] = await Promise.all([
      sb.from("studio_customers").select("plan_id,status,credits_per_period,parallel_jobs,period_start,period_end").eq("user_id", row.team_owner).maybeSingle(),
      sb.from("studio_team_members").select("role").eq("owner_id", row.team_owner).eq("user_id", u).eq("status", "active").maybeSingle(),
    ]);
    if (o.error) throw o.error; if (m.error) throw m.error;
    if (!m.data) return null;
    return { ownerId: row.team_owner, role: m.data.role === "admin" ? "admin" : "member", owner: o.data };
  }
  if (row?.plan_id === BUSINESS_ID && LIVE.includes(String(row.status))) return { ownerId: u, role: "owner", owner: row };
  return null;
}
const emailOf = async (sb: SupabaseClient, id: string): Promise<string | null> => { try { const r: any = await (sb as any).auth.admin.getUserById(id); return r?.data?.user?.email ?? null; } catch { return null; } };

type Deps = { sbFn: () => SupabaseClient; env: Env; requireUser: (req: Request, res: Response) => string | null; fail: (res: Response, e: any) => void; log: (s: string) => void; dashboard: () => string;
  /** the signed-in person's own email address, from their session */
  emailOfRequest: (req: Request) => string | null };

export function registerTeam(app: Express, d: Deps): void {
  const off = (res: Response) => res.status(404).json({ error: "not_found" });
  const link = (token: string) => `${d.dashboard()}/#studio/account?join=${token}`;
  /** Seats taken: the owner, everyone seated, and every invitation still out. */
  const taken = async (sb: SupabaseClient, ownerId: string) => { const r = await sb.from("studio_team_members").select("id", { count: "exact", head: true }).eq("owner_id", ownerId).in("status", ["active", "invited"]); if (r.error) throw r.error; return 1 + (r.count ?? 0); };
  const manager = async (req: Request, res: Response) => {
    const u = d.requireUser(req, res); if (!u) return null;
    if (!teamsOn(d.env)) { off(res); return null; }
    const t = await teamOf(d.sbFn(), u);
    if (!t || t.role === "member") { res.status(403).json({ error: "not_team_admin", detail: "Only the team's owner and admins manage the team." }); return null; }
    return { u, t };
  };

  // The team as this person may see it. The owner and admins: everyone, their limits and what they used this month.
  // A member: their own limit and use, and what the pool holds.
  app.get("/api/studio/team", async (req, res) => {
    res.setHeader("Cache-Control", "private, no-store");
    const u = d.requireUser(req, res); if (!u) return;
    try {
      if (!teamsOn(d.env)) return res.json({ available: false, team: null });
      const sb = d.sbFn(), t = await teamOf(sb, u);
      if (!t) return res.json({ available: true, team: null });
      const since = monthStart();
      const [pool, usage] = await Promise.all([sb.rpc("studio_balance", { p_user: t.ownerId }), sb.rpc("studio_team_usage", { p_wallet: t.ownerId, p_since: since })]);
      if (pool.error) throw pool.error; if (usage.error) throw usage.error;
      const used = new Map(((usage.data ?? []) as any[]).map((r) => [r.user_id, { credits: Number(r.credits) || 0, runs: Number(r.runs) || 0 }]));
      const live = t.owner?.plan_id === BUSINESS_ID && LIVE.includes(String(t.owner?.status));
      const base = { role: t.role, live, pool: Number(pool.data ?? 0), month_start: since };
      if (t.role === "member") {
        const me = await sb.from("studio_team_members").select("monthly_cap").eq("owner_id", t.ownerId).eq("user_id", u).eq("status", "active").maybeSingle();
        if (me.error) throw me.error;
        return res.json({ available: true, team: { ...base, owner_email: await emailOf(sb, t.ownerId), monthly_cap: me.data?.monthly_cap ?? null, spent: used.get(u)?.credits ?? 0, runs: used.get(u)?.runs ?? 0 } });
      }
      const rows = await sb.from("studio_team_members").select("id,email,user_id,role,monthly_cap,status,invited_at,joined_at").eq("owner_id", t.ownerId).in("status", ["active", "invited"]).order("invited_at", { ascending: true }).limit(200);
      if (rows.error) throw rows.error;
      const members = ((rows.data ?? []) as any[]).map((m) => ({ id: m.id, email: m.email, role: m.role, status: m.status, monthly_cap: m.monthly_cap, invited_at: m.invited_at, joined_at: m.joined_at, you: m.user_id === u, spent: m.user_id ? used.get(m.user_id)?.credits ?? 0 : 0, runs: m.user_id ? used.get(m.user_id)?.runs ?? 0 : 0 }));
      res.json({ available: true, team: { ...base, seats: businessSeats(Number(t.owner?.credits_per_period) || 0), seats_used: 1 + members.length, credits_per_month: Number(t.owner?.credits_per_period) || 0,
        owner: { email: await emailOf(sb, t.ownerId), you: t.ownerId === u, spent: used.get(t.ownerId)?.credits ?? 0, runs: used.get(t.ownerId)?.runs ?? 0 }, members } });
    } catch (e) { d.fail(res, e); }
  });

  // Invite someone: a seat is held for their email and a single-use link comes back for the inviter to pass on.
  app.post("/api/studio/team/invite", async (req, res) => {
    try {
      const m = await manager(req, res); if (!m) return;
      const sb = d.sbFn(), email = cleanEmail(req.body?.email), cap = cleanCap(req.body?.monthly_cap ?? null), role = req.body?.role === "admin" ? "admin" : "member";
      if (!email) return res.status(400).json({ error: "invalid_email", detail: "Enter the person's email address." });
      if (cap === undefined) return res.status(400).json({ error: "invalid_limit", detail: "A limit is a whole number of credits, or empty for none." });
      if (role === "admin" && m.t.role !== "owner") return res.status(403).json({ error: "owner_only", detail: "Only the owner makes someone an admin." });
      if (email === (await emailOf(sb, m.t.ownerId))?.toLowerCase()) return res.status(409).json({ error: "is_owner", detail: "That is the owner's own address." });
      const seats = businessSeats(Number(m.t.owner?.credits_per_period) || 0);
      if ((await taken(sb, m.t.ownerId)) >= seats) return res.status(409).json({ error: "team_full", detail: `All ${seats} seats are taken. A larger size seats more people.` });
      const token = randomBytes(24).toString("base64url");
      const ins = await sb.from("studio_team_members").insert({ owner_id: m.t.ownerId, email, role, monthly_cap: cap, status: "invited", token_hash: hash(token), invited_by: m.u }).select("id,email,role,monthly_cap,status,invited_at").single();
      if (ins.error) { if (/duplicate|unique/i.test(String(ins.error.message))) return res.status(409).json({ error: "already_invited", detail: "That address already has a seat or an invitation." }); throw ins.error; }
      d.log(`[team] invite ${JSON.stringify({ owner: m.t.ownerId, by: m.u, member: ins.data.id, role })}`);
      res.json({ member: ins.data, link: link(token) });
    } catch (e) { d.fail(res, e); }
  });

  // A fresh link for an invitation not yet used (the old one stops working).
  app.post("/api/studio/team/member/:id/link", async (req, res) => {
    try {
      const m = await manager(req, res); if (!m) return;
      const token = randomBytes(24).toString("base64url");
      const w = await d.sbFn().from("studio_team_members").update({ token_hash: hash(token) }).eq("id", String(req.params.id)).eq("owner_id", m.t.ownerId).eq("status", "invited").select("id");
      if (w.error) throw w.error;
      if (!w.data?.length) return res.status(404).json({ error: "not_found" });
      res.json({ link: link(token) });
    } catch (e) { d.fail(res, e); }
  });

  // A member's role or monthly limit.
  app.post("/api/studio/team/member/:id", async (req, res) => {
    try {
      const m = await manager(req, res); if (!m) return;
      const patch: Record<string, any> = {};
      if ("monthly_cap" in (req.body ?? {})) { const cap = cleanCap(req.body.monthly_cap); if (cap === undefined) return res.status(400).json({ error: "invalid_limit", detail: "A limit is a whole number of credits, or empty for none." }); patch.monthly_cap = cap; }
      if (req.body?.role === "admin" || req.body?.role === "member") { if (m.t.role !== "owner") return res.status(403).json({ error: "owner_only", detail: "Only the owner changes roles." }); patch.role = req.body.role; }
      if (!Object.keys(patch).length) return res.status(400).json({ error: "nothing_to_change" });
      const w = await d.sbFn().from("studio_team_members").update(patch).eq("id", String(req.params.id)).eq("owner_id", m.t.ownerId).in("status", ["active", "invited"]).select("id,email,role,monthly_cap,status");
      if (w.error) throw w.error;
      if (!w.data?.length) return res.status(404).json({ error: "not_found" });
      res.json({ member: w.data[0] });
    } catch (e) { d.fail(res, e); }
  });

  /** Take a person off a team: the seat first (so nothing new can be spent), then their account back to no plan.
   *  Runs already going finish, and anything they hand back goes to the pool (the job remembers who paid). */
  const unseat = async (sb: SupabaseClient, ownerId: string, row: { id: string; user_id: string | null }) => {
    const w = await sb.from("studio_team_members").update({ status: "removed", removed_at: new Date().toISOString(), token_hash: null }).eq("id", row.id).eq("owner_id", ownerId);
    if (w.error) throw w.error;
    if (row.user_id) { const c = await sb.from("studio_customers").update({ team_owner: null, status: "canceled", plan_id: null, parallel_jobs: 1, updated_at: new Date().toISOString() }).eq("user_id", row.user_id).eq("team_owner", ownerId); if (c.error) throw c.error; }
  };
  app.post("/api/studio/team/member/:id/remove", async (req, res) => {
    try {
      const m = await manager(req, res); if (!m) return;
      const sb = d.sbFn();
      const row = await sb.from("studio_team_members").select("id,user_id,role").eq("id", String(req.params.id)).eq("owner_id", m.t.ownerId).in("status", ["active", "invited"]).maybeSingle();
      if (row.error) throw row.error;
      if (!row.data) return res.status(404).json({ error: "not_found" });
      if (row.data.role === "admin" && m.t.role !== "owner" && row.data.user_id !== m.u) return res.status(403).json({ error: "owner_only", detail: "Only the owner removes an admin." });
      await unseat(sb, m.t.ownerId, row.data as any);
      d.log(`[team] remove ${JSON.stringify({ owner: m.t.ownerId, by: m.u, member: row.data.id })}`);
      res.json({ removed: true });
    } catch (e) { d.fail(res, e); }
  });
  app.post("/api/studio/team/leave", async (req, res) => {
    const u = d.requireUser(req, res); if (!u) return;
    try {
      if (!teamsOn(d.env)) return off(res);
      const sb = d.sbFn();
      const row = await sb.from("studio_team_members").select("id,user_id,owner_id").eq("user_id", u).eq("status", "active").maybeSingle();
      if (row.error) throw row.error;
      if (!row.data) return res.status(409).json({ error: "not_on_a_team" });
      await unseat(sb, row.data.owner_id, row.data as any);
      res.json({ left: true });
    } catch (e) { d.fail(res, e); }
  });

  // What an invitation is, for the person holding its link (before they accept).
  const invitation = async (sb: SupabaseClient, token: unknown) => {
    if (typeof token !== "string" || !/^[\w-]{20,80}$/.test(token)) return null;
    const r = await sb.from("studio_team_members").select("id,owner_id,email,role,status").eq("token_hash", hash(token)).eq("status", "invited").maybeSingle();
    if (r.error) throw r.error;
    return r.data as any;
  };
  app.get("/api/studio/team/invitation", async (req, res) => {
    res.setHeader("Cache-Control", "private, no-store");
    const u = d.requireUser(req, res); if (!u) return;
    try {
      if (!teamsOn(d.env)) return off(res);
      const sb = d.sbFn(), inv = await invitation(sb, req.query?.token);
      if (!inv) return res.status(404).json({ error: "invitation_gone", detail: "This invitation was used or withdrawn. Ask for a new link." });
      res.json({ team_email: await emailOf(sb, inv.owner_id), email: inv.email, role: inv.role, yours: (d.emailOfRequest(req) ?? "").toLowerCase() === inv.email });
    } catch (e) { d.fail(res, e); }
  });

  // Accept an invitation: the signed-in account takes the seat and runs on the team's credits from now on.
  app.post("/api/studio/team/join", async (req, res) => {
    const u = d.requireUser(req, res); if (!u) return;
    try {
      if (!teamsOn(d.env)) return off(res);
      const sb = d.sbFn(), inv = await invitation(sb, req.body?.token);
      if (!inv) return res.status(404).json({ error: "invitation_gone", detail: "This invitation was used or withdrawn. Ask for a new link." });
      if (inv.owner_id === u) return res.status(409).json({ error: "is_owner", detail: "This is your own team." });
      if ((d.emailOfRequest(req) ?? "").toLowerCase() !== inv.email) return res.status(403).json({ error: "other_email", detail: `This invitation is for ${inv.email}. Sign in with that address to accept it.` });
      const [mine, owner] = await Promise.all([
        sb.from("studio_customers").select("status,stripe_subscription_id,owner_pass,team_owner").eq("user_id", u).maybeSingle(),
        sb.from("studio_customers").select("plan_id,status,credits_per_period,parallel_jobs,period_start,period_end").eq("user_id", inv.owner_id).maybeSingle(),
      ]);
      if (mine.error) throw mine.error; if (owner.error) throw owner.error;
      const me: any = mine.data, o: any = owner.data;
      if (me?.team_owner) return res.status(409).json({ error: "on_a_team", detail: "You are on a team already. Leave it first." });
      if (me?.owner_pass || (LIVE.concat("past_due").includes(String(me?.status)) && me?.status !== "none")) return res.status(409).json({ error: "own_plan", detail: "You have a plan of your own. Cancel it from your account page and accept the invitation once it has ended." });
      if (!(o?.plan_id === BUSINESS_ID && LIVE.includes(String(o?.status)))) return res.status(409).json({ error: "team_inactive", detail: "This team's plan is not active right now." });
      // the seat is taken first; the unique index (one active team per person) refuses a second one
      const seat = await sb.from("studio_team_members").update({ user_id: u, status: "active", joined_at: new Date().toISOString(), token_hash: null }).eq("id", inv.id).eq("status", "invited").select("id");
      if (seat.error) throw seat.error;
      if (!seat.data?.length) return res.status(404).json({ error: "invitation_gone", detail: "This invitation was used or withdrawn. Ask for a new link." });
      const row = { user_id: u, team_owner: inv.owner_id, plan_id: BUSINESS_ID, status: "active", parallel_jobs: Math.min(16, Math.max(1, Number(o.parallel_jobs) || 1)), credits_per_period: 0, billing_interval: null, period_start: o.period_start ?? null, period_end: o.period_end ?? null, cancel_at_period_end: false, updated_at: new Date().toISOString() };
      const c = await sb.from("studio_customers").upsert(row, { onConflict: "user_id" });
      if (c.error) { await sb.from("studio_team_members").update({ user_id: null, status: "invited", joined_at: null, token_hash: hash(String(req.body.token)) }).eq("id", inv.id); throw c.error; }
      d.log(`[team] join ${JSON.stringify({ owner: inv.owner_id, user: u, member: inv.id })}`);
      res.json({ joined: true, team_email: await emailOf(sb, inv.owner_id) });
    } catch (e) { d.fail(res, e); }
  });
}

/** For the account endpoint: this person's place on a team and the pool they spend from. Null when teams are off or
 *  they are on none. */
export async function teamSummary(sb: SupabaseClient, u: string, env: Env = process.env): Promise<{ role: "owner" | "admin" | "member"; pool: number; monthly_cap?: number | null; spent?: number } | null> {
  if (!teamsOn(env)) return null;
  try {
    const t = await teamOf(sb, u); if (!t) return null;
    if (t.role === "owner") return { role: "owner", pool: 0 };
    const [pool, m, spent] = await Promise.all([sb.rpc("studio_balance", { p_user: t.ownerId }), sb.from("studio_team_members").select("monthly_cap").eq("owner_id", t.ownerId).eq("user_id", u).eq("status", "active").maybeSingle(), sb.rpc("studio_team_spent", { p_wallet: t.ownerId, p_user: u, p_since: monthStart() })]);
    return { role: t.role, pool: Number(pool.data ?? 0), monthly_cap: m.data?.monthly_cap ?? null, spent: Number(spent.data ?? 0) };
  } catch { return null; }
}
