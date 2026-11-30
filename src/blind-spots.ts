// The daily tracker, step 3 (owner, Nov 28 2026): the three things the numbers could not see.
//
//  a. clone8.io visitors. The site sends one small beacon per page opened and one when a visitor presses a link into
//     the app (POST /api/public/site-visit). Counts only: no cookie, no visitor id, no IP address kept. The country is
//     the two-letter code Render's edge names on the request. Rows land in studio_site_visits
//     (migrations/20261211000000_studio_site_visits.sql). Switch: STUDIO_SITE_VISITS=off.
//  b. Campaign tags. The utm_* tags already travel from the site through sign-up (onboarding.attribution). sourceOf and
//     campaignOf give a visit and a sign-up the same name, so the tracker can put them on one line.
//  c. Asking why. One optional question at three moments (left the plans without choosing, after a top-up, after an
//     extra social account): POST /api/studio/why keeps the answer as a studio_events row (kind "feature", name
//     "why_<moment>"). A cancel also records how many credits were left and the last tool used (cancelContext).
import express, { type Express } from "express";
import type { SupabaseClient } from "@supabase/supabase-js";
import { countryFromRequest } from "./studio-geo.js";
import { deviceOf } from "./studio-affiliates.js";
import { recordEvent } from "./studio-events.js";

type Env = Record<string, string | undefined>;

// ---------------------------------------------------------------------------------------------------
// One name per source, the same for a site visit and a sign-up
// ---------------------------------------------------------------------------------------------------
const SOURCES: Array<[RegExp, string]> = [
  [/^(ig|insta|instagram)$|(^|\.)instagram\.com$/, "instagram"], [/^(tt|tiktok)$|(^|\.)tiktok\.com$/, "tiktok"],
  [/^(yt|youtube)$|(^|\.)youtube\.com$|^youtu\.be$/, "youtube"], [/^(fb|facebook|meta)$|(^|\.)facebook\.com$|^fb\.(com|me)$/, "facebook"],
  [/^(x|twitter)$|^t\.co$|(^|\.)(x|twitter)\.com$/, "x"], [/(^|\.)google\.[a-z.]{2,6}$|^google$|^com\.google\.android\.googlequicksearchbox$/, "google"], [/(^|\.)bing\.com$/, "bing"], [/(^|\.)yahoo\.com$/, "yahoo"], [/(^|\.)duckduckgo\.com$/, "duckduckgo"],
  [/^chatgpt$|(^|\.)(chatgpt|openai)\.com$/, "chatgpt"], [/(^|\.)reddit\.com$|^reddit$/, "reddit"], [/(^|\.)(discord\.com|discord\.gg|discordapp\.com)$|^discord$/, "discord"],
  [/(^|\.)whop\.com$|^whop$/, "whop"], [/(^|\.)linktr\.ee$|(^|\.)beacons\.ai$/, "link page"],
];
const OURS = /(^|\.)clone8\.io$|^tradvio-reels\.vercel\.app$/;
/** Where someone came from: the campaign tag when the link carried one, else the site that sent them, else "direct". */
export function sourceOf(a: { utm_source?: string | null; ref?: string | null } | null | undefined): string {
  const raw = String(a?.utm_source || a?.ref || "").trim().toLowerCase().replace(/^www\./, "").replace(/^(l|lm|m|out)\./, "");
  if (!raw || OURS.test(raw)) return "direct";
  for (const [re, name] of SOURCES) if (re.test(raw)) return name;
  return raw.slice(0, 40);
}
/** A tagged link's full name ("instagram · account · post"), or null when the link carried no tag. */
export function campaignOf(a: { utm_source?: string | null; utm_campaign?: string | null; utm_content?: string | null } | null | undefined): string | null {
  if (!a?.utm_source) return null;
  return [sourceOf(a), a.utm_campaign || "-", a.utm_content || "-"].map((s) => String(s).trim().toLowerCase().slice(0, 40)).join(" · ");
}

// ---------------------------------------------------------------------------------------------------
// a. Site visits
// ---------------------------------------------------------------------------------------------------
export type SiteVisit = { event: "view" | "to_app"; entry: boolean; path: string; ref: string | null; utm_source: string | null; utm_medium: string | null; utm_campaign: string | null; utm_content: string | null; aff: string | null };
const tag = (v: unknown) => { const t = typeof v === "string" ? v.replace(/[^\w .:/@+-]/g, "").trim().slice(0, 80) : ""; return t || null; };
/** A beacon's body (JSON sent as text), or null when it is not one of ours. */
export function visitInput(body: unknown): SiteVisit | null {
  let b: any = body;
  if (typeof b === "string") { try { b = JSON.parse(b); } catch { return null; } }
  if (!b || typeof b !== "object") return null;
  const event = b.event === "to_app" ? "to_app" : b.event === "view" ? "view" : null; if (!event) return null;
  const path = typeof b.path === "string" && /^\/[A-Za-z0-9/_.-]{0,79}$/.test(b.path) ? b.path.replace(/\/+$/, "").replace(/\.html$/, "") || "/" : null; if (!path) return null;
  const ref = typeof b.ref === "string" && /^[a-z0-9.-]{3,100}$/i.test(b.ref) ? b.ref.toLowerCase().replace(/^www\./, "") : null;
  const aff = typeof b.aff === "string" && /^[a-z0-9][a-z0-9-]{2,31}$/.test(b.aff) ? b.aff : null;
  return { event, entry: event === "view" && b.entry === true, path, ref, utm_source: tag(b.utm_source), utm_medium: tag(b.utm_medium), utm_campaign: tag(b.utm_campaign), utm_content: tag(b.utm_content), aff };
}
const BOT = /bot|crawl|spider|slurp|headless|lighthouse|pagespeed|preview|monitor|facebookexternalhit|whatsapp|curl|wget|python|node-fetch|axios/i;

