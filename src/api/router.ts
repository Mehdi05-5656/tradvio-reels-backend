// The Clone8 API (docs/api/PLAN.md). Two sets of routes:
//
//   /v1/...              the public API, called with an API key ("Authorization: Bearer c8_live_..."). It sits outside
//                        /api/ on purpose: the app's access boundary and write guard only look at /api/, and this
//                        router checks its own credential on every request.
//   /api/studio/dev/...  what the developer portal needs (workspace, keys, usage, webhooks), called by a signed-in
//                        person like any other Studio route.
//
// Switches, all off by default:
//   STUDIO_API_ENABLED            the routes exist (otherwise every one answers 404)
//   STUDIO_API_OPEN               customers may use it (otherwise the owner's account only)
//   STUDIO_API_LIVE_ENDPOINTS     comma-separated endpoints that take live (billed) jobs; none until a runner is wired
//   STUDIO_API_TERMS_VERSION      the version of the API Terms in force, as its date ("2027-01-15"). Unset while the
//                                 terms are a draft: nobody is asked to agree. Set, a workspace must agree once before
//                                 it makes a key or adds funds (docs/api/API_TERMS_DRAFT.md).
//   STUDIO_API_GENERATE_ENABLED   the generation catalogue exists (owner's account only)
//   STUDIO_API_GENERATE_OPEN      customers may use the generation catalogue. Needs a supplier's written consent
//                                 first (docs/api/PLAN.md section 0); do not set it without the owner's yes.
//
// A test key (c8_test_...) never bills: its jobs finish at once with fixed sample results.
import type { Express, Request, Response, NextFunction } from "express";
import type { SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import { adminEmails, isStudioAdmin } from "../studio-admin-auth.js";
import { cleanScopes, hashKey, hasScope, keyUsable, newKey, parseKey, KEY_MODES, type KeyMode } from "./keys.js";
import { ENDPOINTS, endpointById, publicPrices, usdText, usdToMicros, TOPUP_MIN_USD, type Endpoint } from "./pricing.js";
import { ApiError, checkRequest, idempotencyKey, publicJob, requestHash, sampleResult } from "./jobs.js";
import { newWebhookSecret, ROTATION_OVERLAP_MS } from "./webhooks.js";
import { presentJob, registerAdapter } from "./bridge.js";
import { studioCaller } from "./internal.js";
import { PRODUCT_VIDEO, productVideoAdapter, registerProductApi, productOptions, type ProductKit } from "./products.js";
import { usdPerCredit as usdPerCreditFrom } from "./pricing.js";
import { startTopUp, topUpUsd, type StripeCheckout } from "./billing.js";

type Env = Record<string, string | undefined>;
export const apiEnabled = (env: Env = process.env) => env.STUDIO_API_ENABLED === "true";
export const apiOpen = (env: Env = process.env) => apiEnabled(env) && env.STUDIO_API_OPEN === "true";
export const generateEnabled = (env: Env = process.env) => apiEnabled(env) && env.STUDIO_API_GENERATE_ENABLED === "true";
export const generateOpen = (env: Env = process.env) => generateEnabled(env) && apiOpen(env) && env.STUDIO_API_GENERATE_OPEN === "true";
export const liveEndpoints = (env: Env = process.env) => new Set(String(env.STUDIO_API_LIVE_ENDPOINTS ?? "").split(",").map((x) => x.trim()).filter(Boolean));
/** The version of the API Terms in force, or null while they are a draft. */
export const termsVersion = (env: Env = process.env): string | null => apiEnabled(env) && /^[\w.-]{1,40}$/.test(env.STUDIO_API_TERMS_VERSION ?? "") ? String(env.STUDIO_API_TERMS_VERSION) : null;
export const requestsPerMinute = (env: Env = process.env) => { const n = Number(env.STUDIO_API_RPM); return Number.isInteger(n) && n > 0 && n <= 6000 ? n : 60; };

export const V1 = "/v1", DEV = "/api/studio/dev";
const MAX_KEYS = 20, MAX_ENDPOINTS = 10, KEY_ROTATION_OVERLAP_MS = 24 * 3600_000;

export type ApiDeps = {
  env?: Env;
  now?: () => number;
  /** Refuses a link that is not https or does not lead to the public internet. Default: the library's own guard. */
  safeUrl?: (url: string) => Promise<unknown>;
  /** The email of a workspace's owner, for the owner-only gate. Default: Supabase's admin API. */
  ownerEmail?: (sb: SupabaseClient, userId: string) => Promise<string | null>;
  log?: (line: string) => void;
  /** Where the Studio's own routes answer (this same server), and the fetch used to reach them. */
  loopback?: string; studioFetch?: typeof fetch;
  /** Dollars per Studio credit through the API. Default: from the plans' credit value (src/api/pricing.ts). */
  usdPerCredit?: () => Promise<number>;
  /** Fetch for a caller's picture link; and the library's own ways in, swappable in tests (src/api/products.ts). */
  fetch?: typeof fetch; storeImage?: ProductKit["storeImage"]; importVideo?: ProductKit["importVideo"];
  /** Stripe, for card top-ups. Default: made from STRIPE_SECRET_KEY; without one, top-ups answer "not available". */
  stripe?: StripeCheckout | null;
};

const PAUSED = "This account is paused. Nothing was charged. Write to support@clone8.io.";
const SQL_ERRORS: Record<string, [number, string]> = {
  insufficient_funds: [402, "The balance does not cover this job. Add funds and try again."],
  key_spend_cap: [402, "This key has reached its monthly spend cap."],
  workspace_spend_cap: [402, "This workspace has reached its monthly spend cap."],
  idempotency_mismatch: [422, "That Idempotency-Key was already used with a different request."],
  queue_full: [429, "Too many jobs are waiting. Try again shortly."],
  workspace_suspended: [403, PAUSED],
  takeback_too_much: [422, "The balance does not hold that much. Nothing was taken."],
  invalid_expiry: [422, "The end date must be in the future."],
  job_not_found: [404, "There is no job by that id."],
  job_not_cancelable: [409, "Only a job that has not started can be canceled."],
  key_mode_mismatch: [400, "That key cannot be used this way."],
};
function fail(res: Response, e: unknown, log: (l: string) => void) {
  const rid = String(res.getHeader("X-Request-Id") ?? "");
  const send = (status: number, code: string, message: string, extra: Record<string, unknown> = {}) => {
    (res.locals as any).errorCode = code;
    res.status(status).json({ error: { code, message, request_id: rid || undefined, ...extra } });
  };
  if (e instanceof ApiError) return send(e.status, e.code, e.message, e.extra);
  const msg = String((e as any)?.message ?? e);
  for (const [code, [status, message]] of Object.entries(SQL_ERRORS)) {
    if (msg.includes(code)) { if (status === 429) res.setHeader("Retry-After", "30"); return send(status, code, message); }
  }
  log(`[api] error ${rid} ${msg.slice(0, 300)}`);
  return send(500, "server_error", "Something went wrong on our side. Nothing was charged for this request.");
}
async function rpc<T = any>(sb: SupabaseClient, fn: string, args: Record<string, unknown>): Promise<T> {
  const r = await sb.rpc(fn, args);
  if (r.error) throw new Error(String(r.error.message ?? r.error));
  return r.data as T;
}
const publicKey = (k: any) => ({
  id: k.id, name: k.name, mode: k.mode, prefix: k.prefix, scopes: k.scopes,
  spend_cap_usd: k.spend_cap_micros === null || k.spend_cap_micros === undefined ? null : usdText(Number(k.spend_cap_micros)),
  expires_at: k.expires_at ?? null, last_used_at: k.last_used_at ?? null, disabled: !!k.disabled_at, created_at: k.created_at,
});
const publicWorkspace = (w: any) => ({
  id: w.id, name: w.name, status: w.status,
  spend_cap_usd: w.spend_cap_micros === null || w.spend_cap_micros === undefined ? null : usdText(Number(w.spend_cap_micros)),
  // a paused account reads everything and can do nothing that spends or takes money; its owner is told why
  paused_note: w.status === "active" ? null : w.suspended_note ?? null,
  rights_confirmed: !!w.rights_confirmed_at, terms_accepted: !!w.terms_accepted_at, terms_accepted_version: w.terms_version ?? null,
  webhook_secret_set: !!w.webhook_secret, created_at: w.created_at,
});
/** What is left of the money and when the next of it ends, in the shape the API and the console show. */
const publicFunds = (f: any) => ({
  balance_usd: usdText(Number(f?.balance_micros ?? 0)),
  next_expiry: f?.next_expiry_at ? { amount_usd: usdText(Number(f.next_expiry_micros ?? 0)), at: new Date(f.next_expiry_at).toISOString() } : null,
});
/** A dollar amount from a request ("25", 25, "12.50"), in micro-dollars; null clears it. */
function capMicros(v: unknown, field: string): number | null {
  if (v === null || v === "") return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0 || n > 1_000_000) throw new ApiError(422, "invalid_input", `${field} must be a dollar amount from 0 to 1,000,000, or null for none`);
  return usdToMicros(n);
}
const catalogueFor = (env: Env, isOwner: boolean): Endpoint[] => ENDPOINTS.filter((e) => e.catalogue === "create" || (generateEnabled(env) && (isOwner || generateOpen(env))));

