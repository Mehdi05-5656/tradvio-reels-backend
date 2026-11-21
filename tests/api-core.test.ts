import test from "node:test";
import assert from "node:assert/strict";
import { cleanScopes, hashKey, keyPrefix, keyUsable, newKey, parseKey } from "../src/api/keys.js";
import { ENDPOINTS, lineMargin, linePriceMicros, marginAt, marginForSecond, MARGIN_PREMIUM, MARGIN_STANDARD, MICROS, priceForCost, publicPrices, quoteUnits, usdText, usdToMicros, worstFeeShare, endpointById } from "../src/api/pricing.js";
import { liveSecrets, MAX_ATTEMPTS, newWebhookSecret, nextStep, sign, signedHeaders, verify } from "../src/api/webhooks.js";
import { ApiError, checkRequest, idempotencyKey, publicJob, requestHash, sampleResult } from "../src/api/jobs.js";
import { usageOf } from "../src/api/router.js";

test("a key has the documented shape, a readable prefix and a stable hash", () => {
  for (const mode of ["live", "test"] as const) {
    const k = newKey(mode);
    assert.match(k.key, new RegExp(`^c8_${mode}_[A-Za-z0-9]{40}$`));
    assert.equal(k.prefix, k.key.slice(0, 14));
    assert.match(k.prefix, /^c8_(live|test)_[A-Za-z0-9]{6}$/, "the prefix fits the database's check");
    assert.equal(k.hash, hashKey(k.key));
    assert.match(k.hash, /^[a-f0-9]{64}$/);
    assert.equal(keyPrefix(k.key), k.prefix);
    assert.ok(!/[0O1lI]/.test(k.key.slice(8)), "no look-alike characters in the secret part");
  }
  assert.notEqual(newKey("live").key, newKey("live").key);
});

test("only a well-formed bearer key is read from the header", () => {
  const k = newKey("test").key;
  assert.deepEqual(parseKey(`Bearer ${k}`), { key: k, mode: "test" });
  assert.deepEqual(parseKey(`bearer   ${k}  `), { key: k, mode: "test" });
  for (const h of [undefined, "", k, `Basic ${k}`, "Bearer c8_live_short", `Bearer ${k}x`, "Bearer eyJhbGciOi.a.b"]) assert.equal(parseKey(h as any), null);
});

test("scopes are checked against the list, and a key's state decides whether it works", () => {
  assert.deepEqual(cleanScopes(undefined), ["create", "generate", "files", "usage:read"]);
  assert.deepEqual(cleanScopes(["create", "create"]), ["create"]);
  assert.equal(cleanScopes(["create", "admin"]), null);
  assert.equal(cleanScopes([]), null);
  const base = { id: "k", workspace_id: "w", mode: "live" as const, scopes: [], expires_at: null, disabled_at: null, revoked_at: null };
  assert.deepEqual(keyUsable(base), { ok: true });
  assert.deepEqual(keyUsable({ ...base, disabled_at: "2026-01-01T00:00:00Z" }), { ok: false, code: "key_disabled" });
  assert.deepEqual(keyUsable({ ...base, revoked_at: "2026-01-01T00:00:00Z" }), { ok: false, code: "key_revoked" });
  assert.deepEqual(keyUsable({ ...base, expires_at: "2026-01-01T00:00:00Z" }, Date.parse("2026-01-02T00:00:00Z")), { ok: false, code: "key_expired" });
  assert.deepEqual(keyUsable({ ...base, expires_at: "2026-01-03T00:00:00Z" }, Date.parse("2026-01-02T00:00:00Z")), { ok: true });
});

test("the price rule keeps the owner's margin after the card fee, at the smallest top-up", () => {
  assert.ok(Math.abs(worstFeeShare() - 0.059) < 1e-9, "a $10 top-up loses 5.9 % to the card fee");
  const p = priceForCost(1, MARGIN_STANDARD);
  assert.ok(Math.abs(marginAt(p, 1) - 0.5) < 1e-9);
  assert.ok(Math.abs(marginAt(priceForCost(1, MARGIN_PREMIUM), 1) - 0.2) < 1e-9);
  assert.throws(() => priceForCost(1, 1));
  // the premium line: 30 seconds at the standard margin reaching $10
  assert.equal(marginForSecond(0.05), MARGIN_STANDARD);
  assert.equal(marginForSecond(0.3), MARGIN_PREMIUM);
});

