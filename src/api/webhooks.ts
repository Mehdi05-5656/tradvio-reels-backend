// Clone8 API webhooks (docs/api/PLAN.md 6.3): finished jobs announced to the caller's own address.
//
// Signed the Standard Webhooks way (standardwebhooks.com), the scheme Higgsfield and many others use, so callers can
// check a delivery with a library they already have:
//   webhook-id         the delivery's id (the same on every retry, so repeats can be dropped)
//   webhook-timestamp  seconds since 1970
//   webhook-signature  "v1,<base64 HMAC-SHA256 of `${id}.${timestamp}.${body}`>", one per live secret
// The secret is "whsec_" + base64 of 24 random bytes. After a rotation the old secret signs too for 24 hours.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const SECRET_PREFIX = "whsec_";
export const ROTATION_OVERLAP_MS = 24 * 3600_000;
export const TOLERANCE_SECONDS = 5 * 60;
export const newWebhookSecret = (random: (n: number) => Buffer = randomBytes) => SECRET_PREFIX + random(24).toString("base64");

const keyBytes = (secret: string) => Buffer.from(secret.startsWith(SECRET_PREFIX) ? secret.slice(SECRET_PREFIX.length) : secret, "base64");
/** One signature: "v1,<base64>". */
export function sign(secret: string, id: string, timestamp: number, body: string): string {
  return "v1," + createHmac("sha256", keyBytes(secret)).update(`${id}.${timestamp}.${body}`, "utf8").digest("base64");
}
/** The three headers of a delivery, signed with every secret that is live right now. */
export function signedHeaders(secrets: string[], id: string, body: string, nowMs = Date.now()): Record<string, string> {
  const ts = Math.floor(nowMs / 1000);
  return { "webhook-id": id, "webhook-timestamp": String(ts), "webhook-signature": secrets.filter(Boolean).map((s) => sign(s, id, ts, body)).join(" ") };
}
/** The secrets to sign with: the current one, and the one before it while its overlap lasts. */
export function liveSecrets(w: { webhook_secret?: string | null; webhook_secret_prev?: string | null; webhook_secret_prev_until?: string | null }, nowMs = Date.now()): string[] {
  const out: string[] = [];
  if (w.webhook_secret) out.push(w.webhook_secret);
  if (w.webhook_secret_prev && w.webhook_secret_prev_until && Date.parse(w.webhook_secret_prev_until) > nowMs) out.push(w.webhook_secret_prev);
  return out;
}
/** What a receiver does (and what our tests do): true when any signature matches and the timestamp is fresh. */
export function verify(secret: string, headers: Record<string, string | undefined>, body: string, nowMs = Date.now()): boolean {
  const id = headers["webhook-id"], ts = Number(headers["webhook-timestamp"]), given = String(headers["webhook-signature"] ?? "");
  if (!id || !Number.isFinite(ts) || Math.abs(nowMs / 1000 - ts) > TOLERANCE_SECONDS) return false;
  const want = Buffer.from(sign(secret, id, ts, body));
  return given.split(" ").some((g) => { const b = Buffer.from(g); return b.length === want.length && timingSafeEqual(b, want); });
}

// Retries: about 24 hours in all, then the delivery is marked failed. A 4xx answer (other than 408 and 429) is final.
export const RETRY_AFTER_SECONDS = [10, 30, 120, 600, 1800, 3600, 7200, 14400, 28800, 28800];
export const MAX_ATTEMPTS = RETRY_AFTER_SECONDS.length + 1;
/** What to do after an attempt: done, try again in so many seconds, or give up. */
export function nextStep(attempts: number, httpStatus: number | null): { state: "delivered" } | { state: "retry"; after_seconds: number } | { state: "failed" } {
  if (httpStatus !== null && httpStatus >= 200 && httpStatus < 300) return { state: "delivered" };
  const final = httpStatus !== null && httpStatus >= 400 && httpStatus < 500 && httpStatus !== 408 && httpStatus !== 429;
  if (final || attempts >= MAX_ATTEMPTS) return { state: "failed" };
  return { state: "retry", after_seconds: RETRY_AFTER_SECONDS[Math.min(attempts - 1, RETRY_AFTER_SECONDS.length - 1)] };
}