export function registerApi(app: Express, sbFn: () => SupabaseClient, deps: ApiDeps = {}) {
  const env = deps.env ?? process.env;
  if (!apiEnabled(env)) return;
  const now = deps.now ?? Date.now;
  const log = deps.log ?? ((l: string) => console.log(l));
  const safeUrl = deps.safeUrl ?? (async (url: string) => (await import("../studio-library.js")).safeTarget(url));
  const ownerEmail = deps.ownerEmail ?? (async (sb: SupabaseClient, userId: string) => {
    const r = await sb.auth.admin.getUserById(userId);
    return r.error || !r.data?.user?.email_confirmed_at ? null : String(r.data.user.email ?? "").toLowerCase() || null;
  });
  const ownerCache = new Map<string, { ok: boolean; at: number }>();
  /** Whether a workspace belongs to the owner's own account (the only one let in before the API opens). */
  async function ownedByOwner(sb: SupabaseClient, userId: string): Promise<boolean> {
    const hit = ownerCache.get(userId);
    if (hit && now() - hit.at < 10 * 60_000) return hit.ok;
    const email = await ownerEmail(sb, userId).catch(() => null);
    const ok = !!email && adminEmails(env).includes(email);
    ownerCache.set(userId, { ok, at: now() });
    return ok;
  }
  const h = (fn: (req: Request, res: Response) => Promise<unknown>) => (req: Request, res: Response) => { fn(req, res).catch((e) => fail(res, e, log)); };

  // -------------------------------------------------------------------------------------------------
  // /v1: the public API
  // -------------------------------------------------------------------------------------------------
  type Ctx = { key: any; workspace: any; owner: boolean };
  const ctx = (res: Response) => (res.locals as any).api as Ctx;

  app.use(V1, (req: Request, res: Response, next: NextFunction) => {
    const started = now(), rid = `req_${randomUUID().replace(/-/g, "")}`;
    res.setHeader("X-Request-Id", rid);
    res.setHeader("Cache-Control", "no-store");
    (async () => {
      const sb = sbFn();
      const parsed = parseKey(req.header("authorization"));
      if (!parsed) throw new ApiError(401, "invalid_api_key", "Send your API key as: Authorization: Bearer c8_live_...");
      const k = await sb.from("api_keys").select("*, workspace:api_workspaces(*)").eq("secret_hash", hashKey(parsed.key)).maybeSingle();
      if (k.error) throw k.error;
      if (!k.data || !k.data.workspace) throw new ApiError(401, "invalid_api_key", "That API key is not recognised.");
      const usable = keyUsable(k.data as any, now());
      if ("code" in usable) throw new ApiError(401, usable.code, "That API key can no longer be used.");
      const workspace = k.data.workspace as any;
      if (workspace.status !== "active") throw new ApiError(403, "workspace_suspended", PAUSED);
      const owner = await ownedByOwner(sb, workspace.owner_user_id);
      if (!apiOpen(env) && !owner) throw new ApiError(403, "api_not_open", "The Clone8 API is not open yet.");
      (res.locals as any).api = { key: k.data, workspace, owner } as Ctx;
      // the request is logged when it ends, whatever its outcome
      res.on("finish", () => {
        void sb.from("api_requests").insert({
          workspace_id: workspace.id, key_id: k.data!.id, request_id: rid, method: req.method,
          route: String(req.route?.path ?? `${req.baseUrl}${req.path}`).slice(0, 200), status: res.statusCode, latency_ms: Math.max(0, now() - started),
          job_id: (res.locals as any).jobId ?? null, error_code: (res.locals as any).errorCode ?? null,
        }).then(() => undefined, () => undefined);
      });
      const rate = await rpc<any>(sb, "api_rate_hit", { p_key: k.data.id, p_limit: requestsPerMinute(env), p_window_seconds: 60 });
      res.setHeader("RateLimit-Limit", String(rate.limit)); res.setHeader("RateLimit-Remaining", String(rate.remaining)); res.setHeader("RateLimit-Reset", String(rate.reset_seconds));
      if (!rate.allowed) { res.setHeader("Retry-After", String(rate.reset_seconds)); throw new ApiError(429, "rate_limited", "Too many requests. Slow down and try again."); }
      void sb.from("api_keys").update({ last_used_at: new Date(now()).toISOString() }).eq("id", k.data.id).then(() => undefined, () => undefined);
      next();
    })().catch((e) => fail(res, e, log));
  });

  app.get(`${V1}/me`, h(async (_req, res) => {
    const { key, workspace } = ctx(res), sb = sbFn();
    const [funds, capacity, spent] = await Promise.all([
      rpc<any>(sb, "api_funds", { p_workspace: workspace.id }), rpc<any>(sb, "api_capacity", { p_workspace: workspace.id }),
      rpc<number>(sb, "api_spent_this_month", { p_workspace: workspace.id, p_key: null }),
    ]);
    res.json({
      workspace: { id: workspace.id, name: workspace.name }, key: publicKey(key),
      ...publicFunds(funds), spent_this_month_usd: usdText(Number(spent)),
      jobs_at_once: { limit: capacity.limit, running: capacity.running, waiting: capacity.queued },
      requests_per_minute: requestsPerMinute(env),
    });
  }));

  app.get(`${V1}/catalog`, h(async (_req, res) => {
    const { owner } = ctx(res), live = liveEndpoints(env);
    res.json({ endpoints: catalogueFor(env, owner).map((e) => ({ id: e.id, catalogue: e.catalogue, title: e.title, summary: e.summary, scope: e.scope, takes_live_jobs: live.has(e.id), prices: publicPrices(e) })), currency: "USD", prices_are_provisional: true });
  }));

  /** The endpoint a request names, as this caller may use it: 404 when it does not exist for them, 403 without the scope. */
  function allowed(res: Response, endpointId: unknown): Endpoint {
    const { key, owner } = ctx(res);
    const e = typeof endpointId === "string" ? endpointById(endpointId) : null;
    if (!e || !catalogueFor(env, owner).some((x) => x.id === e.id)) throw new ApiError(404, "unknown_endpoint", "There is no endpoint by that name. GET /v1/catalog lists them.");
    if (!hasScope(key, e.scope)) throw new ApiError(403, "missing_scope", `This key lacks the "${e.scope}" scope.`);
    return e;
  }

  app.post(`${V1}/quote`, h(async (req, res) => {
    allowed(res, req.body?.endpoint);
    const c = checkRequest(req.body?.endpoint, req.body?.input);
    res.json({ endpoint: c.endpoint.id, quote_usd: c.quote.amount_usd, lines: c.quote.lines.map(({ amount_micros: _m, ...l }) => l), provisional: c.quote.provisional, note: "A job is never charged more than its quote." });
  }));

  app.post(`${V1}/jobs`, h(async (req, res) => {
    const { key, workspace } = ctx(res), sb = sbFn();
    const endpoint = allowed(res, req.body?.endpoint);
    const c = checkRequest(endpoint.id, req.body?.input);
    let webhook: string | null = null;
    if (req.body?.webhook_url !== undefined && req.body?.webhook_url !== null) {
      const raw = String(req.body.webhook_url);
      try { if (raw.length > 2000) throw new Error("long"); await safeUrl(raw); webhook = new URL(raw).toString(); }
      catch { throw new ApiError(422, "invalid_webhook_url", "webhook_url must be an https address on the public internet, without a password."); }
    }
    const idem = idempotencyKey(req.header("idempotency-key"));
    const mode = key.mode as KeyMode;
    if (mode === "live" && !liveEndpoints(env).has(endpoint.id)) throw new ApiError(503, "endpoint_not_open", "This endpoint does not take live jobs yet. A test key returns a sample result. Nothing was charged.");
    const made = await rpc<{ job: any; replayed: boolean }>(sb, "api_create_job", {
      p_workspace: workspace.id, p_key: key.id, p_mode: mode, p_endpoint: endpoint.id, p_request: c.input, p_quote_micros: c.quote.amount_micros,
      p_idempotency_key: idem, p_request_hash: requestHash(endpoint.id, c.input, webhook), p_webhook_url: webhook,
    });
    let job = made.job;
    (res.locals as any).jobId = job.id;
    if (made.replayed) { res.setHeader("Idempotent-Replayed", "true"); return res.status(200).json({ job: publicJob(job) }); }
    if (mode === "test") {
      // a test job finishes at once with a fixed sample; the webhooks fire as they would for a real one
      const s = sampleResult(endpoint.id, c.input, env.STUDIO_API_SAMPLE_BASE || undefined);
      await rpc(sb, "api_start_job", { p_job: job.id, p_studio_job: null });
      job = await rpc<any>(sb, "api_settle_job", { p_job: job.id, p_status: "done", p_charged_micros: 0, p_result: s.result, p_units: s.units, p_error_code: null, p_error_message: null });
    }
    log(`[api] job ${JSON.stringify({ workspace: workspace.id, endpoint: endpoint.id, mode, job: job.id, quote_usd: c.quote.amount_usd })}`);
    res.status(201).json({ job: publicJob(job) });
  }));

  app.get(`${V1}/jobs`, h(async (req, res) => {
    const { workspace } = ctx(res);
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 20));
    let q = sbFn().from("api_jobs").select("*").eq("workspace_id", workspace.id).order("created_at", { ascending: false }).limit(limit);
    if (typeof req.query.status === "string" && /^[a-z]+$/.test(req.query.status)) q = q.eq("status", req.query.status);
    if (typeof req.query.before === "string" && !Number.isNaN(Date.parse(req.query.before))) q = q.lt("created_at", new Date(req.query.before).toISOString());
    const r = await q;
    if (r.error) throw r.error;
    res.json({ jobs: (r.data ?? []).map(publicJob) });
  }));

  const jobOf = async (res: Response, id: string) => {
    if (!/^[a-f0-9-]{36}$/.test(id)) throw new ApiError(404, "job_not_found", "There is no job by that id.");
    const r = await sbFn().from("api_jobs").select("*").eq("id", id).eq("workspace_id", ctx(res).workspace.id).maybeSingle();
    if (r.error) throw r.error;
    if (!r.data) throw new ApiError(404, "job_not_found", "There is no job by that id.");
    (res.locals as any).jobId = r.data.id;
    return r.data;
  };
  app.get(`${V1}/jobs/:id`, h(async (req, res) => { res.json({ job: await presentJob(sbFn(), await jobOf(res, req.params.id), { now }) }); }));
  app.post(`${V1}/jobs/:id/cancel`, h(async (req, res) => {
    const j = await jobOf(res, req.params.id);
    res.json({ job: publicJob(await rpc<any>(sbFn(), "api_cancel_job", { p_workspace: j.workspace_id, p_job: j.id })) });
  }));
  // product videos (src/api/products.ts): the Product Ads and TikTok Shop Studio features, through the Studio's own routes
  let rate: Promise<number> | null = null;
  const kit: ProductKit = {
    sbFn, env, now, log, h, ctx, rpc, safeUrl, fetch: deps.fetch, storeImage: deps.storeImage, importVideo: deps.importVideo,
    studio: (userId) => studioCaller(userId, { env, base: deps.loopback, fetch: deps.studioFetch }),
    usdPerCredit: deps.usdPerCredit ?? (() => (rate ??= Promise.all([import("../studio.js"), import("../studio-pricing.js")]).then(([st, pr]) => usdPerCreditFrom(pr.creditValueFloor(st.PLANS))).catch((e) => { rate = null; throw e; }))),
    liveEndpoints: () => liveEndpoints(env),
  };
  registerProductApi(app, kit);
  registerAdapter(PRODUCT_VIDEO, productVideoAdapter(kit));

  app.use(V1, (_req, res) => fail(res, new ApiError(404, "not_found", "There is no such route. See the docs at dev.clone8.io."), log));

  // -------------------------------------------------------------------------------------------------
  // /api/studio/dev: the developer portal's own routes (a signed-in person)
  // -------------------------------------------------------------------------------------------------
  const userOf = (req: Request) => { const u = (req.auth as any)?.user_id; if (typeof u !== "string") throw new ApiError(401, "unauthorized", "Sign in first."); return u as string; };
  /** The signed-in person, let in only if the API is open or they are the owner. */
  async function devUser(req: Request): Promise<{ user: string; owner: boolean }> {
    const user = userOf(req), owner = await isStudioAdmin(req, sbFn(), env).catch(() => false);
    if (!apiOpen(env) && !owner) throw new ApiError(403, "api_not_open", "The Clone8 API is not open yet.");
    return { user, owner };
  }
  async function workspaceOf(user: string, create: boolean): Promise<any> {
    const sb = sbFn();
    const r = await sb.from("api_workspaces").select("*").eq("owner_user_id", user).maybeSingle();
    if (r.error) throw r.error;
    if (r.data || !create) return r.data;
    const made = await sb.from("api_workspaces").upsert({ owner_user_id: user }, { onConflict: "owner_user_id", ignoreDuplicates: false }).select("*").single();
    if (made.error) throw made.error;
    return made.data;
  }
  /** Refused for a paused account: anything that makes a key or takes money. Reading stays open. */
  const notPaused = (w: any) => { if (w.status !== "active") throw new ApiError(403, "workspace_suspended", PAUSED); };
  /** Once the API Terms are in force, a workspace agrees to them once before it makes a key or adds funds. */
  const agreed = (w: any) => { if (termsVersion(env) && !w.terms_accepted_at) throw new ApiError(403, "terms_required", "Agree to the Clone8 API Terms first. Open the console at dev.clone8.io."); };
  const mine = async (req: Request) => { const who = await devUser(req); const w = await workspaceOf(who.user, false); if (!w) throw new ApiError(404, "no_workspace", "Open the developer page once to create your workspace."); return { ...who, w }; };

  app.get(`${DEV}/workspace`, h(async (req, res) => {
    const { user, owner } = await devUser(req), sb = sbFn();
    const w = await workspaceOf(user, true);
    const [funds, capacity, spent, keys] = await Promise.all([
      rpc<any>(sb, "api_funds", { p_workspace: w.id }), rpc<any>(sb, "api_capacity", { p_workspace: w.id }),
      rpc<number>(sb, "api_spent_this_month", { p_workspace: w.id, p_key: null }),
      sb.from("api_keys").select("*").eq("workspace_id", w.id).is("revoked_at", null).order("created_at", { ascending: false }),
    ]);
    if (keys.error) throw keys.error;
    res.json({
      workspace: publicWorkspace(w), ...publicFunds(funds), spent_this_month_usd: usdText(Number(spent)),
      // owner: Clone8's own account, which also sees every API account (the console's Accounts page)
      owner, terms: { version: termsVersion(env), required: !!termsVersion(env) && !w.terms_accepted_at },
      jobs_at_once: { limit: capacity.limit, running: capacity.running, waiting: capacity.queued }, added_28d_usd: usdText(Number(capacity.added_28d_micros)),
      keys: (keys.data ?? []).map(publicKey), open: apiOpen(env), top_up: { min_usd: TOPUP_MIN_USD, max_usd: 5000, available: !!env.STRIPE_SECRET_KEY || !!deps.stripe },
      catalogue: catalogueFor(env, owner).map((e) => ({ id: e.id, catalogue: e.catalogue, title: e.title, summary: e.summary, takes_live_jobs: liveEndpoints(env).has(e.id), prices: publicPrices(e) })),
    });
  }));

  app.patch(`${DEV}/workspace`, h(async (req, res) => {
    const { w } = await mine(req), b = req.body ?? {}, set: Record<string, unknown> = {};
    if (b.name !== undefined) { const n = String(b.name).trim(); if (!n || n.length > 80) throw new ApiError(422, "invalid_input", "name must be 1 to 80 characters"); set.name = n; }
    if (b.spend_cap_usd !== undefined) set.spend_cap_micros = capMicros(b.spend_cap_usd, "spend_cap_usd");
    if (b.rights_confirmed === true && !w.rights_confirmed_at) set.rights_confirmed_at = new Date(now()).toISOString();
    // agreeing is recorded once, with the version agreed to and who did it; while the terms are a draft there is nothing to agree to
    if (b.terms_accepted === true && !w.terms_accepted_at && termsVersion(env)) { set.terms_accepted_at = new Date(now()).toISOString(); set.terms_version = termsVersion(env); set.terms_accepted_by = userOf(req); }
    if (!Object.keys(set).length) return res.json({ workspace: publicWorkspace(w) });
    const r = await sbFn().from("api_workspaces").update({ ...set, updated_at: new Date(now()).toISOString() }).eq("id", w.id).select("*").single();
    if (r.error) throw r.error;
    res.json({ workspace: publicWorkspace(r.data) });
  }));

  app.post(`${DEV}/keys`, h(async (req, res) => {
    const { user, w } = await mine(req), sb = sbFn(), b = req.body ?? {};
    notPaused(w); agreed(w);
    const name = String(b.name ?? "").trim();
    if (!name || name.length > 80) throw new ApiError(422, "invalid_input", "name must be 1 to 80 characters");
    const mode = b.mode as KeyMode;
    if (!KEY_MODES.includes(mode)) throw new ApiError(422, "invalid_input", "mode must be live or test");
    const scopes = cleanScopes(b.scopes);
    if (!scopes) throw new ApiError(422, "invalid_input", "scopes has a scope we do not know");
    let expires: string | null = null;
    if (b.expires_at !== undefined && b.expires_at !== null) { const t = Date.parse(String(b.expires_at)); if (Number.isNaN(t) || t <= now()) throw new ApiError(422, "invalid_input", "expires_at must be a date in the future"); expires = new Date(t).toISOString(); }
    const count = await sb.from("api_keys").select("id", { count: "exact", head: true }).eq("workspace_id", w.id).is("revoked_at", null);
    if (count.error) throw count.error;
    if ((count.count ?? 0) >= MAX_KEYS) throw new ApiError(409, "too_many_keys", `A workspace can hold ${MAX_KEYS} keys. Delete one first.`);
    const k = newKey(mode);
    const r = await sb.from("api_keys").insert({ workspace_id: w.id, name, mode, prefix: k.prefix, secret_hash: k.hash, scopes, spend_cap_micros: b.spend_cap_usd === undefined ? null : capMicros(b.spend_cap_usd, "spend_cap_usd"), expires_at: expires, created_by: user }).select("*").single();
    if (r.error) throw r.error;
    log(`[api] key made ${JSON.stringify({ workspace: w.id, key: r.data.id, mode })}`);
    // the only time the key itself leaves the server
    res.status(201).json({ key: publicKey(r.data), secret: k.key, note: "Copy this key now. It is not shown again." });
  }));

  const keyOf = async (req: Request) => {
    const { user, w } = await mine(req);
    if (!/^[a-f0-9-]{36}$/.test(req.params.id)) throw new ApiError(404, "key_not_found", "There is no key by that id.");
    const r = await sbFn().from("api_keys").select("*").eq("id", req.params.id).eq("workspace_id", w.id).is("revoked_at", null).maybeSingle();
    if (r.error) throw r.error;
    if (!r.data) throw new ApiError(404, "key_not_found", "There is no key by that id.");
    return { user, w, k: r.data as any };
  };
  app.patch(`${DEV}/keys/:id`, h(async (req, res) => {
    const { k } = await keyOf(req), b = req.body ?? {}, set: Record<string, unknown> = {};
    if (b.name !== undefined) { const n = String(b.name).trim(); if (!n || n.length > 80) throw new ApiError(422, "invalid_input", "name must be 1 to 80 characters"); set.name = n; }
    if (b.spend_cap_usd !== undefined) set.spend_cap_micros = capMicros(b.spend_cap_usd, "spend_cap_usd");
    if (b.disabled !== undefined) set.disabled_at = b.disabled === true ? new Date(now()).toISOString() : null;
    if (b.scopes !== undefined) { const s = cleanScopes(b.scopes); if (!s) throw new ApiError(422, "invalid_input", "scopes has a scope we do not know"); set.scopes = s; }
    if (!Object.keys(set).length) return res.json({ key: publicKey(k) });
    const r = await sbFn().from("api_keys").update(set).eq("id", k.id).select("*").single();
    if (r.error) throw r.error;
    res.json({ key: publicKey(r.data) });
  }));
  app.delete(`${DEV}/keys/:id`, h(async (req, res) => {
    const { k } = await keyOf(req);
    const r = await sbFn().from("api_keys").update({ revoked_at: new Date(now()).toISOString() }).eq("id", k.id);
    if (r.error) throw r.error;
    res.json({ ok: true });
  }));
  // A new key with the same settings; the old one keeps working for 24 hours so nothing breaks while it is swapped.
  app.post(`${DEV}/keys/:id/rotate`, h(async (req, res) => {
    const { user, k, w } = await keyOf(req), sb = sbFn();
    notPaused(w);
    const fresh = newKey(k.mode);
    const made = await sb.from("api_keys").insert({ workspace_id: k.workspace_id, name: k.name, mode: k.mode, prefix: fresh.prefix, secret_hash: fresh.hash, scopes: k.scopes, spend_cap_micros: k.spend_cap_micros, expires_at: k.expires_at, created_by: user }).select("*").single();
    if (made.error) throw made.error;
    const until = new Date(now() + KEY_ROTATION_OVERLAP_MS).toISOString();
    const old = await sb.from("api_keys").update({ name: `${String(k.name).slice(0, 60)} (replaced)`, expires_at: k.expires_at && Date.parse(k.expires_at) < Date.parse(until) ? k.expires_at : until }).eq("id", k.id);
    if (old.error) throw old.error;
    res.status(201).json({ key: publicKey(made.data), secret: fresh.key, old_key_works_until: until, note: "Copy this key now. It is not shown again." });
  }));

  app.get(`${DEV}/jobs`, h(async (req, res) => {
    const { w } = await mine(req);
    const r = await sbFn().from("api_jobs").select("*").eq("workspace_id", w.id).order("created_at", { ascending: false }).limit(Math.min(200, Math.max(1, Number(req.query.limit) || 50)));
    if (r.error) throw r.error;
    res.json({ jobs: (r.data ?? []).map((j: any) => ({ ...publicJob(j), key_id: j.key_id })) });
  }));
  // one job with fresh download links (the list above carries none)
  app.get(`${DEV}/jobs/:id`, h(async (req, res) => {
    const { w } = await mine(req);
    if (!/^[a-f0-9-]{36}$/.test(req.params.id)) throw new ApiError(404, "job_not_found", "There is no job by that id.");
    const r = await sbFn().from("api_jobs").select("*").eq("id", req.params.id).eq("workspace_id", w.id).maybeSingle();
    if (r.error) throw r.error;
    if (!r.data) throw new ApiError(404, "job_not_found", "There is no job by that id.");
    res.json({ job: { ...(await presentJob(sbFn(), r.data, { now })), key_id: (r.data as any).key_id } });
  }));
  // Money in and out, newest first: funds added, a job's hold, what came back when it cost less or failed.
  app.get(`${DEV}/ledger`, h(async (req, res) => {
    const { w } = await mine(req), sb = sbFn();
    const [rows, balance] = await Promise.all([
      sb.from("api_ledger").select("id,delta_micros,reason,job_id,key_id,note,expires_at,created_at").eq("workspace_id", w.id).order("created_at", { ascending: false }).order("id", { ascending: false }).limit(Math.min(500, Math.max(1, Number(req.query.limit) || 100))),
      rpc<any>(sb, "api_funds", { p_workspace: w.id }),
    ]);
    if (rows.error) throw rows.error;
    res.json({ ...publicFunds(balance), entries: ((rows.data ?? []) as any[]).map((e) => ({ id: e.id, reason: e.reason, amount_usd: usdText(Math.abs(Number(e.delta_micros))), direction: Number(e.delta_micros) >= 0 ? "in" : "out", job_id: e.job_id ?? null, key_id: e.key_id ?? null, expires_at: Number(e.delta_micros) > 0 && e.expires_at ? e.expires_at : null, note: e.reason === "grant" || e.reason === "adjust" ? e.note ?? null : null, created_at: e.created_at })) });
  }));
  // What a product video can be made from (templates with their example films, presenters, prices), for the console's pages.
  app.get(`${DEV}/product-videos/options`, h(async (req, res) => { const { user } = await devUser(req); res.json(await productOptions(kit, user)); }));
  app.get(`${DEV}/requests`, h(async (req, res) => {
    const { w } = await mine(req);
    const r = await sbFn().from("api_requests").select("request_id,key_id,method,route,status,latency_ms,job_id,error_code,created_at").eq("workspace_id", w.id).order("created_at", { ascending: false }).limit(Math.min(500, Math.max(1, Number(req.query.limit) || 100)));
    if (r.error) throw r.error;
    res.json({ requests: r.data ?? [] });
  }));
  // Spend and job counts by day, endpoint and key (live jobs only; a test job costs nothing).
  app.get(`${DEV}/usage`, h(async (req, res) => {
    const { w } = await mine(req);
    const days = Math.min(90, Math.max(1, Number(req.query.days) || 30));
    const since = new Date(now() - days * 86400_000).toISOString();
    const r = await sbFn().from("api_jobs").select("endpoint,key_id,status,charged_micros,created_at").eq("workspace_id", w.id).eq("mode", "live").gte("created_at", since).order("created_at", { ascending: true }).limit(20000);
    if (r.error) throw r.error;
    res.json(usageOf((r.data ?? []) as any[], days));
  }));

  app.get(`${DEV}/webhooks`, h(async (req, res) => {
    const { w } = await mine(req), sb = sbFn();
    const [eps, recent] = await Promise.all([
      sb.from("api_webhook_endpoints").select("id,url,events,created_at").eq("workspace_id", w.id).is("disabled_at", null).order("created_at", { ascending: true }),
      sb.from("api_webhook_deliveries").select("id,job_id,url,event,status,attempts,last_status,last_error,next_attempt_at,delivered_at,created_at").eq("workspace_id", w.id).order("created_at", { ascending: false }).limit(50),
    ]);
    if (eps.error) throw eps.error; if (recent.error) throw recent.error;
    res.json({ endpoints: eps.data ?? [], deliveries: recent.data ?? [], secret_set: !!w.webhook_secret });
  }));
  app.post(`${DEV}/webhooks/endpoints`, h(async (req, res) => {
    const { w } = await mine(req), sb = sbFn(), raw = String(req.body?.url ?? "");
    try { if (!raw || raw.length > 2000) throw new Error("bad"); await safeUrl(raw); } catch { throw new ApiError(422, "invalid_webhook_url", "url must be an https address on the public internet, without a password."); }
    const count = await sb.from("api_webhook_endpoints").select("id", { count: "exact", head: true }).eq("workspace_id", w.id).is("disabled_at", null);
    if (count.error) throw count.error;
    if ((count.count ?? 0) >= MAX_ENDPOINTS) throw new ApiError(409, "too_many_endpoints", `A workspace can hold ${MAX_ENDPOINTS} webhook addresses.`);
    const r = await sb.from("api_webhook_endpoints").insert({ workspace_id: w.id, url: new URL(raw).toString() }).select("id,url,events,created_at").single();
    if (r.error) throw r.error;
    res.status(201).json({ endpoint: r.data });
  }));
  app.delete(`${DEV}/webhooks/endpoints/:id`, h(async (req, res) => {
    const { w } = await mine(req);
    if (!/^[a-f0-9-]{36}$/.test(req.params.id)) throw new ApiError(404, "not_found", "There is no webhook address by that id.");
    const r = await sbFn().from("api_webhook_endpoints").update({ disabled_at: new Date(now()).toISOString() }).eq("id", req.params.id).eq("workspace_id", w.id);
    if (r.error) throw r.error;
    res.json({ ok: true });
  }));
  // The signing secret: made on first ask, shown to its owner; a rotation keeps the old one signing for 24 hours.
  app.post(`${DEV}/webhooks/secret`, h(async (req, res) => {
    const { w } = await mine(req), sb = sbFn();
    const rotate = req.body?.rotate === true;
    if (w.webhook_secret && !rotate) return res.json({ secret: w.webhook_secret });
    const secret = newWebhookSecret();
    const set: Record<string, unknown> = { webhook_secret: secret, updated_at: new Date(now()).toISOString() };
    if (w.webhook_secret) { set.webhook_secret_prev = w.webhook_secret; set.webhook_secret_prev_until = new Date(now() + ROTATION_OVERLAP_MS).toISOString(); }
    const r = await sb.from("api_workspaces").update(set).eq("id", w.id);
    if (r.error) throw r.error;
    res.status(rotate ? 201 : 200).json({ secret, ...(w.webhook_secret ? { old_secret_signs_until: set.webhook_secret_prev_until } : {}) });
  }));

  // A card top-up: a Stripe Checkout page for a whole-dollar amount. The balance grows when Stripe's webhook says it was
  // paid (src/api/billing.ts applyApiTopUp, called from the Studio's webhook handler).
  let stripeClient: StripeCheckout | null | undefined = deps.stripe;
  const stripe = async (): Promise<StripeCheckout | null> => {
    if (stripeClient === undefined) stripeClient = env.STRIPE_SECRET_KEY ? (new (await import("stripe")).default(env.STRIPE_SECRET_KEY) as unknown as StripeCheckout) : null;
    return stripeClient;
  };
  app.post(`${DEV}/topup`, h(async (req, res) => {
    const { user, w } = await mine(req), sb = sbFn();
    notPaused(w); agreed(w);
    const usd = topUpUsd(req.body?.usd);
    if (usd === null) throw new ApiError(422, "invalid_amount", `A top-up is a whole number of dollars from $${TOPUP_MIN_USD} to $5,000.`);
    const st = await stripe();
    if (!st) throw new ApiError(503, "billing_unavailable", "Card top-ups are not switched on yet.");
    const cust = await sb.from("studio_customers").select("stripe_customer_id").eq("user_id", user).maybeSingle();
    const email = typeof (req.auth as any)?.email === "string" ? (req.auth as any).email : null;
    const session = await startTopUp(st, { workspace: w.id, user, usd, customer: cust.error ? null : cust.data?.stripe_customer_id ?? null, email, returnUrl: `${(env.DASHBOARD_URL || "https://app.clone8.io").replace(/\/+$/, "")}/` });
    log(`[api] top-up checkout ${JSON.stringify({ workspace: w.id, usd, session: session.id })}`);
    res.json({ url: session.url, usd });
  }));

  // Money added by hand, for the owner-only stage (card top-ups come with the public opening). The owner only, always.
  app.post(`${DEV}/grant`, h(async (req, res) => {
    const { owner, w } = await mine(req);
    if (!owner) throw new ApiError(403, "forbidden", "Only Clone8 can add funds this way.");
    const usd = Number(req.body?.usd);
    if (!Number.isFinite(usd) || usd <= 0 || usd > 1000) throw new ApiError(422, "invalid_input", "usd must be from 0.01 to 1000");
    const out = await rpc<any>(sbFn(), "api_grant", { p_workspace: w.id, p_micros: usdToMicros(usd), p_reason: "grant", p_ref: `manual:${randomUUID()}`, p_note: String(req.body?.note ?? "added by hand").slice(0, 200) });
    log(`[api] grant ${JSON.stringify({ workspace: w.id, usd })}`);
    res.status(201).json({ granted: out.granted, balance_usd: usdText(Number(out.balance_micros)) });
  }));

  // -------------------------------------------------------------------------------------------------
  // Clone8's own view of every API account (the console's Accounts page). The owner only, always.
  //   pause / resume an account (the API Terms, 13), and correct a balance by hand (a refund made in Stripe, a mistake).
  // -------------------------------------------------------------------------------------------------
  const ownerOnly = async (req: Request) => { const who = await devUser(req); if (!who.owner) throw new ApiError(403, "forbidden", "Only Clone8 can do this."); return who; };
  const anyWorkspace = async (id: string) => {
    if (!/^[a-f0-9-]{36}$/.test(id)) throw new ApiError(404, "not_found", "There is no account by that id.");
    const r = await sbFn().from("api_workspaces").select("*").eq("id", id).maybeSingle();
    if (r.error) throw r.error;
    if (!r.data) throw new ApiError(404, "not_found", "There is no account by that id.");
    return r.data as any;
  };
  const account = async (sb: SupabaseClient, w: any) => {
    const [funds, capacity, email] = await Promise.all([rpc<any>(sb, "api_funds", { p_workspace: w.id }), rpc<any>(sb, "api_capacity", { p_workspace: w.id }), ownerEmail(sb, w.owner_user_id).catch(() => null)]);
    return {
      id: w.id, name: w.name, email, status: w.status, paused_note: w.suspended_note ?? null, paused_at: w.suspended_at ?? null,
      ...publicFunds(funds), added_28d_usd: usdText(Number(capacity.added_28d_micros)), jobs_running: capacity.running, jobs_waiting: capacity.queued,
      terms_accepted_at: w.terms_accepted_at ?? null, terms_accepted_version: w.terms_version ?? null, created_at: w.created_at,
    };
  };
  app.get(`${DEV}/admin/accounts`, h(async (req, res) => {
    await ownerOnly(req);
    const sb = sbFn();
    const r = await sb.from("api_workspaces").select("*").order("created_at", { ascending: false }).limit(200);
    if (r.error) throw r.error;
    res.json({ accounts: await Promise.all(((r.data ?? []) as any[]).map((w) => account(sb, w))) });
  }));
  app.post(`${DEV}/admin/accounts/:id/status`, h(async (req, res) => {
    const { user } = await ownerOnly(req), sb = sbFn(), w = await anyWorkspace(req.params.id);
    const status = req.body?.status, note = String(req.body?.note ?? "").trim();
    if (status !== "active" && status !== "suspended") throw new ApiError(422, "invalid_input", "status must be active or suspended");
    // the note is what the account's owner reads in the console, so a pause always says why (the API Terms, 13.1)
    if (status === "suspended" && (note.length < 3 || note.length > 300)) throw new ApiError(422, "invalid_input", "Say why in a few words (3 to 300 characters). The account's owner reads it.");
    const out = await rpc<any>(sb, "api_set_status", { p_workspace: w.id, p_status: status, p_note: status === "suspended" ? note : null });
    log(`[api] account ${status === "suspended" ? "paused" : "resumed"} ${JSON.stringify({ workspace: w.id, by: user, stopped: out.stopped })}`);
    res.json({ account: await account(sb, await anyWorkspace(w.id)), stopped: Number(out.stopped ?? 0) });
  }));
  // usd above zero adds a gift (it lasts 12 months like any funds); below zero takes money out, refused when the
  // balance does not hold it. Each call is one line in the account's ledger, with the note its owner reads.
  app.post(`${DEV}/admin/accounts/:id/adjust`, h(async (req, res) => {
    const { user } = await ownerOnly(req), sb = sbFn(), w = await anyWorkspace(req.params.id);
    const usd = Number(req.body?.usd), note = String(req.body?.note ?? "").trim();
    if (!Number.isFinite(usd) || usd === 0 || Math.abs(usd) > 5000 || Math.round(usd * 100) !== usd * 100) throw new ApiError(422, "invalid_input", "usd must be a dollar amount to the cent, from -5000 to 5000, and not zero");
    if (note.length < 3 || note.length > 200) throw new ApiError(422, "invalid_input", "Say what this is for in a few words (3 to 200 characters). The account's owner reads it.");
    const ref = `manual:${randomUUID()}`;
    if (usd > 0) await rpc<any>(sb, "api_grant", { p_workspace: w.id, p_micros: usdToMicros(usd), p_reason: "grant", p_ref: ref, p_note: note, p_payment: null, p_expires: null });
    else await rpc<any>(sb, "api_take_back", { p_workspace: w.id, p_ref: ref, p_total_micros: usdToMicros(-usd), p_note: note, p_strict: true });
    log(`[api] account balance corrected ${JSON.stringify({ workspace: w.id, by: user, usd })}`);
    res.status(201).json({ account: await account(sb, w) });
  }));
}

