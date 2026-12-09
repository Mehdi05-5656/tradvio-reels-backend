import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createServer } from "node:http";
import { generateKeyPair, exportJWK, SignJWT } from "jose";

// Dec 9 2026: the database restarted, every profile read failed for about 90 seconds, and everyone signed in was told
// 403 profile_required ("could not load your account"). A read that fails is not a missing profile: the person is told
// to try again (503). The database client tries a failed read again by itself, so a single failure still goes through.
// Real middleware, a loopback stand-in for the sign-in keys and the profiles table.
const UID = "71c2308a-9e23-4458-b4f0-df7ae53c841e";
const keys = await generateKeyPair("RS256");
const jwk = { ...(await exportJWK(keys.publicKey)), kid: "local-regression", alg: "RS256" };
const profiles = { mode: "ok" as "ok" | "none" | "down" | "down-once", reads: 0 };
const authApp = express();
authApp.get("/auth/v1/.well-known/jwks.json", (_req, res) => res.json({ keys: [jwk] }));
authApp.get("/rest/v1/profiles", (req, res) => {
  profiles.reads++;
  const down = profiles.mode === "down" || (profiles.mode === "down-once" && profiles.reads === 1);
  if (down) return res.status(520).type("html").send("<!DOCTYPE html><title>520: Web server is returning an unknown error</title>");
  if (profiles.mode === "none") return res.json([]);
  const uid = String(req.query.user_id ?? "").replace(/^eq\./, "");
  res.json({ user_id: uid, role: "user", external_user_id: `synthetic-${uid}`, email: null, display_name: "Synthetic" });
});
const authServer = createServer(authApp);
await new Promise<void>((r) => authServer.listen(0, "127.0.0.1", r));
const authOrigin = `http://127.0.0.1:${(authServer.address() as any).port}`;
process.env.SUPABASE_URL = authOrigin;
process.env.SUPABASE_SERVICE_ROLE_KEY = "local-test-key-not-a-credential";
process.env.APP_WRITE_SECRET = "local-test-secret-not-a-credential";
const { resolveAuth } = await import("../src/auth.js");
const { accountAccess } = await import("../src/account-access.js");
test.after(() => { authServer.closeAllConnections(); authServer.close(); });
const jwt = () => new SignJWT({}).setProtectedHeader({ alg: "RS256", kid: jwk.kid }).setSubject(UID).setAudience("authenticated").setIssuer(`${authOrigin}/auth/v1`).setExpirationTime("5m").sign(keys.privateKey);

async function setup(t: any) {
  const app = express();
  app.use("/api", resolveAuth);
  app.use(accountAccess(() => { throw new Error("the boundary must not read data for these routes"); }));
  app.get("/api/studio/me", (req, res) => res.json({ ok: true, user: (req as any).profile?.user_id }));
  const server = createServer(app);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = `http://127.0.0.1:${(server.address() as any).port}`, token = await jwt();
  return async (path: string, signedIn = true) => {
    profiles.reads = 0;
    const r = await fetch(base + path, { headers: signedIn ? { authorization: `Bearer ${token}` } : {} });
    return { status: r.status, retry: r.headers.get("retry-after"), json: await r.json(), reads: profiles.reads };
  };
}

test("a profile that cannot be read is 'try again' (503), not 'no profile' (403)", async (t) => {
  const get = await setup(t);
  profiles.mode = "ok";
  assert.deepEqual(await get("/api/studio/me"), { status: 200, retry: null, json: { ok: true, user: UID }, reads: 1 });
  profiles.mode = "down";
  const down = await get("/api/studio/me");
  assert.equal(down.status, 503);
  assert.deepEqual(down.json, { error: "service_unavailable" });
  assert.equal(down.retry, "5");
  assert.ok(down.reads >= 2, "the client tried again before giving up");
  // the operator console's routes too (the boundary alone, so the client's own retries are not waited for twice)
  let status = 0, body: any = null;
  await accountAccess(() => { throw new Error("no data read"); })({ path: "/api/me", method: "GET", auth: { user_id: UID }, profile: null, profileUnavailable: true } as any,
    { setHeader() {}, status(c: number) { status = c; return { json(b: any) { body = b; } }; } } as any, () => { throw new Error("must not continue"); });
  assert.equal(status, 503);
  assert.deepEqual(body, { error: "service_unavailable" });
});

test("one failed read is tried again by the client and the request goes through", async (t) => {
  const get = await setup(t);
  profiles.mode = "down-once";
  assert.deepEqual(await get("/api/studio/me"), { status: 200, retry: null, json: { ok: true, user: UID }, reads: 2 });
});

test("someone with no profile row still gets 403 profile_required, and someone signed out 401", async (t) => {
  const get = await setup(t);
  profiles.mode = "none";
  const none = await get("/api/studio/me");
  assert.equal(none.status, 403);
  assert.deepEqual(none.json, { error: "profile_required" });
  assert.equal(none.reads, 1, "an empty answer is an answer: no second read");
  assert.equal((await get("/api/studio/me", false)).status, 401);
});
