// Sign-in emails, sent by us (owner, Dec 7 2026: "sending them through Render, not Supabase", with a code "to continue
// on their device in case they're not on the same device").
//
// Until now Supabase sent every sign-in email itself, from noreply@mail.app.supabase.io, with only a link. A link opened
// on another device (email on the phone, Clone8 on the laptop) signs in the phone, not the laptop: on Dec 7 69 people
// asked for a link and 54 opened one. Supabase's Send Email Hook hands each email to this route instead: we send it
// through Resend as "Clone8 <support@clone8.io>", with the link AND the one-time code. The code is typed where the person
// asked for it (the app calls verifyOtp), so it works on any device.
//
// Supabase signs each call the Standard Webhooks way (webhook-id, webhook-timestamp, webhook-signature; HMAC-SHA256 with
// the secret shown in Authentication > Hooks, "v1,whsec_<base64>"), kept in AUTH_EMAIL_HOOK_SECRET. Supabase waits about
// 5 s; a non-200 answer makes the sign-in request fail with our message, so a failed send is never reported as sent.
// Without the secret the route answers 503: it is only called once the hook is switched on in Supabase, and the secret
// goes on Render first.
import type { Express, Request, Response } from "express";
import { createHmac, timingSafeEqual } from "node:crypto";
import { renderEmail, sendMail, type MailDeps } from "./studio-mail.js";

export type AuthEmailData = {
  token?: string; token_hash?: string; redirect_to?: string; email_action_type?: string; site_url?: string;
  token_new?: string; token_hash_new?: string; old_email?: string;
};
export type AuthEmailPayload = { user?: { id?: string; email?: string; new_email?: string }; email_data?: AuthEmailData };
export type AuthMail = { to: string; subject: string; text: string; html: string; kind: string; userId: string | null };

const TOLERANCE_S = 5 * 60;

/** Standard Webhooks check: true only for a fresh call signed with our secret. */
export function verifyHookSignature(rawBody: string, headers: Record<string, string | string[] | undefined>, secret: string, nowS = Math.floor(Date.now() / 1000)): boolean {
  const h = (k: string) => { const v = headers[k]; return Array.isArray(v) ? v[0] ?? "" : String(v ?? ""); };
  const id = h("webhook-id"), ts = h("webhook-timestamp"), sig = h("webhook-signature");
  if (!id || !/^\d+$/.test(ts) || !sig || !secret) return false;
  if (Math.abs(nowS - Number(ts)) > TOLERANCE_S) return false;
  const key = Buffer.from(secret.replace(/^v1,/, "").replace(/^whsec_/, ""), "base64");
  if (!key.length) return false;
  const want = Buffer.from(createHmac("sha256", key).update(`${id}.${ts}.${rawBody}`, "utf8").digest("base64"));
  // several signatures may be sent, space separated, each "v1,<base64>"
  return sig.split(" ").some((part) => {
    const [ver, val] = part.split(",", 2);
    if (ver !== "v1" || !val) return false;
    const got = Buffer.from(val);
    return got.length === want.length && timingSafeEqual(got, want);
  });
}

/** The link that signs the person in: Supabase's own verify address, the same one its emails carried. */
export function verifyLink(supabaseUrl: string, tokenHash: string, type: string, redirectTo?: string): string {
  const q = new URLSearchParams({ token: tokenHash, type });
  if (redirectTo) q.set("redirect_to", redirectTo);
  return `${supabaseUrl.replace(/\/+$/, "")}/auth/v1/verify?${q.toString()}`;
}

const FOOTER = ["You got this because someone asked to sign in to Clone8 with this address. If it was not you, ignore it: nothing happens without the code or the link."];

function codeEmail(o: { to: string; userId: string | null; kind: string; subject: string; heading: string; lead: string; code?: string; link?: string; button: string; preheader: string }): AuthMail {
  const code = (o.code ?? "").trim();
  const paragraphs = [o.lead];
  const rows = code ? [{ label: "Your code", value: code }] : undefined;
  if (code) paragraphs.push(`On another phone or computer? Type this code where you asked for it: ${code}`);
  const r = renderEmail({
    preheader: o.preheader, eyebrow: "Clone8", heading: o.heading, paragraphs, rows,
    button: o.link ? { label: o.button, url: o.link } : undefined,
    note: "The code and the link work once, for one hour.",
    footer: FOOTER,
  });
  return { to: o.to, subject: o.subject, text: r.text, html: r.html, kind: o.kind, userId: o.userId };
}

