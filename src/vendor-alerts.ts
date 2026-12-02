// Alerts to the owner when a paid service Clone8 depends on runs dry (Nov 16 2026). ScrapeCreators' credits ran out at
// 04:01 PT that day; every pasted YouTube link in Clips failed with "listing could not be read (402)" and the live
// stats cron logged "credits_exhausted" every 15 minutes, and nobody knew until the owner hit it 8 hours later.
//
// ScrapeCreators reports the balance left on its answers (`credits_remaining`), so every call it already answers is
// a free reading: below SCRAPECREATORS_LOW_CREDITS (default 2,000, about 3 days at mid-November use) one email a day;
// a 402 (out) or 401 (the key refused) one email every 6 hours. Most ScrapeCreators callers (live stats, imports, the
// performance page, the assistant) do not report here, so every hour that Clips has not had an answer, the watch asks
// the balance route itself (1 credit a call per its docs: at most 24 a day). The emails go to STUDIO_ALERT_EMAIL, or
// support@clone8.io. Off without RESEND_API_KEY (the send is a logged no-op). Never throws.
import { sendMail, SUPPORT_EMAIL, type MailDeps } from "./studio-mail.js";

type Env = Record<string, string | undefined>;
const sent = new Map<string, number>();
const HOUR = 3_600_000;

/** One email to the owner per `key` per `everyMs` (kept in memory: a restart may send one more). */
export async function ownerAlert(key: string, subject: string, text: string, everyMs: number, deps: MailDeps & { now?: () => number } = {}): Promise<boolean> {
  const now = (deps.now ?? Date.now)(), last = sent.get(key);
  if (last != null && now - last < everyMs) return false;
  sent.set(key, now);
  const env = deps.env ?? process.env, log = deps.log ?? ((l: string) => console.log(l));
  log(`[alert] ${subject}`);
  try { await sendMail({ to: env.STUDIO_ALERT_EMAIL || SUPPORT_EMAIL, subject, text, kind: "owner_alert" }, deps); return true; }
  catch (e: any) { log(`[alert] not sent: ${String(e?.message ?? e).slice(0, 120)}`); return false; }
}
export function resetAlertsForTests() { sent.clear(); lastSeen = 0; lastBalance = null; elevenLast = null; }

let lastSeen = 0;
let lastBalance: number | null = null;
/** The balance last read (null before any answer said it). */
export const scrapeCreatorsBalance = () => lastBalance;
export const lowCreditsLine = (env: Env) => { const n = Number(env.SCRAPECREATORS_LOW_CREDITS); return Number.isFinite(n) && n >= 0 ? n : 2000; };

/** Called with every ScrapeCreators answer (its HTTP status, and the parsed body when there is one). */
export function noteScrapeCreators(status: number, body: any, deps: MailDeps & { now?: () => number; where?: string } = {}): void {
  const env = deps.env ?? process.env, where = deps.where ?? "a call";
  if (status > 0) lastSeen = (deps.now ?? Date.now)();
  if (status === 402) {
    void ownerAlert("scrapecreators_out", "ScrapeCreators credits have run out",
      `ScrapeCreators answered 402 (no credits left) to ${where}.\n\nUntil it is topped up: Clips reads pasted YouTube links through yt-dlp instead (slower, through the proxy), the live stats and the leader refresh stop, and account imports fail.\n\nTop up in the ScrapeCreators dashboard. This email repeats every 6 hours while it lasts.`, 6 * HOUR, deps);
    return;
  }
  if (status === 401) {
    void ownerAlert("scrapecreators_key", "ScrapeCreators refused our API key",
      `ScrapeCreators answered 401 (the key was refused) to ${where}. Check SCRAPECREATORS_API_KEY on the Render services. This email repeats every 6 hours while it lasts.`, 6 * HOUR, deps);
    return;
  }
  const left = Number(body?.credits_remaining);
  if (status >= 200 && status < 300 && Number.isFinite(left)) {
    lastBalance = left;
    const line = lowCreditsLine(env);
    if (left < line) void ownerAlert("scrapecreators_low", `ScrapeCreators credits are low (${Math.round(left).toLocaleString("en-US")} left)`,
      `ScrapeCreators has ${Math.round(left).toLocaleString("en-US")} credits left (the alert line is ${line.toLocaleString("en-US")}).\n\nWhen they run out, Clips falls back to slower link reads, and the live stats, leader refresh and account imports stop. Top up in the ScrapeCreators dashboard. This email repeats once a day while the balance is under the line.`, 24 * HOUR, deps);
  }
}

/** Every hour: unless a Clips call was answered in the last 50 minutes, ask the balance route (1 credit). Off without a key. */
export function startScrapeCreatorsWatch(deps: MailDeps & { now?: () => number } = {}): ReturnType<typeof setInterval> | null {
  const env = deps.env ?? process.env;
  if (!env.SCRAPECREATORS_API_KEY || env.SCRAPECREATORS_WATCH === "off") return null;
  const tick = async () => {
    if ((deps.now ?? Date.now)() - lastSeen < 50 * 60_000) return;
    const r = await (deps.fetch ?? fetch)("https://api.scrapecreators.com/v1/account/credit-balance", { headers: { "x-api-key": env.SCRAPECREATORS_API_KEY!, accept: "application/json" }, signal: AbortSignal.timeout(30_000) }).catch(() => null);
    if (!r) return;
    noteScrapeCreators(r.status, await r.json().catch(() => null), { ...deps, where: "the balance check" });
  };
  const t = setInterval(() => { void tick().catch(() => undefined); }, HOUR);
  t.unref?.();
  setTimeout(() => { void tick().catch(() => undefined); }, 60_000).unref?.();
  return t;
}

