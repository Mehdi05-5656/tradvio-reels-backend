// Clone8 API keys (docs/api/PLAN.md 6.1). A key looks like c8_live_<40 letters and digits> or c8_test_<...>.
// It is shown once, when it is made; the database keeps only its SHA-256 and a short prefix for lists.
import { createHash, randomBytes } from "node:crypto";

export type KeyMode = "live" | "test";
export const KEY_MODES: KeyMode[] = ["live", "test"];
/** What a key may do. `create` = the creator-work catalogue, `generate` = the generation catalogue. */
export const SCOPES = ["create", "generate", "files", "usage:read", "billing:read"] as const;
export type Scope = (typeof SCOPES)[number];
export const DEFAULT_SCOPES: Scope[] = ["create", "generate", "files", "usage:read"];

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789"; // no 0/O, 1/l/I: easy to read aloud
const SECRET_LENGTH = 40, PREFIX_TAIL = 6;
const KEY_RE = /^c8_(live|test)_[A-Za-z0-9]{40}$/;

/** A new key. `random` is swappable so tests can make the same key twice. */
export function newKey(mode: KeyMode, random: (n: number) => Buffer = randomBytes): { key: string; prefix: string; hash: string } {
  let secret = "";
  // rejection sampling: bytes above the largest multiple of the alphabet's length are thrown away, so no letter is favoured
  const limit = 256 - (256 % ALPHABET.length);
  while (secret.length < SECRET_LENGTH) {
    for (const b of random(SECRET_LENGTH * 2)) {
      if (b >= limit) continue;
      secret += ALPHABET[b % ALPHABET.length];
      if (secret.length === SECRET_LENGTH) break;
    }
  }
  const key = `c8_${mode}_${secret}`;
  return { key, prefix: keyPrefix(key), hash: hashKey(key) };
}
export const hashKey = (key: string) => createHash("sha256").update(key, "utf8").digest("hex");
export const keyPrefix = (key: string) => key.slice(0, key.indexOf("_", 3) + 1 + PREFIX_TAIL);

/** The key in an Authorization header ("Bearer c8_..."), or null when there is none or it is not shaped like ours. */
export function parseKey(header: string | undefined | null): { key: string; mode: KeyMode } | null {
  const h = String(header ?? "").trim();
  if (!/^bearer\s+/i.test(h)) return null;
  const key = h.replace(/^bearer\s+/i, "").trim();
  const m = KEY_RE.exec(key);
  return m ? { key, mode: m[1] as KeyMode } : null;
}

/** A list of scopes from a request, or null when any of it is not a scope we know. */
export function cleanScopes(v: unknown): Scope[] | null {
  if (v === undefined || v === null) return [...DEFAULT_SCOPES];
  if (!Array.isArray(v) || !v.length || v.length > SCOPES.length) return null;
  const out = [...new Set(v.map(String))];
  return out.every((s) => (SCOPES as readonly string[]).includes(s)) ? (out as Scope[]) : null;
}

export type KeyRow = { id: string; workspace_id: string; mode: KeyMode; scopes: string[]; expires_at: string | null; disabled_at: string | null; revoked_at: string | null; spend_cap_micros?: number | null };
/** Whether a stored key may be used right now, and the plain reason when it may not. */
export function keyUsable(k: KeyRow, now = Date.now()): { ok: true } | { ok: false; code: "key_revoked" | "key_disabled" | "key_expired" } {
  if (k.revoked_at) return { ok: false, code: "key_revoked" };
  if (k.disabled_at) return { ok: false, code: "key_disabled" };
  if (k.expires_at && Date.parse(k.expires_at) <= now) return { ok: false, code: "key_expired" };
  return { ok: true };
}
export const hasScope = (k: { scopes: string[] }, scope: Scope) => k.scopes.includes(scope);
