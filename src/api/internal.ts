// How the Clone8 API, running inside this server, acts as an API key's account on the Studio's own routes, so that a
// product is read, a script is written and a video is priced by exactly the code the app uses.
//
// The same design as the text bot's pass (src/text-bot/internal.ts, independently reviewed), kept apart from it with
// its own header, its own key and its own short list of routes. A pass is accepted only when ALL of these hold:
//   - it was signed with a key made at random when this process started; the key exists only in this process's memory;
//   - the request came in on the loopback address itself (the socket, never a forwarded header): requests from the
//     internet arrive through the host's proxy, never from 127.0.0.1 or ::1;
//   - it is at most 60 seconds old and names exactly this method and this path;
//   - the route is on the list below. Job creation, billing, account, admin, delete and posting routes are not on it:
//     the API never spends Studio credits (it charges its own dollar balance, src/api/bridge.ts).
// The account it names gets an ordinary customer identity: no email and a plain "user" profile, so no admin check can
// pass for it.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { Request } from "express";

export type Method = "GET" | "POST";
const KEY = randomBytes(32);
const TTL_MS = 60_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const sign = (s: string) => createHmac("sha256", KEY).update(s).digest("base64url");
export const API_INTERNAL_HEADER = "x-clone8-api-internal";
export const pathOnly = (p: string) => p.split("?")[0].replace(/\/+$/, "");

const ID = "[0-9a-f-]{36}", S = "/api/studio";
const rx = (p: string) => new RegExp(`^${S}${p}$`, "i");
/** Every Studio route the API may call as an account. Reads, free plans, a product brought in, a file uploaded. */
export const API_ROUTES: Array<[Method, RegExp]> = [
  ["POST", rx("/quote")],
  ["POST", rx("/assets/upload-url")], ["POST", rx(`/assets/${ID}/complete`)],
  ["GET", rx("/products")], ["POST", rx("/products")], ["POST", rx("/products/import")],
  ["GET", rx("/product-ads/config")], ["POST", rx("/product-ads/plan")],
  ["GET", rx("/tiktok-shop/config")], ["POST", rx("/tiktok-shop/plan")], ["POST", rx("/tiktok-shop/source")],
  ["GET", rx("/tiktok-shop/characters")], ["POST", rx("/tiktok-shop/cast/[a-z0-9_-]{1,40}")], ["POST", rx(`/tiktok-shop/reference/${ID}/prepare`)],
];
export const allowed = (method: string, path: string) => API_ROUTES.some(([m, r]) => m === method && r.test(pathOnly(path)));

/** A pass for one request, as one account. */
export function apiPass(userId: string, method: Method, path: string, now = Date.now()): string {
  if (!UUID.test(userId)) throw new Error("api pass needs a user id");
  if (!allowed(method, path)) throw new Error(`not an API route: ${method} ${pathOnly(path)}`);
  const until = now + TTL_MS;
  return `${userId}.${until}.${sign(`${userId}.${until}.${method}.${pathOnly(path)}`)}`;
}

const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
/** The account a request is from, when it carries a valid pass; otherwise null (the request is then treated as having none). */
export function verifyApiInternal(req: Pick<Request, "header" | "method" | "originalUrl" | "socket">, now = Date.now()): string | null {
  const raw = req.header(API_INTERNAL_HEADER);
  if (!raw) return null;
  if (!LOOPBACK.has(String(req.socket?.remoteAddress ?? ""))) return null;
  // a pass rides alone: with a sign-in token, the admin secret or the text bot's pass beside it, it is refused
  if (req.header("authorization") || req.header("x-app-secret") || req.header("x-clone8-internal")) return null;
  const [userId, exp, mac, extra] = raw.split(".");
  if (extra !== undefined || !userId || !exp || !mac || !UUID.test(userId)) return null;
  const until = Number(exp);
  if (!Number.isFinite(until) || until < now || until > now + TTL_MS + 5_000) return null;
  const method = String(req.method).toUpperCase(), path = pathOnly(String(req.originalUrl ?? ""));
  if (!allowed(method, path)) return null;
  const want = Buffer.from(sign(`${userId}.${until}.${method}.${path}`)), got = Buffer.from(mac);
  return want.length === got.length && timingSafeEqual(want, got) ? userId : null;
}

/** Whether a request is the API acting for an account (set by auth.ts from a verified pass, never from a header). The
 *  Studio's "needs a plan" checks let it through: the API has already checked that the account has funds. */
export const viaApi = (req: Pick<Request, "auth">): boolean => !!req.auth && "user_id" in req.auth && (req.auth as any).via === "api";

export type StudioReply = { status: number; json: any };
export type StudioCall = (method: Method, path: string, body?: unknown, o?: { timeoutMs?: number }) => Promise<StudioReply>;
/** Calls to the Studio's own routes on this same server, as one account. */
export function studioCaller(userId: string, o: { base?: string; fetch?: typeof fetch; env?: Record<string, string | undefined> } = {}): StudioCall {
  const base = o.base ?? `http://127.0.0.1:${Number((o.env ?? process.env).PORT || 10000)}`, f = o.fetch ?? fetch;
  return async (method, path, body, co) => {
    const r = await f(`${base}${path}`, {
      method, signal: AbortSignal.timeout(co?.timeoutMs ?? 60_000),
      headers: { [API_INTERNAL_HEADER]: apiPass(userId, method, path), ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    return { status: r.status, json: await r.json().catch(() => null) };
  };
}