// ---------------------------------------------------------------------------------------------------
// ElevenLabs (Dec 1 2026): the account ran to 2,271 of 607,544 credits with 8 days to its renewal; big speech-to-text
// requests were refused (401 quota_exceeded) while small ones went through, and the first sign was a customer's failed
// Clips run. Everything that hears or speaks uses it: Clips, Captions, Live Clips, Stories narration, the voice tools,
// ads, Hooks, TikTok Shop checks. So: every hour the watch reads the subscription (a free call) and, when less than
// ELEVENLABS_LOW_SHARE of the period's credits is left (default 0.15), emails once a day; when a call is refused for
// credits, one email every 6 hours. Speech-to-text falls back to Groq meanwhile (studio-stt.ts hearWords).
// ---------------------------------------------------------------------------------------------------
export const elevenLowShare = (env: Env) => { const n = Number(env.ELEVENLABS_LOW_SHARE); return Number.isFinite(n) && n > 0 && n < 1 ? n : 0.15; };
let elevenLast: { used: number; limit: number; resets: string | null } | null = null;
/** The last reading of the ElevenLabs balance (null before the first). */
export const elevenLabsBalance = () => elevenLast;
const fmt = (n: number) => Math.round(n).toLocaleString("en-US");

/** A call was refused for credits (studio-eleven.ts). */
export function noteElevenLabsOut(why: string, deps: MailDeps & { now?: () => number } = {}): void {
  void ownerAlert("elevenlabs_out", "ElevenLabs credits have run out",
    `ElevenLabs refused a request for its credits (${why}).\n\nUntil it is topped up: Clips and Captions hear speech through the backup service (words only: no speakers or laughs, a bit weaker where people talk over each other); Stories narration, the voice tools, ads, Hooks and TikTok Shop sound fail and are refunded.\n\nTop up or raise the plan in ElevenLabs (Subscription), or switch on usage-based billing. This email repeats every 6 hours while it lasts.`, 6 * HOUR, deps);
}

/** One reading of GET /v1/user/subscription: emails when the share left is under the line. */
export async function checkElevenLabs(deps: MailDeps & { now?: () => number; fetch?: typeof fetch } = {}): Promise<void> {
  const env = deps.env ?? process.env, key = env.ELEVENLABS_API_KEY, log = deps.log ?? ((l: string) => console.log(l));
  if (!key) return;
  const r = await (deps.fetch ?? fetch)("https://api.elevenlabs.io/v1/user/subscription", { headers: { "xi-api-key": key, accept: "application/json" }, signal: AbortSignal.timeout(30_000) }).catch(() => null);
  if (!r) return;
  if (!r.ok) {
    const why = (await r.text().catch(() => "")).replace(/\s+/g, " ").slice(0, 160);
    // (a key without the user_read scope cannot see the balance: say so once a day rather than guess)
    if (r.status === 401 || r.status === 403) void ownerAlert("elevenlabs_watch_key", "Can't read the ElevenLabs balance", `The ElevenLabs balance check was refused (${r.status}: ${why}). If the key is restricted, give it "User: read" in ElevenLabs (Developers, API keys) so Clone8 can warn you before the credits run out.`, 24 * HOUR, deps);
    else log(`[elevenlabs-watch] ${r.status} ${why}`);
    return;
  }
  const b: any = await r.json().catch(() => null);
  const used = Number(b?.character_count), limit = Number(b?.character_limit);
  if (!Number.isFinite(used) || !Number.isFinite(limit) || limit <= 0) return;
  const resetUnix = Number(b?.next_character_count_reset_unix);
  const resets = Number.isFinite(resetUnix) && resetUnix > 0 ? new Date(resetUnix * 1000).toISOString().slice(0, 10) : null;
  elevenLast = { used, limit, resets };
  const left = Math.max(0, limit - used), line = elevenLowShare(env);
  if (left / limit < line) void ownerAlert("elevenlabs_low", `ElevenLabs credits are low (${fmt(left)} of ${fmt(limit)} left)`,
    `ElevenLabs has ${fmt(left)} of this period's ${fmt(limit)} credits left (${Math.round((left / limit) * 1000) / 10} %; the alert line is ${Math.round(line * 100)} %)${resets ? `, and the plan renews on ${resets}` : ""}.\n\nWhen they run out, Clips and Captions fall back to the backup speech-to-text (no speakers or laughs) and Stories narration, the voice tools, ads, Hooks and TikTok Shop sound fail. Top up, raise the plan, or switch on usage-based billing in ElevenLabs. This email repeats once a day while the balance is under the line.`, 24 * HOUR, deps);
}

/** Every hour (and a minute after start). Off without a key or with ELEVENLABS_WATCH=off. */
export function startElevenLabsWatch(deps: MailDeps & { now?: () => number; fetch?: typeof fetch } = {}): ReturnType<typeof setInterval> | null {
  const env = deps.env ?? process.env;
  if (!env.ELEVENLABS_API_KEY || env.ELEVENLABS_WATCH === "off") return null;
  const t = setInterval(() => { void checkElevenLabs(deps).catch(() => undefined); }, HOUR);
  t.unref?.();
  setTimeout(() => { void checkElevenLabs(deps).catch(() => undefined); }, 90_000).unref?.();
  return t;
}