/** Usage numbers for the portal: totals, and the same split by day, by endpoint and by key. */
export function usageOf(rows: Array<{ endpoint: string; key_id: string | null; status: string; charged_micros: number | null; created_at: string }>, days: number) {
  type Agg = { jobs: number; done: number; failed: number; spend_micros: number };
  const blank = (): Agg => ({ jobs: 0, done: 0, failed: 0, spend_micros: 0 });
  const add = (a: Agg, r: (typeof rows)[number]) => { a.jobs++; if (r.status === "done") a.done++; if (r.status === "failed") a.failed++; a.spend_micros += Number(r.charged_micros ?? 0); };
  const total = blank(), byDay = new Map<string, Agg>(), byEndpoint = new Map<string, Agg>(), byKey = new Map<string, Agg>();
  const bump = (m: Map<string, Agg>, k: string, r: (typeof rows)[number]) => { let a = m.get(k); if (!a) m.set(k, (a = blank())); add(a, r); };
  for (const r of rows) { add(total, r); bump(byDay, r.created_at.slice(0, 10), r); bump(byEndpoint, r.endpoint, r); bump(byKey, r.key_id ?? "deleted", r); }
  const out = (a: Agg) => ({ jobs: a.jobs, done: a.done, failed: a.failed, spend_usd: usdText(a.spend_micros) });
  const list = (m: Map<string, Agg>, name: string) => [...m.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, a]) => ({ [name]: k, ...out(a) }));
  return { days, total: out(total), by_day: list(byDay, "day"), by_endpoint: list(byEndpoint, "endpoint"), by_key: list(byKey, "key_id") };
}
