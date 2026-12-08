import test from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { createHmac } from "node:crypto";
import { buildAuthEmails, registerAuthEmail, verifyHookSignature, verifyLink } from "../src/auth-email.js";
import { selfAuthenticatedPost } from "../src/account-access.js";

const KEY = Buffer.from("a-test-secret-of-some-length-123").toString("base64");
const SECRET = `v1,whsec_${KEY}`;
const SB = "https://gzvxqzguthrpvjtflxcx.supabase.co";
const sign = (body: string, id = "msg_1", ts = Math.floor(Date.now() / 1000)) => ({
  "webhook-id": id, "webhook-timestamp": String(ts),
  "webhook-signature": `v1,${createHmac("sha256", Buffer.from(KEY, "base64")).update(`${id}.${ts}.${body}`).digest("base64")}`,
});
const payload = (type: string, extra: Record<string, unknown> = {}) => ({
  user: { id: "u1", email: "person@example.com" },
  email_data: { token: "305805", token_hash: "hash123", redirect_to: "https://app.clone8.io/verify", email_action_type: type, site_url: "https://app.clone8.io", token_new: "", token_hash_new: "", ...extra },
});

test("auth email: a Standard Webhooks signature is checked, fresh and exact", () => {
  const body = JSON.stringify(payload("magiclink"));
  assert.equal(verifyHookSignature(body, sign(body), SECRET), true);
  assert.equal(verifyHookSignature(body + " ", sign(body), SECRET), false, "changed body");
  assert.equal(verifyHookSignature(body, sign(body, "msg_1", Math.floor(Date.now() / 1000) - 3600), SECRET), false, "an hour old");
  assert.equal(verifyHookSignature(body, sign(body), "v1,whsec_" + Buffer.from("other").toString("base64")), false, "other secret");
  assert.equal(verifyHookSignature(body, {}, SECRET), false, "no headers");
  // several signatures, one right
  const h = sign(body); h["webhook-signature"] = `v1,AAAA ${h["webhook-signature"]}`;
  assert.equal(verifyHookSignature(body, h, SECRET), true);
});

test("auth email: sign-in email carries the code (subject too) and Supabase's own verify link", () => {
  const [m] = buildAuthEmails(payload("magiclink"), SB);
  assert.equal(m.to, "person@example.com");
  assert.equal(m.subject, "305805 is your Clone8 code");
  assert.match(m.text, /305805/);
  const link = verifyLink(SB, "hash123", "magiclink", "https://app.clone8.io/verify");
  assert.equal(link, `${SB}/auth/v1/verify?token=hash123&type=magiclink&redirect_to=https%3A%2F%2Fapp.clone8.io%2Fverify`);
  assert.ok(m.html.includes(link.replace(/&/g, "&amp;")), "the link is the button");
  assert.ok(m.text.includes(link));
  assert.doesNotMatch(m.text + m.html, /supabase\.io|noreply/i);
});

test("auth email: signup, recovery, invite and notices each get their own words", () => {
  assert.match(buildAuthEmails(payload("signup"), SB)[0].text, /Confirm your email/);
  assert.match(buildAuthEmails(payload("signup"), SB)[0].html, /type=signup/);
  assert.match(buildAuthEmails(payload("recovery"), SB)[0].subject, /305805/);
  assert.doesNotMatch(buildAuthEmails(payload("invite"), SB)[0].text, /305805/, "invites have no code to type");
  assert.match(buildAuthEmails(payload("password_changed_notification"), SB)[0].text, /password changed/);
});

test("auth email: an email change goes to both addresses with Supabase's swapped token pairs", () => {
  const p = payload("email_change", { token: "111111", token_new: "222222", token_hash: "H_NEW_ADDR", token_hash_new: "H_CURRENT_ADDR" });
  (p.user as any).new_email = "new@example.com";
  const out = buildAuthEmails(p, SB);
  assert.equal(out.length, 2);
  assert.equal(out[0].to, "person@example.com"); assert.match(out[0].text, /111111/); assert.match(out[0].text, /H_CURRENT_ADDR/);
  assert.equal(out[1].to, "new@example.com"); assert.match(out[1].text, /222222/); assert.match(out[1].text, /H_NEW_ADDR/);
});

test("auth email: no address means no email", () => {
  assert.throws(() => buildAuthEmails({ email_data: { email_action_type: "magiclink", token: "1" } }, SB), /bad_payload/);
});

async function serve(env: Record<string, string | undefined>, fetchImpl: typeof fetch) {
  const app = express();
  app.use(express.json({ verify: (req: any, _res, buf) => { req.rawBody = buf.toString("utf8"); } }));
  registerAuthEmail(app, { env, fetch: fetchImpl });
  const srv = app.listen(0);
  await new Promise((r) => srv.once("listening", r));
  const port = (srv.address() as any).port;
  return { url: `http://127.0.0.1:${port}/api/auth/send-email`, close: () => srv.close() };
}

test("auth email: the route signs, sends through Resend as support@clone8.io, and reports failure honestly", async () => {
  const sent: any[] = [];
  let status = 200;
  const fake = (async (_u: any, init: any) => { sent.push(JSON.parse(init.body)); return new Response(JSON.stringify(status === 200 ? { id: "re_1" } : { message: "down" }), { status }); }) as typeof fetch;
  const env = { AUTH_EMAIL_HOOK_SECRET: SECRET, RESEND_API_KEY: "re_test", SUPABASE_URL: SB };
  const s = await serve(env, fake);
  try {
    const body = JSON.stringify(payload("magiclink"));
    let r = await fetch(s.url, { method: "POST", headers: { "content-type": "application/json", ...sign(body) }, body });
    assert.equal(r.status, 200);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].from, "Clone8 <support@clone8.io>");
    assert.deepEqual(sent[0].to, ["person@example.com"]);
    assert.equal(sent[0].subject, "305805 is your Clone8 code");

    r = await fetch(s.url, { method: "POST", headers: { "content-type": "application/json", ...sign(body), "webhook-signature": "v1,bad" }, body });
    assert.equal(r.status, 401, "unsigned calls are refused");
    assert.equal(sent.length, 1, "and send nothing");

    status = 500; sent.length = 0;
    r = await fetch(s.url, { method: "POST", headers: { "content-type": "application/json", ...sign(body, "msg_2") }, body });
    assert.equal(r.status, 502, "a failed send is never reported as sent");
    assert.equal(sent.length, 2, "one quick retry");
    const j: any = await r.json();
    assert.equal(j.error.http_code, 502);
  } finally { s.close(); }
});

test("auth email: off (503) without the secret; the route is reachable past the sign-in guard", async () => {
  const s = await serve({ RESEND_API_KEY: "x", SUPABASE_URL: SB }, (async () => new Response("{}")) as any);
  try {
    const body = JSON.stringify(payload("magiclink"));
    const r = await fetch(s.url, { method: "POST", headers: { "content-type": "application/json", ...sign(body) }, body });
    assert.equal(r.status, 503);
  } finally { s.close(); }
  assert.equal(selfAuthenticatedPost("/api/auth/send-email", "POST"), true);
  assert.equal(selfAuthenticatedPost("/api/auth/send-email", "GET"), false);
});
