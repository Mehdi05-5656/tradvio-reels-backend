// WO-A: Auth middleware for the Tradvio Reels backend.
// Supports two auth modes simultaneously:
//   - Legacy admin: x-app-secret header == process.env.APP_WRITE_SECRET
//   - End user:    Authorization: Bearer <supabase-jwt>, verified via JWKS
//
// Attaches:
//   req.auth = null | { admin_secret: true } | { user_id, email }
//   req.profile = null | { user_id, external_user_id, role, email, display_name }
//
// Route handlers pick their own policy from req.auth / req.profile.

import type { Request, Response, NextFunction } from "express";
import { createRemoteJWKSet, jwtVerify } from "jose";
import { supabase } from "./supabase.js";
import { loadOrgSlots } from "./org-visibility.js";
import { INTERNAL_HEADER, verifyInternal } from "./text-bot/internal.js";
import { API_INTERNAL_HEADER, verifyApiInternal } from "./api/internal.js";

// --- Types shared with route handlers -----------------------------------------
export type AuthCtx =
  | null
  | { admin_secret: true }
  | { user_id: string; email?: string; /** set when the token was issued to an OAuth app (the Claude connector) */ client_id?: string;
      /** set when the request is the text bot acting for this person (src/text-bot/internal.ts), or the Clone8 API
       *  acting for an API key's account (src/api/internal.ts) */ via?: "text" | "api" };

export type ProfileCtx = null | {
  user_id: string;
  external_user_id: string;
  role: "admin" | "user";
  email: string | null;
  display_name: string | null;
};

// Extend Express Request without adding a package-wide .d.ts file.
declare module "express-serve-static-core" {
  interface Request {
    auth?: AuthCtx;
    profile?: ProfileCtx;
    /** The signed-in person's profile could not be read (the database did not answer). Not the same as having none:
     *  the access boundary answers "try again" (503), never "no profile" (403). */
    profileUnavailable?: boolean;
    /** Accounts visible through client organizations (read-only). Admins see everything and skip this. */
    orgSlots?: Set<string>;
  }
}

// --- JWKS setup ---------------------------------------------------------------
const SUPABASE_URL = process.env.SUPABASE_URL || "";
const JWKS_URL = SUPABASE_URL
  ? new URL(`${SUPABASE_URL.replace(/\/+$/, "")}/auth/v1/.well-known/jwks.json`)
  : null;
const jwks = JWKS_URL ? createRemoteJWKSet(JWKS_URL) : null;

async function verifySupabaseJwt(token: string): Promise<{ sub: string; email?: string; client_id?: string } | null> {
  if (!jwks) return null;
  try {
    const { payload } = await jwtVerify(token, jwks, {
      // Supabase-issued JWTs use "authenticated" as the aud for logged-in users
      audience: "authenticated",
    });
    if (!payload.sub) return null;
    const clientId = (payload as any).client_id;
    return { sub: String(payload.sub), email: (payload as any).email, ...(typeof clientId === "string" && clientId ? { client_id: clientId } : {}) };
  } catch {
    return null;
  }
}

// --- Middleware ---------------------------------------------------------------
export async function resolveAuth(req: Request, _res: Response, next: NextFunction) {
  req.auth = null;
  req.profile = null;
  req.profileUnavailable = false;

  const secret = process.env.APP_WRITE_SECRET || "";
  const providedSecret = req.header("x-app-secret") || "";
  if (secret && providedSecret === secret) {
    req.auth = { admin_secret: true };
    return next();
  }

  // the text bot, inside this process, acting for one person on one listed route (src/text-bot/internal.ts): an
  // ordinary customer identity with no email and never more than a "user" role, so no admin check can pass for it.
  // The person must still have a profile, like any signed-in request (a deleted account gets nothing).
  if (req.header(INTERNAL_HEADER)) {
    const who = verifyInternal(req);
    if (who) {
      try {
        const { data, error } = await supabase().from("profiles").select("user_id, external_user_id").eq("user_id", who).maybeSingle();
        if (!error && data) {
          req.auth = { user_id: who, via: "text" };
          req.profile = { user_id: who, external_user_id: (data as any).external_user_id ?? "", role: "user", email: null, display_name: null };
          req.orgSlots = new Set();
        }
      } catch { /* no profile read: treated as signed out */ }
    }
    return next();
  }

  // the Clone8 API, inside this process, acting for an API key's account on one listed route (src/api/internal.ts):
  // an ordinary customer identity with no email and never more than a "user" role, like the text bot's above
  if (req.header(API_INTERNAL_HEADER)) {
    const who = verifyApiInternal(req);
    if (who) {
      try {
        const { data, error } = await supabase().from("profiles").select("user_id, external_user_id").eq("user_id", who).maybeSingle();
        if (!error && data) {
          req.auth = { user_id: who, via: "api" };
          req.profile = { user_id: who, external_user_id: (data as any).external_user_id ?? "", role: "user", email: null, display_name: null };
          req.orgSlots = new Set();
        }
      } catch { /* no profile read: treated as signed out */ }
    }
    return next();
  }

  const authHeader = req.header("authorization") || "";
  if (authHeader.toLowerCase().startsWith("bearer ")) {
    const token = authHeader.slice(7).trim();
    const claims = await verifySupabaseJwt(token);
    if (claims) {
      req.auth = { user_id: claims.sub, email: claims.email, ...(claims.client_id ? { client_id: claims.client_id } : {}) };
      // Hydrate profile. A read that fails (the database client has already tried it again by itself) is marked as
      // "could not be read": on Dec 9 2026 the database restarted, every read failed, and everyone was told their
      // profile was missing (403 profile_required).
      try {
        const { data, error } = await supabase()
          .from("profiles")
          .select("user_id, external_user_id, role, email, display_name")
          .eq("user_id", claims.sub)
          .maybeSingle();
        if (error) req.profileUnavailable = true;
        else if (data) req.profile = data as ProfileCtx;
      } catch {
        req.profileUnavailable = true;
      }
      if (req.profile && req.profile.role !== "admin") req.orgSlots = await loadOrgSlots(supabase(), claims.sub);
      return next();
    }
  }

  return next();
}