/** The email(s) for one hook call. Throws "auth_email_bad_payload" when there is nothing to send to. */
export function buildAuthEmails(p: AuthEmailPayload, supabaseUrl: string): AuthMail[] {
  const d = p.email_data ?? {}, type = String(d.email_action_type ?? "");
  const to = String(p.user?.email ?? "").trim(), userId = p.user?.id ?? null;
  const link = (hash?: string, t = type) => (hash ? verifyLink(supabaseUrl, hash, t, d.redirect_to || d.site_url) : undefined);
  if (type === "email_change") {
    // Supabase's names are swapped (its docs): token + token_hash_new go to the current address, token_new + token_hash to the new one
    const out: AuthMail[] = [];
    const newTo = String(p.user?.new_email ?? "").trim();
    if (to && d.token_hash_new) out.push(codeEmail({ to, userId, kind: "auth_email_change", subject: "Confirm your Clone8 email change", heading: "Confirm your email change", lead: `Someone asked to change this account's email to ${newTo || "a new address"}. Confirm it from this address.`, code: d.token, link: link(d.token_hash_new), button: "Confirm the change", preheader: "Confirm your email change" }));
    if (newTo && d.token_hash) out.push(codeEmail({ to: newTo, userId, kind: "auth_email_change", subject: "Confirm your new Clone8 email", heading: "Confirm your new email", lead: "Confirm this address for your Clone8 account.", code: d.token_new || d.token, link: link(d.token_hash), button: "Confirm this email", preheader: "Confirm your new email" }));
    if (!out.length) throw new Error("auth_email_bad_payload");
    return out;
  }
  if (!to || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)) throw new Error("auth_email_bad_payload");
  const code = d.token;
  const subj = (s: string) => (code ? `${code} is your Clone8 code` : s);
  switch (type) {
    case "magiclink":
    case "email":
      return [codeEmail({ to, userId, kind: "auth_sign_in", subject: subj("Your Clone8 sign-in link"), heading: "Sign in to Clone8", lead: "Tap the button to sign in on this device, or type the code on the device where you asked for it.", code, link: link(d.token_hash, type === "email" ? "magiclink" : type), button: "Sign in", preheader: code ? `Your code is ${code}` : "Your sign-in link" })];
    case "signup":
      return [codeEmail({ to, userId, kind: "auth_signup", subject: subj("Confirm your Clone8 email"), heading: "Confirm your email", lead: "Tap the button to confirm your email and start making, or type the code on the device where you signed up.", code, link: link(d.token_hash), button: "Confirm and start", preheader: code ? `Your code is ${code}` : "Confirm your email" })];
    case "invite":
      return [codeEmail({ to, userId, kind: "auth_invite", subject: "You're invited to Clone8", heading: "You're invited to Clone8", lead: "Tap the button to accept and set up your account.", code: undefined, link: link(d.token_hash), button: "Accept the invitation", preheader: "Accept your invitation" })];
    case "recovery":
      return [codeEmail({ to, userId, kind: "auth_recovery", subject: subj("Reset your Clone8 password"), heading: "Reset your password", lead: "Tap the button to sign in and choose a new password, or type the code on the device where you asked for it.", code, link: link(d.token_hash), button: "Reset my password", preheader: code ? `Your code is ${code}` : "Reset your password" })];
    case "reauthentication":
      return [codeEmail({ to, userId, kind: "auth_reauth", subject: subj("Your Clone8 code"), heading: "Confirm it's you", lead: "Type this code to confirm the change you asked for.", code, link: undefined, button: "", preheader: code ? `Your code is ${code}` : "Your code" })];
    default: {
      // the "…_notification" notices (password changed, identity linked…), sent only if switched on in Supabase
      const what = type.replace(/_notification$/, "").replace(/_/g, " ").trim() || "account change";
      const r = renderEmail({ preheader: `Your Clone8 account: ${what}`, eyebrow: "Clone8", heading: "A change to your account", paragraphs: [`Your Clone8 account had this change: ${what}.`, "If it was not you, reply to this email and we will help."], footer: FOOTER });
      return [{ to, subject: "A change to your Clone8 account", text: r.text, html: r.html, kind: "auth_notice", userId }];
    }
  }
}

/** Sends with one quick retry on a rate limit or a provider hiccup, inside Supabase's ~5 s wait. */
async function sendOne(m: AuthMail, deps: MailDeps): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try { await sendMail({ to: m.to, subject: m.subject, text: m.text, html: m.html, kind: m.kind, userId: m.userId }, deps); return; }
    catch (e: any) {
      const msg = String(e?.message ?? e);
      if (attempt >= 1 || !/mail_failed_(429|5\d\d)|timeout|abort/i.test(msg)) throw e;
      await new Promise((r) => setTimeout(r, 700));
    }
  }
}

export function registerAuthEmail(app: Express, deps: MailDeps = {}) {
  app.post("/api/auth/send-email", async (req: Request, res: Response) => {
    const env = deps.env ?? process.env;
    const fail = (status: number, message: string) => res.status(status).json({ error: { http_code: status, message } });
    const secret = env.AUTH_EMAIL_HOOK_SECRET || "";
    if (!secret) return fail(503, "Sign-in email is not set up yet.");
    const raw = String((req as any).rawBody ?? "");
    if (!verifyHookSignature(raw, req.headers as any, secret)) return fail(401, "Unsigned request.");
    if (!env.RESEND_API_KEY) return fail(503, "We could not send the email. Try again in a minute.");
    let mails: AuthMail[];
    try { mails = buildAuthEmails(req.body as AuthEmailPayload, env.SUPABASE_URL || ""); }
    catch { return fail(400, "No email address to send to."); }
    if (!env.SUPABASE_URL && mails.some((m) => m.html.includes("/auth/v1/verify"))) return fail(503, "We could not send the email. Try again in a minute.");
    try {
      for (const m of mails) await sendOne(m, deps);
      console.log(`[auth-email] sent ${req.body?.email_data?.email_action_type ?? "?"} x${mails.length}`);
      return res.status(200).json({});
    } catch (e: any) {
      console.error(`[auth-email] failed ${req.body?.email_data?.email_action_type ?? "?"}: ${String(e?.message ?? e).slice(0, 160)}`);
      return fail(502, "We could not send the email. Try again in a minute.");
    }
  });
}