test("every endpoint's every line is priced at or above its margin tier, and prices never show our cost", () => {
  for (const e of ENDPOINTS) for (const l of Object.values(e.lines)) {
    const price = linePriceMicros(l) / MICROS;
    assert.ok(marginAt(price, l.cost_usd) >= lineMargin(l) - 1e-9, `${e.id}.${l.unit} holds its margin`);
    assert.ok(lineMargin(l) >= MARGIN_PREMIUM, `${e.id}.${l.unit} is never under the premium floor`);
  }
  const shown = JSON.stringify(ENDPOINTS.map(publicPrices));
  assert.ok(!/cost|margin|basis/.test(shown));
});

test("a quote adds its lines, rounds up, and refuses a unit it does not know", () => {
  const clips = endpointById("clips")!;
  const q = quoteUnits(clips, { source_minute: 60, clip: 10 });
  assert.equal(q.amount_micros, q.lines.reduce((s, l) => s + l.amount_micros, 0));
  assert.equal(q.lines.length, 2);
  assert.equal(q.provisional, true);
  assert.ok(q.amount_micros >= usdToMicros(0.8 / 0.5), "an hour with ten clips costs us about $0.80");
  assert.throws(() => quoteUnits(clips, { banana: 1 }), /unknown_unit/);
  assert.throws(() => quoteUnits(clips, { clip: -1 }), /bad_quantity/);
  assert.equal(usdText(3_840_000), "3.84");
  assert.equal(usdText(37_500), "0.0375");
  assert.equal(usdText(0), "0.00");
});

test("a webhook is signed the Standard Webhooks way and a receiver can check it", () => {
  const secret = newWebhookSecret(), body = JSON.stringify({ hello: "world" }), now = Date.parse("2026-11-21T10:00:00Z");
  assert.match(secret, /^whsec_[A-Za-z0-9+/]{32}$/);
  // the published test vector of the scheme (standardwebhooks.com)
  assert.equal(sign("whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw", "msg_p5jXN8AQM9LWM0D4loKWxJek", 1614265330, '{"test": 2432232314}'), "v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=");
  const h = signedHeaders([secret], "d1", body, now);
  assert.equal(h["webhook-id"], "d1");
  assert.equal(h["webhook-timestamp"], String(now / 1000));
  assert.ok(verify(secret, h, body, now));
  assert.ok(!verify(secret, h, body + " ", now), "a changed body fails");
  assert.ok(!verify(newWebhookSecret(), h, body, now), "another secret fails");
  assert.ok(!verify(secret, h, body, now + 6 * 60_000), "a stale timestamp fails");
  // during a rotation both secrets sign, so a receiver holding either one passes
  const old = newWebhookSecret();
  const both = signedHeaders(liveSecrets({ webhook_secret: secret, webhook_secret_prev: old, webhook_secret_prev_until: "2026-11-22T00:00:00Z" }, now), "d2", body, now);
  assert.ok(verify(secret, both, body, now) && verify(old, both, body, now));
  assert.deepEqual(liveSecrets({ webhook_secret: secret, webhook_secret_prev: old, webhook_secret_prev_until: "2026-11-20T00:00:00Z" }, now), [secret]);
});

test("a delivery is retried on trouble, stops on a refusal, and gives up after about a day", () => {
  assert.deepEqual(nextStep(1, 200), { state: "delivered" });
  assert.deepEqual(nextStep(1, 500), { state: "retry", after_seconds: 10 });
  assert.deepEqual(nextStep(2, null), { state: "retry", after_seconds: 30 });
  assert.deepEqual(nextStep(1, 429), { state: "retry", after_seconds: 10 });
  assert.deepEqual(nextStep(1, 404), { state: "failed" });
  assert.deepEqual(nextStep(MAX_ATTEMPTS, 500), { state: "failed" });
});