// ---------------------------------------------------------------------------------------------------
// c. Asking why
// ---------------------------------------------------------------------------------------------------
export const WHY: Record<string, readonly string[]> = {
  plans_exit: ["price", "try_first", "not_sure_fit", "just_looking", "payment_method", "other", "skipped"],
  topup: ["finish_project", "more_clips", "try_tool", "ran_out", "other", "skipped"],
  extra_account: ["more_own_accounts", "client_accounts", "new_network", "other", "skipped"],
};
export function whyInput(body: any): { moment: string; answer: string; text: string | null } | null {
  const moment = typeof body?.moment === "string" && WHY[body.moment] ? body.moment : null; if (!moment) return null;
  const answer = typeof body?.answer === "string" && WHY[moment].includes(body.answer) ? body.answer : null; if (!answer) return null;
  const text = typeof body?.text === "string" ? body.text.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 280) : "";
  return { moment, answer, text: text || null };
}

/** What a person had when they scheduled a cancel: credits left, the last tool they ran, runs in the last 30 days.
 *  Best effort: a failed read leaves the cancel recorded without it. */
export async function cancelContext(sb: SupabaseClient, userId: string, now = Date.now()): Promise<Record<string, any>> {
  try {
    const [bal, jobs] = await Promise.all([
      sb.rpc("studio_balance", { p_user: userId }),
      sb.from("studio_jobs").select("tool,created_at").eq("user_id", userId).gte("created_at", new Date(now - 30 * 86400_000).toISOString()).order("created_at", { ascending: false }).limit(500),
    ]);
    const list = (jobs.data ?? []) as Array<{ tool: string }>;
    return { ...(bal.error ? {} : { credits_left: Number(bal.data ?? 0) }), ...(jobs.error ? {} : { last_tool: list[0]?.tool ?? null, runs_30d: list.length }) };
  } catch { return {}; }
}

export function registerBlindSpots(app: Express, sbFn: () => SupabaseClient, deps: { env?: Env; now?: () => number; requireUser?: (req: any, res: any) => string | null } = {}) {
  const env = deps.env ?? process.env, now = deps.now ?? Date.now;
  const perIp = new Map<string, { at: number; n: number }>();
  let warned = false;
  // Public (no account), small, always 204 at once: a page never waits on it or learns anything from it.
  app.post("/api/public/site-visit", express.text({ type: "*/*", limit: "2kb" }), async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.status(204).end();
    try {
      if (env.STUDIO_SITE_VISITS === "off") return;
      const ua = String(req.headers["user-agent"] ?? ""); if (!ua || BOT.test(ua)) return;
      const t = now(), ip = String(req.headers["x-forwarded-for"] ?? req.socket?.remoteAddress ?? "").split(",")[0].trim();
      const w = perIp.get(ip); if (!w || t - w.at > 60_000) perIp.set(ip, { at: t, n: 1 }); else if (++w.n > 40) return;
      if (perIp.size > 20000) perIp.clear();
      const v = visitInput(req.body); if (!v) return;
      const ins = await sbFn().from("studio_site_visits").insert({ ...v, country: countryFromRequest(req as any), device: deviceOf(ua).device, browser: deviceOf(ua).browser });
      if (ins.error && !warned) { warned = true; console.log(`[site-visit] not saved (${String(ins.error.message).slice(0, 140)}); further failures are silent`); }
    } catch (e: any) { if (!warned) { warned = true; console.log(`[site-visit] ${String(e?.message ?? e).slice(0, 140)}`); } }
  });

  const perUser = new Map<string, { at: number; n: number }>();
  app.post("/api/studio/why", (req, res) => {
    const u = deps.requireUser?.(req, res); if (!u) return;
    const w = whyInput(req.body); if (!w) return res.status(400).json({ error: "invalid_answer" });
    const t = now(), lim = perUser.get(u); if (!lim || t - lim.at > 60_000) perUser.set(u, { at: t, n: 1 }); else if (++lim.n > 6) return res.status(202).json({ kept: false });
    if (perUser.size > 5000) perUser.clear();
    // the words a person typed stay in our own table; only the chosen answer goes on to product analytics
    recordEvent({ user_id: u, kind: "feature", name: `why_${w.moment}`, props: { answer: w.answer }, ...(w.text ? { own: { text: w.text } } : {}) });
    res.status(202).json({ kept: true });
  });
}
