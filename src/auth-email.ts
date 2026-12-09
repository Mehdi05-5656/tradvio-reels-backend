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

// The code email (owner, Dec 8 2026: "the focal point should be the code, no need for all these extra words"). One
// short heading, the code large in its own box, one line on where to type it, a quiet link for this device, one line of
// small print. Light and dark: colours are inline (light) plus classes that Apple Mail, iOS Mail and Outlook switch to
// dark ([data-ogsc]/[data-ogsb] for Outlook's own rewrite); Gmail ignores both and inverts the light colours itself, so
// the light palette has no colour-on-colour except the code box, which reads either way. No images, no tracking.
const L = { bg: "#f4f5f7", card: "#ffffff", line: "#e5e7eb", head: "#0b1220", text: "#4b5563", mute: "#8a93a0", accent: "#0e8a7b", box: "#f1f5f4", boxLine: "#d7e6e2" };
const D = { bg: "#0b0d12", card: "#14171f", line: "#262b38", head: "#f4f6f8", text: "#b8c0cb", mute: "#7d8693", accent: "#3ddccb", box: "#0f2724", boxLine: "#1e4a44" };
const dark = (pre: string) => `${pre} .a-bg{background:${D.bg} !important}${pre} .a-card{background:${D.card} !important;border-color:${D.line} !important}${pre} .a-head{color:${D.head} !important}${pre} .a-text{color:${D.text} !important}${pre} .a-mute{color:${D.mute} !important}${pre} .a-link{color:${D.accent} !important}${pre} .a-box{background:${D.box} !important;border-color:${D.boxLine} !important}${pre} .a-code{color:${D.head} !important}`;
const CSS = `:root{color-scheme:light dark;supported-color-schemes:light dark}@media (prefers-color-scheme:dark){${dark("")}}${dark("[data-ogsc]")}${dark("[data-ogsb]")}@media (max-width:480px){.a-pad{padding:30px 22px 28px !important}.a-code{font-size:38px !important;letter-spacing:8px !important}}`;
const escH = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function codeEmail(o: { to: string; userId: string | null; kind: string; subject: string; heading: string; lead: string; code?: string; link?: string; button: string; preheader: string }): AuthMail {
  const code = (o.code ?? "").trim();
  const ignore = "Didn't ask for this? You can ignore this email.";
  const text = [o.heading, ...(code ? [code] : []), o.lead, ...(o.link ? [`${o.button}: ${o.link}`] : []), ignore].join("\n\n");
  const font = "-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif";
  const mono = "'SF Mono',SFMono-Regular,Menlo,Consolas,'Liberation Mono',monospace";
  const codeBlock = code
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:22px 0 18px"><tr><td align="center" class="a-box" style="background:${L.box};border:1px solid ${L.boxLine};border-radius:16px;padding:22px 12px"><div class="a-code" style="font-family:${mono};font-size:44px;line-height:1;font-weight:700;letter-spacing:12px;padding-left:12px;color:${L.head}">${escH(code)}</div></td></tr></table>`
    : "";
  const link = o.link
    ? (code
      ? `<p class="a-mute" style="margin:0;font-size:14px;line-height:1.5;color:${L.mute}">On this device? <a href="${escH(o.link)}" class="a-link" style="color:${L.accent};font-weight:600;text-decoration:none">${escH(o.button)}&nbsp;&rarr;</a></p>`
      : `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:22px 0 4px"><tr><td style="border-radius:12px;background:${L.accent}"><a href="${escH(o.link)}" style="display:inline-block;padding:14px 26px;font-family:${font};font-size:15px;font-weight:700;color:#ffffff;text-decoration:none;border-radius:12px">${escH(o.button)}&nbsp;&rarr;</a></td></tr></table>`)
    : "";
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark"><title>${escH(o.subject)}</title><style>${CSS}</style></head>
<body class="a-bg" style="margin:0;padding:0;background:${L.bg}">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">${escH(o.preheader)}&#8199;&#847;&#8199;&#847;&#8199;&#847;&#8199;&#847;&#8199;&#847;&#8199;&#847;</div>
<table role="presentation" class="a-bg" width="100%" cellpadding="0" cellspacing="0" style="background:${L.bg}"><tr><td align="center" style="padding:36px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:460px">
<tr><td align="center" class="a-head" style="padding:0 0 18px;font-family:${font};font-size:22px;font-weight:800;letter-spacing:-0.6px;color:${L.head}">clone<span class="a-link" style="color:${L.accent}">8</span></td></tr>
<tr><td align="center" class="a-card a-pad" style="background:${L.card};border:1px solid ${L.line};border-radius:20px;padding:36px 32px 32px;font-family:${font};text-align:center">
<h1 class="a-head" style="margin:0;font-size:22px;line-height:1.3;font-weight:700;letter-spacing:-0.3px;color:${L.head}">${escH(o.heading)}</h1>
${codeBlock}<p class="a-text" style="margin:${code ? "0 0 22px" : "12px 0 0"};font-size:15px;line-height:1.55;color:${L.text}">${escH(o.lead)}</p>
${link}
</td></tr>
<tr><td align="center" class="a-mute" style="padding:18px 16px 0;font-family:${font};font-size:12px;line-height:1.6;color:${L.mute}">${escH(ignore)}</td></tr>
</table></td></tr></table></body></html>`;
  return { to: o.to, subject: o.subject, text, html, kind: o.kind, userId: o.userId };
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
    if (to && d.token_hash_new) out.push(codeEmail({ to, userId, kind: "auth_email_change", subject: "Confirm your Clone8 email change", heading: "Confirm your email change", lead: `Enter this code to change your email to ${newTo || "a new address"}.`, code: d.token, link: link(d.token_hash_new), button: "Confirm the change", preheader: "Confirm your email change" }));
    if (newTo && d.token_hash) out.push(codeEmail({ to: newTo, userId, kind: "auth_email_change", subject: "Confirm your new Clone8 email", heading: "Confirm your new email", lead: "Enter this code to confirm this address for your Clone8 account.", code: d.token_new || d.token, link: link(d.token_hash), button: "Confirm this email", preheader: "Confirm your new email" }));
    if (!out.length) throw new Error("auth_email_bad_payload");
    return out;
  }
  if (!to || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)) throw new Error("auth_email_bad_payload");
  const code = d.token;
  const subj = (s: string) => (code ? `${code} is your Clone8 code` : s);
  switch (type) {
    case "magiclink":
    case "email":
      return [codeEmail({ to, userId, kind: "auth_sign_in", subject: subj("Your Clone8 sign-in link"), heading: "Your Clone8 sign-in code", lead: "Enter it where you asked to sign in. It works once, for 1 hour.", code, link: link(d.token_hash, type === "email" ? "magiclink" : type), button: "Sign in with a link", preheader: code ? `Your code is ${code}` : "Your sign-in link" })];
    case "signup":
      return [codeEmail({ to, userId, kind: "auth_signup", subject: subj("Confirm your Clone8 email"), heading: "Your Clone8 code", lead: "Enter it where you signed up to confirm your email. It works once, for 1 hour.", code, link: link(d.token_hash), button: "Confirm with a link", preheader: code ? `Your code is ${code}` : "Confirm your email" })];
    case "invite":
      return [codeEmail({ to, userId, kind: "auth_invite", subject: "You're invited to Clone8", heading: "You're invited to Clone8", lead: "Accept to set up your account.", code: undefined, link: link(d.token_hash), button: "Accept the invitation", preheader: "Accept your invitation" })];
    case "recovery":
      return [codeEmail({ to, userId, kind: "auth_recovery", subject: subj("Reset your Clone8 password"), heading: "Your password reset code", lead: "Enter it where you asked to reset your password. It works once, for 1 hour.", code, link: link(d.token_hash), button: "Reset with a link", preheader: code ? `Your code is ${code}` : "Reset your password" })];
    case "reauthentication":
      return [codeEmail({ to, userId, kind: "auth_reauth", subject: subj("Your Clone8 code"), heading: "Your Clone8 code", lead: "Enter it to confirm the change you asked for. It works once, for 1 hour.", code, link: undefined, button: "", preheader: code ? `Your code is ${code}` : "Your code" })];
    default: {
      // the "…_notification" notices (password changed, identity linked…), sent only if switched on in Supabase
      const what = type.replace(/_notification$/, "").replace(/_/g, " ").trim() || "account change";
      const r = renderEmail({ preheader: `Your Clone8 account: ${what}`, eyebrow: "Clone8", heading: "A change to your account", paragraphs: [`Your Clone8 account had this change: ${what}.`, "If it was not you, reply to this email and we will help."] });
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