test("requests are checked field by field and priced by what they use", () => {
  const c = checkRequest("captions", { source_url: "https://files.example.com/a.mp4", duration_seconds: 95 });
  assert.deepEqual(c.units, { minute: 1.6 });
  assert.equal(c.input.language, "auto");
  const k = checkRequest("clips", { file_id: "11111111-1111-4111-8111-111111111111", duration_seconds: 3600, count: 10 });
  assert.deepEqual(k.units, { source_minute: 60, clip: 10 });
  assert.deepEqual([k.input.length, k.input.format, k.input.captions, k.input.quality], ["standard", "vertical", true, 720]);
  const bad = (endpoint: string, input: any, code = "invalid_input") => assert.throws(() => checkRequest(endpoint, input), (e: any) => e instanceof ApiError && e.code === code, JSON.stringify(input));
  bad("nope", {}, "unknown_endpoint");
  bad("captions", { duration_seconds: 10 });                                                        // no source
  bad("captions", { source_url: "https://a.example/x.mp4", file_id: "11111111-1111-4111-8111-111111111111", duration_seconds: 10 }); // both
  bad("captions", { source_url: "http://a.example/x.mp4", duration_seconds: 10 });                 // not https
  bad("captions", { source_url: "https://user:pw@a.example/x.mp4", duration_seconds: 10 });        // a password in the link
  bad("captions", { source_url: "https://a.example/x.mp4" });                                      // no length
  bad("captions", { source_url: "https://a.example/x.mp4", duration_seconds: 10, colour: "red" }); // unknown field
  bad("clips", { source_url: "https://a.example/x.mp4", duration_seconds: 3600, count: 50 });
  bad("clips", { source_url: "https://a.example/x.mp4", duration_seconds: 3600, length: "epic" });
  bad("swap", { source_url: "https://a.example/x.mp4", duration_seconds: 10 });                    // no reference picture
});

test("idempotency: the same request hashes the same whatever the key order, and the header is checked", () => {
  assert.equal(requestHash("clips", { a: 1, b: { c: 2, d: [1, 2] } }, null), requestHash("clips", { b: { d: [1, 2], c: 2 }, a: 1 }, null));
  assert.notEqual(requestHash("clips", { a: 1 }, null), requestHash("clips", { a: 2 }, null));
  assert.notEqual(requestHash("clips", { a: 1 }, null), requestHash("clips", { a: 1 }, "https://hook.example/x"));
  assert.equal(idempotencyKey(undefined), null);
  assert.equal(idempotencyKey("order-441"), "order-441");
  assert.throws(() => idempotencyKey("has space"), (e: any) => e.code === "invalid_idempotency_key");
  assert.throws(() => idempotencyKey("x".repeat(256)), (e: any) => e.code === "invalid_idempotency_key");
});

test("a job is shown in the public shape; a sample result is marked as one", () => {
  const j = publicJob({ id: "j1", endpoint: "clips", mode: "live", status: "done", created_at: "t", quoted_micros: 4_100_000, reserved_micros: 4_100_000, charged_micros: 3_840_000, request: { count: 10 }, result: { files: [] }, units: { clip: 9 }, studio_job_id: "internal", key_id: "k" });
  assert.deepEqual([j.quote_usd, j.charged_usd, j.status], ["4.10", "3.84", "done"]);
  assert.ok(!("studio_job_id" in j) && !("key_id" in j), "nothing internal leaves");
  assert.equal(publicJob({ id: "j2", endpoint: "clips", mode: "live", status: "running", quoted_micros: 1, reserved_micros: 1 }).charged_usd, null);
  assert.equal(publicJob({ id: "j3", endpoint: "clips", mode: "live", status: "failed", result: { secret: 1 }, error_code: "render_failed", error_message: "x" }).output, null);
  const s = sampleResult("clips", { count: 8 });
  assert.equal((s.result as any).sample, true);
  assert.equal((s.result as any).files.length, 3);
});

test("usage is totalled and split by day, endpoint and key", () => {
  const u = usageOf([
    { endpoint: "clips", key_id: "k1", status: "done", charged_micros: 3_000_000, created_at: "2026-11-20T10:00:00+00:00" },
    { endpoint: "clips", key_id: "k1", status: "failed", charged_micros: 0, created_at: "2026-11-20T11:00:00+00:00" },
    { endpoint: "captions", key_id: null, status: "done", charged_micros: 250_000, created_at: "2026-11-21T09:00:00+00:00" },
  ], 30);
  assert.deepEqual(u.total, { jobs: 3, done: 2, failed: 1, spend_usd: "3.25" });
  assert.deepEqual(u.by_day.map((d: any) => [d.day, d.jobs]), [["2026-11-20", 2], ["2026-11-21", 1]]);
  assert.deepEqual(u.by_endpoint.map((d: any) => [d.endpoint, d.spend_usd]), [["captions", "0.25"], ["clips", "3.00"]]);
  assert.deepEqual(u.by_key.map((d: any) => d.key_id), ["deleted", "k1"]);
});