// Convenience helpers used by handlers ---------------------------------------
// Owner-selected support@tradvio.com identity, verified in this project's auth
// records on 2026-09-23. Deliberately server-maintained: changing an email,
// display name, request field or client metadata must not transfer authority.
// Changing the operator requires an explicitly reviewed code/configuration change.
// Operators may perform writes. Comma-separated Supabase auth user ids from the environment;
// the default is the owner's account so existing deployments keep working without a new variable.
const DEFAULT_OPERATOR_USER_IDS = "71c2308a-9e23-4458-b4f0-df7ae53c841e";
export function operatorUserIds(env: Record<string, string | undefined> = process.env): Set<string> {
  const raw = env.PLATFORM_OPERATOR_USER_IDS?.trim() || DEFAULT_OPERATOR_USER_IDS;
  return new Set(raw.split(",").map((s) => s.trim()).filter(Boolean));
}
const OPERATOR_USER_IDS = operatorUserIds();

export function isOperator(req: Request): boolean {
  return !!req.auth &&
    "user_id" in req.auth &&
    OPERATOR_USER_IDS.has(req.auth.user_id) &&
    req.profile?.user_id === req.auth.user_id &&
    req.profile?.role === "admin";
}

export function isAdmin(req: Request): boolean {
  if (!req.auth) return false;
  if ("admin_secret" in req.auth && req.auth.admin_secret) return true;
  return req.profile?.role === "admin";
}

/**
 * Decide which external_user_id a route should query for.
 * Rules:
 *  - Admin (x-app-secret OR profile.role='admin'): honor query/body value; if omitted, null.
 *  - Regular user: forced to their own external_user_id; query/body ignored.
 *  - Unauthenticated: honor query/body value (legacy behavior for public GETs).
 */
export function resolveExternalUserId(req: Request, requested: string | null): string | null {
  if (isAdmin(req)) return requested;
  if (req.profile?.external_user_id) return req.profile.external_user_id;
  return requested; // unauth: legacy path
}

/**
 * Filter a list of slots to those the current requester is allowed to see.
 *
 *  - Admin (x-app-secret OR profile.role='admin'): sees ALL slots.
 *  - Authenticated user: sees slots whose owner_user_id matches req.auth.user_id, plus slots
 *    granted through a client organization they belong to (req.orgSlots).
 *  - Unauthenticated: sees NONE. This is a deliberate break from the legacy public-GET
 *    behavior. Slot data is user-scoped; the only unauthenticated caller left is the
 *    background cron, which uses the x-app-secret admin path.
 */
export function filterVisibleSlots<T extends { owner_user_id: string | null; phone_slot?: string }>(
  req: Request,
  slots: T[],
): T[] {
  if (isAdmin(req)) return slots;
  if (req.auth && "user_id" in req.auth) {
    const uid = req.auth.user_id;
    const granted = req.orgSlots;
    return slots.filter((s) => s.owner_user_id === uid || (!!s.phone_slot && !!granted?.has(s.phone_slot)));
  }
  return [];
}

/**
 * Reject the request if the specific phone_slot isn't in the requester's visible set.
 * Returns true when the caller should stop; the response has already been sent.
 */
export function assertCanReadSlot<T extends { phone_slot: string; owner_user_id: string | null }>(
  req: Request,
  res: Response,
  slots: T[],
  phone: string,
): boolean {
  const slot = slots.find((s) => s.phone_slot === phone);
  if (!slot) {
    res.status(404).json({ error: "slot not found" });
    return true;
  }
  const visible = filterVisibleSlots(req, [slot]);
  if (visible.length === 0) {
    res.status(403).json({ error: "forbidden" });
    return true;
  }
  return false;
}
