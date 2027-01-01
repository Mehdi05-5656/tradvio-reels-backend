// Content performance (owner's thread, Nov 18 2026): the organic accounts that post for Clone8, their videos, hourly
// public-metric snapshots, and which videos brought sign-ups and paying users. Owner-only, read by the admin panel's
// Content tab (routes in studio-content-perf-routes.ts; tables in migrations/20261125000000_studio_content_perf.sql).
//
// The owner's rule: counting starts at our first snapshot. Each video keeps its first reading as a baseline and every
// number is latest minus baseline; an account carries tracking_since; a video posted before that is "pre-tracking",
// still read (it costs nothing extra, the page comes in one call) but left out of totals unless asked for.
//
// Collect: one public-data page per account (the newest ~12 Instagram or ~30 TikTok videos) through ScrapeCreators,
// hourly while the account has a video under 48 hours old, every 4 hours otherwise; followers once a day. The parsers
// are the ones studio-performance.ts already uses for people's own accounts. Every call is booked in the ledger.
//
// Compute: pure arithmetic over the rows (summarize()), tested without a database: gains per video and per day from the
// snapshots, sign-ups and payers from studio_customers with the account they named at sign-up (stated), the account in
// a link's utm_source (link), and the cost figures the owner enters.
import type { SupabaseClient } from "@supabase/supabase-js";
import { OVERHEAD } from "./studio-pricing.js";
import { recordEvent } from "./studio-events.js";
import { noteScrapeCreators, ownerAlert } from "./vendor-alerts.js";
import { MonidError, monidInstagramReels, monidTikTokIds, ttSources } from "./monid.js";
import { parseInstagramPosts, parseTikTokPosts, parseYouTubeShorts, tiktokVideosPath, instagramReelsPath, type PerfPost } from "./studio-performance.js";
import { discountReadings, isExcluded, type SpikeFlagRow } from "./studio-content-spikes.js";
import type { FeatureMeta } from "./studio-content-features.js";
import { attribute, typedHandle, type Attribution } from "./studio-content-attribution.js";
import { accountThemes, summarizeSales, kindOfTool, themeOfVideo, wantOf, type BuyerInfo, type CreatorPayRow, type SaleRow, type SalesSummary } from "./studio-content-sales.js";

export const PLATFORMS = ["tiktok", "instagram", "youtube"] as const;
export type Platform = (typeof PLATFORMS)[number];
/** What a video can market. Shown in this order; "none" is a video that sells nothing (a creator's own content). */
export const FEATURES: Array<[string, string]> = [["stories", "Build Stories"], ["town", "In This Town"], ["cartoon", "Cartoon Channel"], ["sekai", "SEKAI"], ["swap", "Swap"], ["clips", "Clips"], ["reshoot", "Reshoot"], ["motivation", "Motivation"], ["signature", "Signature"], ["films", "Films"], ["kage", "Kage"], ["captions", "Captions"], ["blueprint", "Blueprint"], ["influencer", "AI Influencer"], ["other", "Other Clone8"], ["none", "Not Clone8"]];
export const FEATURE_IDS = new Set(FEATURES.map((f) => f[0]));

export const HOUR = 3600_000, DAY = 86400_000;
/** Hourly while a video is under this old; every 4 hours otherwise. Followers once a day. */
export const FRESH_MS = 48 * HOUR, HOT_INTERVAL_MS = HOUR, QUIET_INTERVAL_MS = 4 * HOUR, PROFILE_INTERVAL_MS = 20 * HOUR;
/** Every video the account ever posted is read on the first pull and once a day after (the deep read, up to DEEP_PAGES
 *  pages); the hourly pulls read the newest HOT_PAGES pages, where the moving videos are. The owner's rule (Nov 18 2026):
 *  every video is tracked from day one, old ones included; only the views they had before our first reading are unused. */
// Dec 15 2026: every 6 hours, not once a day. Accounts posting 9 a day push a moving reel out of the newest pages within a
// day (@berghustles' 88K reel was last read Dec 12 at 55K), so its views were only caught by this read.
export const DEEP_INTERVAL_MS = 6 * HOUR, DEEP_PAGES = 25, HOT_PAGES = 2;
/** A full read that brings back under this share of the videos already stored stopped early (an empty page mid-way):
 *  it is asked again the next hour instead of counting as done. */
export const DEEP_SHORT_SHARE = 0.8;
/** An account the platform says does not exist (Dec 21 2026: ten TikTok accounts banned in one morning, under review): after
 *  MISSING_AFTER not-found reads in a row it is "banned or under review", read every MISSING_INTERVAL_MS to see whether it
 *  comes back (one call each, about $0.015 a day per account), and the owner hears by email the hour one is back. */
export const MISSING_AFTER = 3, MISSING_INTERVAL_MS = 3 * HOUR;
export const isMissing = (a: { missing_reads?: number | null }) => (a.missing_reads ?? 0) >= MISSING_AFTER;
/** Two readings further apart than this: the gain between them is spread over the gap, not put on the later reading's hour. */
export const SPREAD_GAP_MS = 6 * HOUR;
const SC = "https://api.scrapecreators.com";
const COUNTS = ["views", "likes", "comments", "shares", "saves"] as const;
type Counts = Record<(typeof COUNTS)[number], number | null>;

export type Deps = { env?: Record<string, string | undefined>; fetch?: typeof fetch; log?: (s: string) => void; now?: () => number; retryMs?: number };
export type AccountRow = {
  id: string; platform: Platform; handle: string; url: string | null; display_name: string | null; owner_kind: "ours" | "creator";
  cost_usd_per_video: number | null; cost_usd_per_month: number | null; default_feature: string | null; enabled: boolean;
  tracking_since: string | null; followers: number | null; avatar_key: string | null; latest_posted_at: string | null;
  last_pulled_at: string | null; last_profile_at: string | null; last_deep_at?: string | null; last_status: string | null; last_error: string | null;
  /** count the views a video already had at our first reading (an account that only ever posted for Clone8): those views
   *  sit on the day the video was posted; off, a video counts from its first reading only (the default) */
  count_history?: boolean | null;
  /** not-found reads in a row, since when, and when a missing account last came back (migration 20261221000004) */
  missing_reads?: number | null; missing_since?: string | null; back_at?: string | null;
};
export const VIDEO_COLUMNS = "id,account_id,platform,platform_post_id,url,caption,posted_at,duration_s,thumb_key,first_seen_at,pre_tracking,base_views,base_likes,base_comments,base_shares,base_saves,views,likes,comments,shares,saves,latest_at,tags,tag_source,tag_usd,cost_usd,variant_of,hidden,created_at,updated_at,feature_meta";
export type VideoRow = {
  id: string; account_id: string; platform: string; platform_post_id: string; url: string; caption: string | null; posted_at: string | null; duration_s: number | null;
  thumb_key: string | null; first_seen_at: string; pre_tracking: boolean;
  base_views: number | null; base_likes: number | null; base_comments: number | null; base_shares: number | null; base_saves: number | null;
  views: number | null; likes: number | null; comments: number | null; shares: number | null; saves: number | null; latest_at: string | null;
  tags: Record<string, any>; tag_source: string | null; cost_usd: number | null; variant_of: string | null; hidden: boolean;
  /** how its feature label was decided (studio-content-features.ts); null before it was labelled */
  feature_meta?: FeatureMeta | null;
};
export type SnapshotRow = { video_id: string; captured_at: string } & Counts;
export type AccountSnapshotRow = { account_id: string; day: string; followers: number | null };
/** A sign-up as the summary needs it (studio_customers joined with the user's email on the way in). */
export type SignupRow = { user_id: string; created_at: string; heard: string | null; heard_account: string | null; heard_video: string | null; utm_source: string | null; country: string | null; paid: boolean; paid_at: string | null; net_usd: number; internal: boolean;
  /** the answers at sign-up (what they want to make), the plan and the Stripe customer, for the sales section */
  goals?: string[]; wants?: string[]; role?: string | null; plan?: string | null; stripe_customer_id?: string | null; billing_source?: string | null;
  /** what they said they came for (sign-up version 6, one answer) */
  came_for?: string | null;
  /** when they first came to the site; the tool they pressed there before signing up; the first ones they opened after the
   *  questions; the first they made something with (content_first_steps) */
  first_at?: string | null; pressed?: string | null; opened?: string[]; made?: string | null;
  /** the page that sent them, and a partner link's code (proof of the place, unlike the answer) */
  ref?: string | null; aff?: string | null };
/** The sales section's inputs (studio-content-sales.ts): Stripe's charges, the creator pay per month and the tools buyers ran. */
export type SalesInput = { rows: SaleRow[] | null; error?: string | null; creatorPay: { rows: CreatorPayRow[]; ready: boolean }; tools: Map<string, Array<[string, number]>>;
  /** each buyer's tools in the order first run (the Features page: what they bought for) */
  firstTools?: Map<string, string[]>;
  /** who was matched to which video (attributeAsync, worked out with the sales); worked out on the spot when missing */
  attribution?: Attribution };

const num = (v: any) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
const counts = (p: PerfPost): Counts => ({ views: p.views, likes: p.likes, comments: p.comments, shares: p.shares, saves: p.saves });
const sameCounts = (a: Partial<Counts>, b: Counts) => COUNTS.every((k) => num(a[k]) === b[k]);

// ---------------------------------------------------------------------------------------------------
// Reading an account (public data; one page of videos, the profile once a day)
// ---------------------------------------------------------------------------------------------------
async function scGet(deps: Deps, path: string): Promise<any> {
  const key = (deps.env ?? process.env).SCRAPECREATORS_API_KEY;
  if (!key) throw new Error("content_unconfigured");
  const r = await (deps.fetch ?? fetch)(`${SC}${path}`, { headers: { "x-api-key": key, accept: "application/json" }, signal: AbortSignal.timeout(45_000) });
  recordEvent({ kind: "vendor", name: "scrapecreators", usd: OVERHEAD.scrapecreators_usd_per_call, props: { path: path.split("?")[0], status: r.status, use: "content" } });
  const body: any = r.ok ? await r.json().catch(() => null) : null;
  try { noteScrapeCreators(r.status, body, { env: deps.env, fetch: deps.fetch, now: deps.now, where: `content ${path.split("?")[0]}` }); } catch { /* alerts never fail a pull */ }
  if (r.status === 404) throw new Error("account_not_found");
  if (!r.ok) throw new Error(`content_http_${r.status}`);
  if (body?.success === false) throw new Error("content_unsuccessful");
  return body;
}

/** The newest page of an account's videos. The reader now and then answers an account that has videos with an empty page
 *  (Dec 14 2026: one of six Instagram reads); with `retryEmpty` (the account has videos already) an empty first page is asked
 *  once more before it counts. */
/** Where Instagram reel lists come from (CONTENT_IG_SOURCE): "scrapecreators" (default), "monid" (Monid's AnyAPI list,
 *  ScrapeCreators if Monid fails), or "compare" (ScrapeCreators stored; each full read also asks Monid and logs both). */
export function igSource(env: Record<string, string | undefined>): "scrapecreators" | "monid" | "compare" {
  const v = String(env.CONTENT_IG_SOURCE ?? "").trim().toLowerCase();
  return v === "monid" || v === "compare" ? (env.MONID_API_KEY ? v : "scrapecreators") : "scrapecreators";
}
export async function readVideos(deps: Deps, platform: Platform, handle: string, pages = 1, opts: { retryEmpty?: boolean; retryMs?: number; expect?: string[]; onSource?: (n: ReadNote) => void } = {}): Promise<PerfPost[]> {
  const h = encodeURIComponent(handle.replace(/^@/, "")), bare = handle.replace(/^@/, "").toLowerCase(), env = deps.env ?? process.env, log = deps.log ?? console.log;
  let fallback: string | null = null, mError: string | null = null, mDetail: string | null = null;
  const t0 = Date.now();
  if (platform === "instagram" && igSource(env) === "monid") {
    try {
      const got = await monidInstagramReels({ env: deps.env, fetch: deps.fetch, sleep: opts.retryMs != null ? (ms) => new Promise((r) => setTimeout(r, Math.min(ms, opts.retryMs!))) : undefined }, handle, pages);
      // Monid's read must hold the account's newest tracked reels (the ones ScrapeCreators or Monid found before and that
      // were not found gone since): a short or empty list never stands as a reading, ScrapeCreators reads instead
      const ids = new Set(got.map((p) => p.platform_post_id)), gone = goneReels.get(bare) ?? new Set<string>();
      const expect = (opts.expect ?? []).filter((id) => !gone.has(id));
      const missing = expect.filter((id) => !ids.has(id));
      if (!missing.length) { noteMonid(true, env, deps); opts.onSource?.({ kind: "read", source: "monid", route: env.CONTENT_MONID_ROUTE?.trim() || "default", ok: true, videos: got.length, ms: Date.now() - t0 }); return got; }
      fallback = `monid_incomplete`; mDetail = `missing ${missing.length} of the ${expect.length} newest tracked reels (${missing.slice(0, 3).join(", ")})`;
      log(`[content] instagram @${bare} monid read ${got.length} reels but ${mDetail}; read from scrapecreators`);
      const sc = await readVideosSC();
      // reels ScrapeCreators does not have either are gone (deleted or archived): never asked for again
      const scIds = new Set(sc.map((p) => p.platform_post_id));
      for (const id of missing) if (!scIds.has(id)) { gone.add(id); goneReels.set(bare, gone); }
      noteMonid(false, env, deps);
      opts.onSource?.({ kind: "read", source: "scrapecreators", ok: true, fallback, detail: mDetail, videos: sc.length, ms: Date.now() - t0 });
      return sc;
    } catch (e: any) {
      if (fallback) throw e; // ScrapeCreators failed after Monid came back short: the read fails as before
      mError = String(e?.code ?? e?.message ?? e).slice(0, 80);
      mDetail = e instanceof MonidError && e.message && e.message !== e.code ? e.message.slice(0, 200) : null;
      // a "not found" from Monid is checked with ScrapeCreators before the account is marked (one call, worth it)
      fallback = e instanceof MonidError && e.code === "account_not_found" ? "monid_not_found" : "monid_failed";
      log(`[content] instagram @${bare} monid failed (${mError}${mDetail ? `: ${mDetail.slice(0, 120)}` : ""}); read from scrapecreators`);
      noteMonid(false, env, deps, mError, mDetail);
    }
  }
  const finish = (posts: PerfPost[]) => { opts.onSource?.({ kind: "read", source: "scrapecreators", ok: true, fallback, error: mError, detail: mDetail, videos: posts.length, ms: Date.now() - t0 }); return posts; };
  return finish(await readVideosSC());
  async function readVideosSC(): Promise<PerfPost[]> {
  const page = async (cursor: string | null): Promise<{ posts: PerfPost[]; next: string | null }> => {
    if (platform === "tiktok") {
      const r = await scGet(deps, tiktokVideosPath(h, cursor));
      return { posts: parseTikTokPosts(r, handle.replace(/^@/, "")), next: r?.has_more && r?.max_cursor ? String(r.max_cursor) : null };
    }
    if (platform === "instagram") {
      const r = await scGet(deps, instagramReelsPath(h, cursor));
      return { posts: parseInstagramPosts(r), next: r?.paging_info?.more_available && r?.paging_info?.max_id ? String(r.paging_info.max_id) : r?.more_available && r?.next_max_id ? String(r.next_max_id) : null };
    }
    const r = await scGet(deps, `/v1/youtube/channel/shorts?handle=${h}&sort=newest${cursor ? `&continuationToken=${encodeURIComponent(cursor)}` : ""}`);
    return { posts: parseYouTubeShorts(r), next: r?.continuationToken ? String(r.continuationToken) : null };
  };
  const posts: PerfPost[] = [];
  let cursor: string | null = null;
  for (let i = 0; i < pages; i++) {
    let got = await page(cursor);
    // an empty page is asked once more: the first page when the account has videos, any later page always (Dec 15 2026:
    // @berghustles' second page came back empty with "no more", so the full read stopped at 12 of 122 reels)
    if (!got.posts.length && (i > 0 || opts.retryEmpty)) {
      await new Promise((r) => setTimeout(r, opts.retryMs ?? 1500));
      got = await page(cursor);
    }
    posts.push(...got.posts);
    cursor = got.next;
    if (!cursor) break;
    await new Promise((r) => setTimeout(r, 250));
  }
  return posts;
  }
}
/** Reels a short Monid read missed that ScrapeCreators did not have either (deleted or archived), by handle. */
const goneReels = new Map<string, Set<string>>();
export const resetGoneReels = () => goneReels.clear();
/** The last 6 hours of Instagram reads in Monid mode (true = Monid's read stood), for the fallback alert. */
let monidReads: Array<[number, boolean]> = [];
export const resetMonidReads = () => { monidReads = []; };
/** After each Monid-mode read: the owner hears when the wallet is empty (every 6 hours) and when ScrapeCreators had to read
 *  for 30 % or more of 6+ reads in the last 6 hours (every 12 hours). The reads go on either way. */
function noteMonid(ok: boolean, env: Record<string, string | undefined>, deps: Deps, error?: string | null, detail?: string | null): void {
  const now = deps.now?.() ?? Date.now();
  monidReads = monidReads.filter(([t]) => now - t < 6 * HOUR);
  monidReads.push([now, ok]);
  const mail = { env, log: deps.log, fetch: deps.fetch, now: () => now } as any;
  if (error && (/402/.test(error) || /balance|insufficient|credit|fund|wallet/i.test(`${error} ${detail ?? ""}`))) {
    void ownerAlert("monid_wallet", "Monid wallet is empty: Instagram reads went back to ScrapeCreators", `Monid refused a read (${error}${detail ? `: ${detail}` : ""}). Every Instagram read now falls back to ScrapeCreators (about 3.5x the cost) until the wallet is topped up at app.monid.ai. Nothing is lost.`, 6 * HOUR, mail);
  }
  const fell = monidReads.filter(([, x]) => !x).length;
  if (monidReads.length >= 6 && fell / monidReads.length >= 0.3) {
    void ownerAlert("monid_fallbacks", `Monid fell back to ScrapeCreators on ${fell} of ${monidReads.length} Instagram reads (6 h)`, `In the last 6 hours ScrapeCreators had to read ${fell} of ${monidReads.length} Instagram accounts because Monid failed or came back short. The data is complete (ScrapeCreators read them), but the saving is gone while this lasts. The reasons are in content_reads (fallback, error, detail).`, 12 * HOUR, mail);
  }
}
/** Followers, the display name and the avatar. A failure here never fails the pull: the videos matter more. */
export async function readProfile(deps: Deps, platform: Platform, handle: string): Promise<{ followers: number | null; display_name: string | null; avatar_url: string | null } | null> {
  const h = encodeURIComponent(handle.replace(/^@/, ""));
  try {
    if (platform === "tiktok") { const p = await scGet(deps, `/v1/tiktok/profile?handle=${h}`); return { followers: num(p?.stats?.followerCount ?? p?.statsV2?.followerCount ?? p?.user?.followerCount), display_name: p?.user?.nickname ?? null, avatar_url: p?.user?.avatarMedium ?? p?.user?.avatarThumb ?? null }; }
    if (platform === "instagram") { const p = await scGet(deps, `/v1/instagram/profile?handle=${h}`); const u = p?.data?.user ?? p?.user ?? p; return { followers: num(u?.edge_followed_by?.count ?? u?.follower_count), display_name: u?.full_name ?? null, avatar_url: u?.profile_pic_url_hd ?? u?.profile_pic_url ?? null }; }
    const p = await scGet(deps, `/v1/youtube/channel?handle=${h}`); return { followers: num(p?.subscriberCount), display_name: p?.title ?? null, avatar_url: p?.avatar?.image?.sources?.at?.(-1)?.url ?? null };
  } catch { return null; }
}

const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif"];
/** A picture kept in our storage (platform image links expire): https only, an image, 5 MB at most. */
async function keepImage(sb: SupabaseClient, f: typeof fetch, url: string, key: string): Promise<string | null> {
  try {
    if (typeof url !== "string" || new URL(url).protocol !== "https:") return null;
    const r = await f(url, { signal: AbortSignal.timeout(15_000) });
    if (!r.ok) return null;
    const type = String(r.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
    if (!IMAGE_TYPES.includes(type)) return null;
    const buf = Buffer.from(await r.arrayBuffer());
    if (!buf.length || buf.length > 5_000_000) return null;
    const up = await sb.storage.from("studio-outputs").upload(key, buf, { contentType: type, upsert: true });
    return up.error ? null : key;
  } catch { return null; }
}
const safe = (s: string) => s.replace(/[^\w.-]/g, "_").slice(0, 80);

// ---------------------------------------------------------------------------------------------------
// The cadence
// ---------------------------------------------------------------------------------------------------
/** Whether an account is due: never pulled, or an hour (a fresh video) / four hours (quiet) since the last pull; a banned
 *  or under-review account every 3 hours. */
export function isDue(a: Pick<AccountRow, "enabled" | "last_pulled_at" | "latest_posted_at" | "missing_reads">, now: number): boolean {
  if (!a.enabled) return false;
  if (!a.last_pulled_at) return true;
  if (isMissing(a)) return now - Date.parse(a.last_pulled_at) >= MISSING_INTERVAL_MS;
  const hot = a.latest_posted_at ? now - Date.parse(a.latest_posted_at) < FRESH_MS : false;
  return now - Date.parse(a.last_pulled_at) >= (hot ? HOT_INTERVAL_MS : QUIET_INTERVAL_MS);
}

/** Field by field: how a Monid read agrees with ScrapeCreators' read of the same account (Dec 21 2026). Views alone are not
 *  enough before a switch: the Creators view pairs an Instagram post with its TikTok by length (0.15 s), sales match words
 *  in captions, days come from the post time, a new video's picture is kept from its thumbnail, and the spike flags read
 *  likes and comments. */
export type ReaderAgreement = {
  sc: number; monid: number; both: number; monid_only: number; sc_only: number;
  views: number; likes: number; comments: number; caption: number; posted: number; duration: number; duration_monid_whole: number;
  thumb_sc: number; thumb_monid: number; shares_monid: number; saves_monid: number; shares_sc: number; saves_sc: number;
  /** up to 3 reels where a field disagreed, for a look */
  examples: Array<{ id: string; field: string; sc: any; monid: any }>;
};
const within = (x: number | null | undefined, y: number | null | undefined, abs: number, rel: number) => x == null || y == null ? x == null && y == null : Math.abs(x - y) <= Math.max(abs, rel * Math.max(Math.abs(x), Math.abs(y)));
const capKey = (c: string | null | undefined) => String(c ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
export function agreement(sc: PerfPost[], m: PerfPost[]): ReaderAgreement {
  const a = new Map(sc.map((p) => [p.platform_post_id, p])), b = new Map(m.map((p) => [p.platform_post_id, p]));
  const both = [...a.keys()].filter((k) => b.has(k));
  const out: ReaderAgreement = { sc: a.size, monid: b.size, both: both.length, monid_only: [...b.keys()].filter((k) => !a.has(k)).length, sc_only: [...a.keys()].filter((k) => !b.has(k)).length,
    views: 0, likes: 0, comments: 0, caption: 0, posted: 0, duration: 0, duration_monid_whole: 0, thumb_sc: 0, thumb_monid: 0, shares_monid: 0, saves_monid: 0, shares_sc: 0, saves_sc: 0, examples: [] };
  const miss = (id: string, field: string, x: any, y: any) => { if (out.examples.length < 3) out.examples.push({ id, field, sc: x, monid: y }); };
  for (const k of both) {
    const x = a.get(k)!, y = b.get(k)!;
    // counts read seconds apart drift a little: 5 % (at least 20 views, 3 likes, 2 comments)
    if (within(x.views, y.views, 20, 0.05)) out.views++; else miss(k, "views", x.views, y.views);
    if (within(x.likes, y.likes, 3, 0.05)) out.likes++; else miss(k, "likes", x.likes, y.likes);
    if (within(x.comments, y.comments, 2, 0.05)) out.comments++; else miss(k, "comments", x.comments, y.comments);
    if (capKey(x.caption) === capKey(y.caption)) out.caption++; else miss(k, "caption", capKey(x.caption).slice(0, 40), capKey(y.caption).slice(0, 40));
    const tx = x.published_at ? Date.parse(x.published_at) : null, ty = y.published_at ? Date.parse(y.published_at) : null;
    if (tx != null && ty != null ? Math.abs(tx - ty) <= 60_000 : tx == null && ty == null) out.posted++; else miss(k, "posted", x.published_at, y.published_at);
    if (within(x.duration_s, y.duration_s, 0.05, 0)) out.duration++; else miss(k, "duration", x.duration_s, y.duration_s);
    if (y.duration_s != null && Number.isInteger(y.duration_s)) out.duration_monid_whole++;
    if (x.thumb_url) out.thumb_sc++;
    if (y.thumb_url) out.thumb_monid++;
    if (x.shares != null) out.shares_sc++;
    if (y.shares != null) out.shares_monid++;
    if (x.saves != null) out.saves_sc++;
    if (y.saves != null) out.saves_monid++;
  }
  return out;
}
/** The Monid routes to read side by side (CONTENT_MONID_COMPARE_ROUTES, e.g. "default,kiwi"; "default" is AnyAPI's own
 *  choice, quokka today). Unset: the default route only. */
export const compareRoutes = (env: Record<string, string | undefined>): Array<string | null> => {
  const xs = String(env.CONTENT_MONID_COMPARE_ROUTES ?? "").split(",").map((s) => s.trim().toLowerCase()).filter((s) => /^[a-z0-9_-]{1,20}$/.test(s));
  return xs.length ? [...new Set(xs)].map((r) => (r === "default" ? null : r)) : [null];
};
/** Side by side (CONTENT_IG_SOURCE=compare): what Monid reads for the same full read, on each route asked, compared field by
 *  field with ScrapeCreators' read; logged and kept as an event (kind content_compare), never stored as readings. */
export type ReadNote = { kind: "read" | "compare"; source: "scrapecreators" | "monid"; route?: string | null; ok: boolean; fallback?: string | null; error?: string | null; detail?: string | null; videos?: number | null; ms?: number; stats?: any };
export async function compareMonid(deps: Deps, handle: string, sc: PerfPost[], log: (s: string) => void, note: (n: ReadNote) => void = () => {}): Promise<string | null> {
  const h = handle.replace(/^@/, ""), env = deps.env ?? process.env;
  let last: string | null = null;
  for (const route of compareRoutes(env)) {
    const tag = route ?? "default", t0 = Date.now();
    try {
      const m = await monidInstagramReels({ env: deps.env, fetch: deps.fetch, sleep: deps.retryMs != null ? async () => {} : undefined }, handle, DEEP_PAGES, { route, use: "content_compare" });
      const g = agreement(sc, m);
      const line = `[content] compare instagram @${h}${route ? ` (${route})` : ""}: scrapecreators ${g.sc}, monid ${g.monid} (monid only ${g.monid_only}, scrapecreators only ${g.sc_only}); views within 5% on ${g.views} of ${g.both}`
        + `; likes ${g.likes}, comments ${g.comments}, caption ${g.caption}, posted ${g.posted}, length ${g.duration} of ${g.both}; pictures sc ${g.thumb_sc} monid ${g.thumb_monid}; saves monid ${g.saves_monid} sc ${g.saves_sc}, shares monid ${g.shares_monid} sc ${g.shares_sc}`;
      log(line);
      note({ kind: "compare", source: "monid", route: tag, ok: true, videos: g.monid, ms: Date.now() - t0, stats: g });
      last = line;
    } catch (e: any) {
      const words = e instanceof MonidError && e.message && e.message !== e.code ? `: ${e.message.slice(0, 160)}` : "";
      const line = `[content] compare instagram @${h}${route ? ` (${route})` : ""}: monid failed (${String(e?.code ?? e?.message ?? e).slice(0, 80)}${words})`;
      log(line);
      note({ kind: "compare", source: "monid", route: tag, ok: false, ms: Date.now() - t0, error: String(e?.code ?? e?.message ?? e).slice(0, 80), detail: words.slice(2) || null });
      last = line;
    }
  }
  return last;
}

/** TikTok side by side (CONTENT_TT_COMPARE=anyapi,litescrape): what each Monid source finds next to ScrapeCreators' full
 *  read, logged once per source, never stored. Only the latest 3 pages are asked, so "missing" counts the videos
 *  ScrapeCreators has among those as new as the oldest one the source returned. */
export async function compareTikTok(deps: Deps, handle: string, sc: PerfPost[], log: (s: string) => void): Promise<string[]> {
  const lines: string[] = [], h = handle.replace(/^@/, "");
  for (const src of ttSources(deps.env ?? process.env)) {
    try {
      const m = await monidTikTokIds({ env: deps.env, fetch: deps.fetch, sleep: deps.retryMs != null ? async () => {} : undefined }, src, h, 3);
      const a = new Map(sc.map((p) => [p.platform_post_id, p]));
      // ids are time-ordered: compare within the window the source covered
      const oldest = [...m.keys()].reduce((lo, k) => (lo == null || BigInt(k) < BigInt(lo) ? k : lo), null as string | null);
      const window = oldest == null ? [] : [...a.keys()].filter((k) => /^\d+$/.test(k) && BigInt(k) >= BigInt(oldest));
      const missing = window.filter((k) => !m.has(k)).length, extra = [...m.keys()].filter((k) => !a.has(k)).length;
      const both = [...m.keys()].filter((k) => a.has(k));
      const close = both.filter((k) => { const x = a.get(k)!.views ?? 0, y = m.get(k) ?? 0; return Math.abs(x - y) <= Math.max(20, 0.05 * Math.max(x, y)); }).length;
      lines.push(`[content] compare tiktok @${h} ${src}: ${m.size} videos, scrapecreators has ${window.length} as new (${src} missing ${missing}, only in ${src} ${extra}); views within 5% on ${close} of ${both.length}`);
    } catch (e: any) { lines.push(`[content] compare tiktok @${h} ${src}: failed (${String(e?.code ?? e?.message ?? e).slice(0, 80)})`); }
  }
  for (const l of lines) log(l);
  return lines;
}

export type PullResult = { accounts: number; videos_new: number; snapshots: number; errors: string[];
  /** handles marked banned or under review on this pass, and handles that came back */
  missing?: string[]; back?: string[] };

/** Pull every due account (or the ones named), write new videos, changed readings and the daily follower row. */
/** A banned or under-review account read fine again: one email to the owner (per account, at most once a day). */
function noteBack(a: AccountRow, videos: number, now: number, deps: Deps): void {
  const days = a.missing_since ? Math.max(0, Math.round((now - Date.parse(a.missing_since)) / DAY)) : null;
  const where = a.platform === "tiktok" ? "TikTok" : a.platform === "instagram" ? "Instagram" : "YouTube";
  void ownerAlert(`content_back_${a.id}`, `@${a.handle} is back on ${where}`, `@${a.handle} could not be found on ${where}${a.missing_since ? ` from ${new Date(a.missing_since).toUTCString()}` : ""}${days != null ? ` (${days === 0 ? "under a day" : `${days} day${days === 1 ? "" : "s"}`})` : ""}. It read fine again just now with ${videos} videos, and is tracked as usual from here (every hour while it posts).`, DAY, { env: deps.env ?? process.env, log: deps.log, fetch: deps.fetch, now: () => now } as any).catch(() => undefined);
}

export async function pullContent(sb: SupabaseClient, deps: Deps = {}, opts: { force?: boolean; accountIds?: string[] } = {}): Promise<PullResult> {
  const now = deps.now?.() ?? Date.now(), f = deps.fetch ?? fetch, log = deps.log ?? ((s: string) => console.log(s));
  const out: PullResult = { accounts: 0, videos_new: 0, snapshots: 0, errors: [] };
  const q = await sb.from("content_accounts").select("*").eq("enabled", true);
  if (q.error) throw q.error;
  const due = ((q.data ?? []) as AccountRow[]).filter((a) => (opts.accountIds ? opts.accountIds.includes(a.id) : true) && (opts.force || isDue(a, now)));
  for (const a of due) {
    const deep = !a.last_deep_at || now - Date.parse(a.last_deep_at) >= DEEP_INTERVAL_MS;
    // every read is written down: which reader answered, any fallback and why, and a read that failed (content_reads;
    // writing it never fails the read)
    let readNoted = false;
    const record = (n: ReadNote) => { if (n.kind === "read") readNoted = true; void Promise.resolve(sb.from("content_reads").insert({ at: new Date(now).toISOString(), account_id: a.id, platform: a.platform, handle: a.handle, deep, kind: n.kind, source: n.source, route: n.route ?? null, ok: n.ok, fallback: n.fallback ?? null, error: n.error ?? null, detail: n.detail ?? null, videos: n.videos ?? null, ms: n.ms ?? null, stats: n.stats ?? null })).then((r: any) => { if (r?.error && !/content_reads/.test(String(r.error.message))) log(`[content] reads log: ${String(r.error.message).slice(0, 120)}`); }).catch(() => undefined); };
    try {
      const have = await sb.from("content_videos").select("id,platform_post_id,views,likes,comments,shares,saves,thumb_key,posted_at,caption,duration_s,hidden").eq("account_id", a.id);
      if (have.error) throw have.error;
      // the reels any read of this account must hold: its 5 newest tracked ones (a Monid read without them is not used)
      const expect = ((have.data ?? []) as any[]).filter((v) => v.posted_at && !v.hidden).sort((x, y) => String(y.posted_at).localeCompare(String(x.posted_at))).slice(0, 5).map((v) => String(v.platform_post_id));
      const posts = await readVideos(deps, a.platform, a.handle, deep ? DEEP_PAGES : HOT_PAGES, { retryEmpty: !!a.latest_posted_at, retryMs: deps.retryMs, expect: a.platform === "instagram" ? expect : undefined, onSource: record });
      if (deep && a.platform === "instagram" && igSource(deps.env ?? process.env) === "compare") await compareMonid(deps, a.handle, posts, log, record);
      if (deep && a.platform === "tiktok" && ttSources(deps.env ?? process.env).length) await compareTikTok(deps, a.handle, posts, log);
      const tracking = a.tracking_since ?? new Date(now).toISOString();
      const byId = new Map(((have.data ?? []) as any[]).map((v) => [v.platform_post_id, v]));
      const uniq = [...new Map(posts.map((p) => [p.platform_post_id, p])).values()];
      let latestPosted = a.latest_posted_at ? Date.parse(a.latest_posted_at) : 0;
      for (const p of uniq) {
        if (p.published_at) latestPosted = Math.max(latestPosted, Date.parse(p.published_at));
        const c = counts(p), seen = byId.get(p.platform_post_id);
        if (seen) lastRead.set(seen.id, now);
        if (!seen) {
          const thumb_key = p.thumb_url ? await keepImage(sb, f, p.thumb_url, `content/${a.platform}/${safe(p.platform_post_id)}.jpg`) : null;
          const pre = !!p.published_at && Date.parse(p.published_at) < Date.parse(tracking);
          const row = {
            account_id: a.id, platform: a.platform, platform_post_id: p.platform_post_id, url: p.url, caption: p.caption?.slice(0, 2200) ?? null, posted_at: p.published_at, duration_s: p.duration_s, thumb_key,
            first_seen_at: new Date(now).toISOString(), pre_tracking: pre, base_views: c.views, base_likes: c.likes, base_comments: c.comments, base_shares: c.shares, base_saves: c.saves,
            ...c, latest_at: new Date(now).toISOString(), tags: a.default_feature ? { feature: a.default_feature } : {}, tag_source: a.default_feature ? "account" : null, updated_at: new Date(now).toISOString(),
          };
          const ins = await sb.from("content_videos").insert(row).select("id").single();
          if (ins.error) throw ins.error;
          const snap = await sb.from("content_snapshots").insert({ video_id: ins.data.id, captured_at: new Date(now).toISOString(), ...c });
          if (snap.error) throw snap.error;
          lastRead.set(ins.data.id, now);
          out.videos_new++; out.snapshots++;
        } else {
          // a video first read without its date, caption, length or picture (Dec 15 2026: the trimmed Instagram answer) gets them from a later read
          const fill: Record<string, any> = {};
          if (!seen.posted_at && p.published_at) fill.posted_at = p.published_at;
          if (seen.caption == null && p.caption) fill.caption = p.caption.slice(0, 2200);
          if (seen.duration_s == null && p.duration_s != null) fill.duration_s = p.duration_s;
          if (!seen.thumb_key && p.thumb_url) { const k = await keepImage(sb, f, p.thumb_url, `content/${a.platform}/${safe(p.platform_post_id)}.jpg`); if (k) fill.thumb_key = k; }
          if (Object.keys(fill).length) { const up = await sb.from("content_videos").update({ ...fill, updated_at: new Date(now).toISOString() }).eq("id", seen.id); if (up.error) throw up.error; }
        }
        if (seen && !sameCounts(seen, c)) {
          const snap = await sb.from("content_snapshots").insert({ video_id: seen.id, captured_at: new Date(now).toISOString(), ...c });
          if (snap.error) throw snap.error;
          const up = await sb.from("content_videos").update({ ...c, latest_at: new Date(now).toISOString(), updated_at: new Date(now).toISOString() }).eq("id", seen.id);
          if (up.error) throw up.error;
          out.snapshots++;
        }
      }
      // the profile once a day: followers, the name and the avatar; the daily account row even when the profile call failed
      const stored = byId.size, short = deep && stored >= 30 && uniq.length < DEEP_SHORT_SHARE * stored;
      if (short) log(`[content] ${a.platform} @${a.handle} full read stopped early: ${uniq.length} of ${stored} videos; asked again next hour`);
      const patch: Record<string, any> = { tracking_since: tracking, last_pulled_at: new Date(now).toISOString(), last_status: `ok: ${uniq.length} videos read${deep ? (short ? ` (full read stopped at ${uniq.length} of ${stored}; again next hour)` : " (every page)") : ""}`, last_error: null, ...(deep && !short ? { last_deep_at: new Date(now).toISOString() } : {}), latest_posted_at: latestPosted ? new Date(latestPosted).toISOString() : a.latest_posted_at, updated_at: new Date(now).toISOString() };
      let followers = a.followers;
      if (!a.last_profile_at || now - Date.parse(a.last_profile_at) >= PROFILE_INTERVAL_MS) {
        const prof = await readProfile(deps, a.platform, a.handle);
        if (prof) {
          followers = prof.followers ?? followers;
          patch.followers = followers; patch.last_profile_at = new Date(now).toISOString();
          if (prof.display_name) patch.display_name = String(prof.display_name).slice(0, 120);
          if (prof.avatar_url) { const k = await keepImage(sb, f, prof.avatar_url, `content/avatars/${a.platform}-${safe(a.handle)}.jpg`); if (k) patch.avatar_key = k; }
        }
        const day = new Date(now).toISOString().slice(0, 10);
        await sb.from("content_account_snapshots").upsert({ account_id: a.id, day, followers, videos: byId.size + uniq.filter((p) => !byId.has(p.platform_post_id)).length, captured_at: new Date(now).toISOString() }, { onConflict: "account_id,day" });
      }
      if (a.missing_reads || a.missing_since) {
        Object.assign(patch, { missing_reads: 0, missing_since: null, ...(isMissing(a) ? { back_at: new Date(now).toISOString() } : {}) });
        if (isMissing(a)) { out.back = [...(out.back ?? []), a.handle]; noteBack(a, uniq.length, now, deps); }
      }
      const up = await sb.from("content_accounts").update(patch).eq("id", a.id);
      if (up.error) throw up.error;
      out.accounts++;
    } catch (e: any) {
      const msg = String(e?.message ?? e).slice(0, 160);
      if (!readNoted) record({ kind: "read", source: a.platform === "instagram" && igSource(deps.env ?? process.env) === "monid" ? "monid" : "scrapecreators", ok: false, error: msg.slice(0, 80) });
      out.errors.push(`${a.platform}:${a.handle}: ${msg}`);
      log(`[content] ${a.platform} @${a.handle} ${msg}`);
      // read again in about 15 minutes instead of an hour (the live stats do the same); an account the platform says does
      // not exist counts its not-found reads, and from the third is read every 3 hours (isDue) until it comes back
      const notFound = msg === "account_not_found", reads = notFound ? (a.missing_reads ?? 0) + 1 : (a.missing_reads ?? 0);
      const missingNow = notFound && reads >= MISSING_AFTER;
      if (missingNow && !isMissing(a)) out.missing = [...(out.missing ?? []), a.handle];
      await sb.from("content_accounts").update({ last_pulled_at: new Date(missingNow ? now : now - HOT_INTERVAL_MS + 15 * 60_000).toISOString(), last_status: "error", last_error: msg, ...(notFound ? { missing_reads: reads, missing_since: a.missing_since ?? new Date(now).toISOString() } : {}), updated_at: new Date(now).toISOString() }).eq("id", a.id);
      if (/content_unconfigured|content_http_402|content_http_401/.test(msg)) break;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------
// The movers: the videos gaining most, read one by one every 15 minutes
// ---------------------------------------------------------------------------------------------------
/** The owner's ask (Dec 15 2026): "Last hour" live, not an hour or six old. The account reads give the newest pages
 *  hourly and older videos every 6 hours; the MOVERS videos with the biggest gains of the last 24 hours (CONTENT_MOVERS,
 *  default 10, 0 = off) are read on their own every MOVER_INTERVAL_MS, skipped when an account read already saw them in
 *  that time. One ScrapeCreators credit each (about 960 a day at most). */
export const MOVER_INTERVAL_MS = 15 * 60_000, MOVERS_DEFAULT = 10;
/** When each video was last read (by an account read or on its own), this server's memory: a restart reads the movers at once. */
const lastRead = new Map<string, number>();
export const resetLastRead = () => lastRead.clear();
export const moversCount = (env: Record<string, string | undefined>) => { const n = Number(env.CONTENT_MOVERS ?? MOVERS_DEFAULT); return Number.isFinite(n) && n > 0 ? Math.min(25, Math.floor(n)) : 0; };

/** One video's counts from its own address. Instagram answers no shares or saves there: the caller keeps the stored ones. */
export function parseSingle(platform: string, body: any): Partial<Counts> | null {
  if (platform === "tiktok") {
    const st = body?.aweme_detail?.statistics ?? body?.data?.aweme_detail?.statistics;
    if (!st) return null;
    return { views: num(st.play_count), likes: num(st.digg_count), comments: num(st.comment_count), shares: num(st.share_count), saves: num(st.collect_count) };
  }
  const m = body?.xdt_shortcode_media ?? body?.data?.xdt_shortcode_media;
  if (!m) return null;
  const views = num(m.video_play_count ?? m.ig_play_count ?? m.play_count ?? m.video_view_count);
  if (views == null) return null;
  return { views, likes: num(m.edge_media_preview_like?.count ?? m.like_count), comments: num(m.edge_media_to_comment?.count ?? m.edge_media_to_parent_comment?.count ?? m.comment_count) };
}

/** Each video's gain over the last day, counted as the 24-hour list counts it: its highest reading minus its count at
 *  the start of the day; a start that falls in a gap of over 6 hours between readings is read between them, so a
 *  catch-up after days without a reading (the 88K @berghustles reel, Dec 12 to Dec 15 2026) counts its share of the
 *  day, not 0 and not all of it. Rows sorted by time; rows older than the day are only needed for the start. */
export function dayGains(rows: Array<{ video_id: string; captured_at: string; views: number | null }>, since: number): Map<string, number> {
  const by = new Map<string, Array<{ t: number; v: number }>>();
  for (const r of rows) { if (r.views == null) continue; const l = by.get(r.video_id) ?? []; l.push({ t: Date.parse(r.captured_at), v: r.views }); by.set(r.video_id, l); }
  const out = new Map<string, number>();
  for (const [id, l] of by) {
    l.sort((a, b) => a.t - b.t);
    if (!l.some((x) => x.t > since)) continue;
    let hi = -Infinity; for (const x of l) hi = Math.max(hi, x.v);
    let k = -1; for (let i = 0; i < l.length; i++) if (l[i].t <= since) k = i;
    let start: number;
    if (k < 0) start = l[0].v; // first read inside the day: counts from its first reading
    else {
      let b = -Infinity; for (let i = 0; i <= k; i++) b = Math.max(b, l[i].v); // high-water up to the start
      const n = l[k + 1];
      start = n && n.t - l[k].t > SPREAD_GAP_MS ? b + (Math.max(b, n.v) - b) * ((since - l[k].t) / (n.t - l[k].t)) : b;
    }
    const g = Math.round(hi - start);
    if (g > 0) out.set(id, g);
  }
  return out;
}

let picked: { at: number; n: number; videos: any[] } | null = null;
export const resetPicked = () => { picked = null; };
/** The videos gaining most over the last 24 hours (dayGains), on enabled accounts, not hidden; worked out once per
 *  MOVER_INTERVAL_MS (a week of readings, about 9 pages). */
export async function pickMovers(sb: SupabaseClient, now: number, n: number): Promise<any[]> {
  if (picked && picked.n === n && now - picked.at < MOVER_INTERVAL_MS - 60_000) return picked.videos;
  const rows = await readAll<any>((a, b) => sb.from("content_snapshots").select("video_id,captured_at,views").gte("captured_at", new Date(now - 7 * DAY).toISOString()).order("captured_at", { ascending: true }).order("video_id").range(a, b), 100_000);
  const gains = dayGains(rows, now - DAY);
  const ranked = [...gains.entries()].map(([id, gain]) => ({ id, gain })).sort((x, y) => y.gain - x.gain).slice(0, n * 3);
  if (!ranked.length) return [];
  const q = await sb.from("content_videos").select("id,account_id,platform,url,hidden,views,likes,comments,shares,saves").in("id", ranked.map((x) => x.id));
  if (q.error) throw q.error;
  const acc = await sb.from("content_accounts").select("id,enabled,missing_reads").in("id", [...new Set((q.data ?? []).map((v: any) => v.account_id))]);
  if (acc.error) throw acc.error;
  const on = new Set((acc.data ?? []).filter((a: any) => a.enabled && !isMissing(a)).map((a: any) => a.id));
  const byId = new Map((q.data ?? []).map((v: any) => [v.id, v]));
  const videos = ranked.map((x) => byId.get(x.id)).filter((v: any) => v && !v.hidden && on.has(v.account_id)).slice(0, n);
  picked = { at: now, n, videos };
  return videos;
}

export type MoverResult = { read: number; skipped: number; snapshots: number; errors: string[] };
/** Read the movers that no read has seen for MOVER_INTERVAL_MS; a changed count writes one reading, like an account read. */
export async function pullMovers(sb: SupabaseClient, deps: Deps = {}): Promise<MoverResult> {
  const env = deps.env ?? process.env, now = deps.now?.() ?? Date.now(), log = deps.log ?? ((s: string) => console.log(s));
  const out: MoverResult = { read: 0, skipped: 0, snapshots: 0, errors: [] };
  const n = moversCount(env);
  if (!n || !env.SCRAPECREATORS_API_KEY) return out;
  const movers = await pickMovers(sb, now, n);
  for (const v of movers) {
    // a minute of slack: the 5-minute tick lands a little after the 15 minutes
    if (now - (lastRead.get(v.id) ?? 0) < MOVER_INTERVAL_MS - 60_000) { out.skipped++; continue; }
    lastRead.set(v.id, now);
    try {
      const path = v.platform === "tiktok" ? `/v2/tiktok/video?url=${encodeURIComponent(v.url)}&trim=true` : `/v1/instagram/post?url=${encodeURIComponent(v.url)}&trim=true`;
      const got = parseSingle(v.platform, await scGet(deps, path));
      out.read++;
      if (!got || got.views == null) { out.errors.push(`${v.id}: no counts`); continue; }
      const c: Counts = { views: got.views ?? null, likes: got.likes ?? num(v.likes), comments: got.comments ?? num(v.comments), shares: got.shares !== undefined ? got.shares : num(v.shares), saves: got.saves !== undefined ? got.saves : num(v.saves) };
      if (sameCounts(v, c)) continue;
      const at = new Date(now).toISOString();
      const snap = await sb.from("content_snapshots").insert({ video_id: v.id, captured_at: at, ...c });
      if (snap.error) throw snap.error;
      const up = await sb.from("content_videos").update({ ...c, latest_at: at, updated_at: at }).eq("id", v.id);
      if (up.error) throw up.error;
      out.snapshots++;
    } catch (e: any) {
      const msg = String(e?.message ?? e).slice(0, 120);
      out.errors.push(`${v.id}: ${msg}`);
      if (/content_unconfigured|content_http_402|content_http_401/.test(msg)) break;
    }
  }
  if (out.read || out.errors.length) log(`[content] movers: read ${out.read} of ${movers.length} (${out.skipped} seen by an account read), ${out.snapshots} readings${out.errors.length ? `; errors: ${out.errors.join("; ")}` : ""}`);
  return out;
}

// ---------------------------------------------------------------------------------------------------
// Summarize: the page's numbers, from rows (pure)
// ---------------------------------------------------------------------------------------------------
export type Range = { days: number | null; since: number; until: number; tz_offset_min: number };
export type Gain = { views: number; likes: number; comments: number; shares: number; saves: number; revised: boolean };
export type VideoOut = {
  id: string; account_id: string; platform: string; handle: string; url: string; caption: string | null; posted_at: string | null; duration_s: number | null; thumb_key: string | null; thumb_url?: string | null;
  first_seen_at: string; pre_tracking: boolean; hidden: boolean; feature: string | null; tag_source: string | null; tags: Record<string, any>;
  gain: Gain; total_gain: Gain; latest: Counts; velocity_1h: number; velocity_6h: number; velocity_24h: number; engagement: number | null;
  /** views gained in the last 7 days */
  velocity_7d: number;
  /** views an hour at its latest reading (the gain since the reading before it, over the hours between them, at least 1);
   *  0 when the latest reading is stale or follows a gap over 6 h 15 min (see pace1h); pace_at: when that reading was taken */
  pace_1h: number; pace_at: string | null;
  signups_stated: number; signups_link: number; paid: number; net_usd: number; cost_usd: number | null; cpm_usd: number | null;
  /** the share of sign-ups and new buyers this video most likely brought, and their money (studio-content-attribution.ts) */
  likely_signups?: number; likely_sales?: number; likely_usd?: number;
  /** how its feature was decided: sure / likely / unsure, by caption, transcript, judge or the owner (null: not labelled yet) */
  label?: { status: string; method: string; confidence: number; evidence: string } | null;
  /** its suspicious view spikes (studio-content-spikes.ts), worst first, and the views left out of this range's gain */
  spikes?: SpikeBrief[]; views_excluded?: number;
};
export type SpikeBrief = { id: string; level: "medium" | "high"; status: "open" | "suspicious" | "real"; start_at: string; end_at: string; views: number; likes: number; excess_views: number; excluded: boolean; seen: boolean };
export type AccountOut = {
  id: string; platform: string; handle: string; display_name: string | null; url: string | null; owner_kind: string; enabled: boolean; avatar_key: string | null; avatar_url?: string | null;
  tracking_since: string | null; last_pulled_at: string | null; last_status: string | null; last_error: string | null; followers: number | null; followers_delta: number | null;
  /** banned or under review on its platform (MISSING_AFTER not-found reads in a row): since when; back_at when one came back */
  missing: boolean; missing_since: string | null; back_at: string | null;
  cost_usd_per_video: number | null; cost_usd_per_month: number | null; default_feature: string | null;
  videos: number; videos_pre: number; gain: Gain; median_views: number | null; best_video_id: string | null; engagement: number | null;
  /** what one of this account's new videos gains a day over its first 3 days (median; videos read from within 12 h of posting); null under 3 such videos */
  usual_daily: number | null;
  /** the views its videos had before tracking count (on the day each was posted) */
  count_history: boolean;
  signups_stated: number; signups_link: number; paid: number; net_usd: number; conversion: number | null; cost_usd: number | null; cpm_usd: number | null; cost_per_signup: number | null; cost_per_paid: number | null;
  likely_signups?: number; likely_sales?: number; likely_usd?: number;
  /** spike flags on its videos in the last 30 days that the owner has not marked real, the worst level, the views left out of this range */
  spike_flags?: number; spike_level?: "medium" | "high" | null; views_excluded?: number;
};
export type Summary = {
  range: { days: number | null; since: string; until: string; tracking_since: string | null };
  kpis: {
    views: number; views_prev: number | null; videos: number; videos_prev: number | null; signups: number; signups_prev: number | null;
    signups_stated: number; signups_link: number; signups_unknown: number; paid: number; paid_prev: number | null; paid_attributed: number;
    conversion: number | null; conversion_attributed: number | null; net_usd: number; engagement: number | null;
    cost_usd: number | null; cpm_usd: number | null; cost_per_signup: number | null; cost_per_paid: number | null;
    /** followers across the accounts now, and the change over the range (from the daily account rows) */
    followers: number | null; followers_delta: number | null;
    /** what reading the accounts cost in the range (ScrapeCreators calls booked with use=content) */
    pull_calls?: number; pull_usd?: number;
    /** views left out of views (and revenue per 1,000 views) as suspicious spikes, in the range */
    views_excluded?: number;
  };
  daily: Array<{ day: string; views: number; signups: number; signups_stated: number; paid: number; by_account: Record<string, number>; revenue_usd?: number; new_customers?: number }>;
  now: VideoOut[];
  /** the same list for the last hour (by pace_1h) and the last 7 days (by velocity_7d); the app picks one */
  now_1h: VideoOut[]; now_7d: VideoOut[];
  accounts: AccountOut[];
  videos: VideoOut[];
  stated: Array<{ at: string; handle: string | null; platform: string | null; video: string | null; country: string | null; paid: boolean }>;
  by_feature: Array<{ feature: string; label: string; videos: number; views: number; signups: number; paid: number; per_1k: number | null; enough: boolean }>;
  by_hour: Array<{ hour: number; videos: number; median_views: number | null; enough: boolean }>;
  by_weekday: Array<{ day: number; label: string; videos: number; median_views: number | null; enough: boolean }>;
  by_length: Array<{ key: string; label: string; videos: number; median_views: number | null; enough: boolean }>;
  notes: string[];
  /** the money over the range and which videos most likely brought it (null when the sales were not read) */
  sales: SalesSummary | null;
  /** where the range's sign-ups came from (the country at sign-up; platforms never say where viewers are), the top 5 */
  countries: CountriesOut;
  /** the bell: suspicious spike flags not yet seen, and the ones still to review (null when the flags could not be read) */
  spikes: { unseen: number; open: number; high_open: number } | null;
  /** what a video gained between two instants, cleaned (only when asked for in full: the Features page's timelines) */
  gain_in?: (videoId: string, from: number, to: number) => { views: number };
};
export type CountryOut = { country: string; signups: number; signups_prev: number; share: number; buyers: number; conversion: number | null; revenue_usd: number | null };
export type CountriesOut = { rows: CountryOut[]; total: number; known: number; unknown: number; other: { signups: number; buyers: number; revenue_usd: number | null } };

/** The top countries of the range's sign-ups: how many, their share of all sign-ups, how many have paid since, and the
 *  money that came in over the range from people of that country (null when the sales were not read). Pure. */
export function topCountries(inRangeSignups: SignupRow[], prevSignups: SignupRow[], allSignups: SignupRow[], sales: SaleRow[] | null, range: { since: number; until: number }, n = 5): CountriesOut {
  const cc = (x: string | null | undefined) => (x && /^[A-Za-z]{2}$/.test(x) ? x.toUpperCase() : null);
  const by = new Map<string, { signups: number; prev: number; buyers: number; usd: number }>();
  const get = (k: string) => { let x = by.get(k); if (!x) { x = { signups: 0, prev: 0, buyers: 0, usd: 0 }; by.set(k, x); } return x; };
  let unknown = 0;
  for (const s of inRangeSignups) { const c = cc(s.country); if (!c) { unknown++; continue; } const x = get(c); x.signups++; if (s.paid) x.buyers++; }
  for (const s of prevSignups) { const c = cc(s.country); if (c) get(c).prev++; }
  const countryOf = new Map(allSignups.map((s) => [s.user_id, cc(s.country)]));
  const internal = new Set(allSignups.filter((s) => s.internal).map((s) => s.user_id));
  if (sales) for (const r of sales) {
    const t = Date.parse(r.at); if (t < range.since || t >= range.until) continue;
    if (r.user_id && internal.has(r.user_id)) continue;
    const c = (r.user_id ? countryOf.get(r.user_id) : null) ?? cc(r.country);
    if (c) get(c).usd += Math.max(0, r.usd - r.refunded_usd);
  }
  const total = inRangeSignups.length, known = total - unknown;
  const ranked = [...by.entries()].sort((a, b) => b[1].signups - a[1].signups || b[1].usd - a[1].usd || a[0].localeCompare(b[0]));
  const out = (c: string, x: { signups: number; prev: number; buyers: number; usd: number }): CountryOut => ({ country: c, signups: x.signups, signups_prev: x.prev, share: total ? x.signups / total : 0, buyers: x.buyers, conversion: x.signups >= 10 ? x.buyers / x.signups : null, revenue_usd: sales ? Math.round(x.usd * 100) / 100 : null });
  const top = ranked.filter(([, x]) => x.signups > 0).slice(0, n), rest = ranked.filter(([c]) => !top.some(([t]) => t === c));
  return { rows: top.map(([c, x]) => out(c, x)), total, known, unknown,
    other: { signups: rest.reduce((a, [, x]) => a + x.signups, 0), buyers: rest.reduce((a, [, x]) => a + x.buyers, 0), revenue_usd: sales ? Math.round(rest.reduce((a, [, x]) => a + x.usd, 0) * 100) / 100 : null } };
}

const zeroGain = (): Gain => ({ views: 0, likes: 0, comments: 0, shares: 0, saves: 0, revised: false });
const addGain = (a: Gain, b: Gain): Gain => ({ views: a.views + b.views, likes: a.likes + b.likes, comments: a.comments + b.comments, shares: a.shares + b.shares, saves: a.saves + b.saves, revised: a.revised || b.revised });
export const median = (xs: number[]): number | null => { const a = xs.filter((x) => Number.isFinite(x)).sort((p, q) => p - q); if (!a.length) return null; const m = Math.floor(a.length / 2); return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2; };
const rate = (n: number, d: number | null | undefined) => (d && d > 0 ? n / d : null);
const LENGTHS = [{ key: "s15", label: "Under 15 s", from: 0, to: 15 }, { key: "s30", label: "15–30 s", from: 15, to: 30 }, { key: "s60", label: "30–60 s", from: 30, to: 60 }, { key: "s180", label: "1–3 min", from: 60, to: 180 }, { key: "long", label: "Over 3 min", from: 180, to: 1e9 }];
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
/** Enough videos for a group to say anything, and enough stated sign-ups for a rate. */
export const MIN_VIDEOS = 3, MIN_SIGNUPS = 10;

/** A video's counts at an instant: the last reading at or before it, else its baseline (before the first reading: nothing). */
/** Each reading list's times, parsed once (a page works out thousands of instants over the same lists). */
const timesCache = new WeakMap<SnapshotRow[], number[]>();
const timesOf = (snaps: SnapshotRow[]) => { let t = timesCache.get(snaps); if (!t || t.length !== snaps.length) { t = snaps.map((s) => Date.parse(s.captured_at)); timesCache.set(snaps, t); } return t; };
function readingAt(v: VideoRow, snaps: SnapshotRow[], t: number): Counts | null {
  if (Date.parse(v.first_seen_at) > t) return null;
  // snaps are sorted by captured_at (summarize sorts them once per video): the last one at or before t
  const ts = timesOf(snaps);
  let lo = 0, hi = snaps.length - 1, best = -1;
  while (lo <= hi) { const mid = (lo + hi) >> 1; if (ts[mid] <= t) { best = mid; lo = mid + 1; } else hi = mid - 1; }
  if (best >= 0) {
    const b = snaps[best], n = snaps[best + 1];
    const tb = ts[best], tn = n ? ts[best + 1] : 0;
    if (n && tn - tb > SPREAD_GAP_MS && t > tb) {
      // a long gap between readings (a missed read, then a catch-up): the gain is spread over the gap, so the catch-up
      // hour does not get days of views
      const f = (t - tb) / (tn - tb), mix = (x: number | null, y: number | null) => (x == null || y == null ? x : Math.round(x + (y - x) * f));
      return { views: mix(b.views, n.views), likes: mix(b.likes, n.likes), comments: mix(b.comments, n.comments), shares: mix(b.shares, n.shares), saves: mix(b.saves, n.saves) };
    }
    return { views: b.views, likes: b.likes, comments: b.comments, shares: b.shares, saves: b.saves };
  }
  return { views: v.base_views, likes: v.base_likes, comments: v.base_comments, shares: v.base_shares, saves: v.base_saves };
}
/** A video's counts at an instant, when the account counts its history: nothing before the post, the first reading's
 *  counts from the post until that reading (those views sit on the posting day), the readings after. */
function readingAtH(v: VideoRow, snaps: SnapshotRow[], t: number, history: boolean): Counts | null {
  if (!history || !v.posted_at) return readingAt(v, snaps, t); // no post date: its earlier views have no day to sit on
  const posted = v.posted_at ? Date.parse(v.posted_at) : Date.parse(v.first_seen_at);
  if (t < Math.min(posted, Date.parse(v.first_seen_at))) return { views: 0, likes: 0, comments: 0, shares: 0, saves: 0 };
  if (t < Date.parse(v.first_seen_at)) return { views: v.base_views, likes: v.base_likes, comments: v.base_comments, shares: v.base_shares, saves: v.base_saves };
  return readingAt(v, snaps, t);
}
/** Gains between two instants, never below zero (a platform that revises a count down is flagged, not subtracted). */
function gainBetween(v: VideoRow, snaps: SnapshotRow[], from: number, to: number, history = false, raw: SnapshotRow[] = snaps): Gain {
  const a = readingAtH(v, snaps, from, history), b = readingAtH(v, snaps, to, history);
  const g = zeroGain();
  if (!b) return g;
  for (const k of COUNTS) {
    const d = (b[k] ?? 0) - (a?.[k] ?? (v as any)[`base_${k}`] ?? 0);
    if (d < 0) g.revised = true;
    (g as any)[k] = Math.max(0, d);
  }
  // a reading inside the window lower than the one before it: the platform revised the count (flagged, never subtracted)
  const inside = raw.filter((s) => { const t = Date.parse(s.captured_at); return t > from && t <= to; });
  let prev: Counts | null = a;
  for (const s of inside) { if (prev && COUNTS.some((k) => s[k] != null && prev![k] != null && s[k]! < prev![k]!)) g.revised = true; prev = s; }
  return g;
}
const localDay = (t: number, off: number) => new Date(t + off * 60_000).toISOString().slice(0, 10);
const localHour = (t: number, off: number) => new Date(t + off * 60_000).getUTCHours();
const localWeekday = (t: number, off: number) => new Date(t + off * 60_000).getUTCDay();
const startOfLocalDay = (t: number, off: number) => { const d = new Date(t + off * 60_000); d.setUTCHours(0, 0, 0, 0); return d.getTime() - off * 60_000; };

/** The readings every number is built on: by video, oldest first, a count never falling, suspicious spikes taken out. */
function cleanReadings(videos: VideoRow[], snapshots: SnapshotRow[], flags: SpikeFlagRow[]) {
  const videoById = new Map(videos.map((v) => [v.id, v]));
  const snapsBy = new Map<string, SnapshotRow[]>();
  for (const s of snapshots) { const l = snapsBy.get(s.video_id) ?? []; l.push(s); snapsBy.set(s.video_id, l); }
  for (const l of snapsBy.values()) l.sort((x, y) => Date.parse(x.captured_at) - Date.parse(y.captured_at));
  // A count never really falls, but the reader sometimes answers far too low: Dec 13 2026 20:20-22:20 PT every Instagram
  // account read at about a third of its views (likes unchanged), Dec 15 12:58 PT @alextryz's TikToks read 0. The next
  // normal reading then looked like a gain (3.2M "views" on one video). So every count is read as the highest so far;
  // the raw readings stay in the table and still flag "revised".
  const rawSnapsBy = new Map(snapsBy);
  for (const [id, l] of rawSnapsBy) snapsBy.set(id, highWater(videoById.get(id), l));
  // suspicious spikes (studio-content-spikes.ts): a high flag still open, or any flag the owner marked suspicious, has its
  // extra views taken out of the readings, so every total, day, pace and sale below leaves them out alike (Dec 20 2026:
  // 89,312 views in 3 hours with 108 likes on one reel were 71 % of the day's views and cut revenue per 1,000 views to a third)
  const flagsBy = new Map<string, SpikeFlagRow[]>();
  for (const f of flags) { const l = flagsBy.get(f.video_id) ?? []; l.push(f); flagsBy.set(f.video_id, l); }
  const fullBy = new Map<string, SnapshotRow[]>(); // the readings with every view, for what was left out
  for (const [id, fl] of flagsBy) {
    const ex = fl.filter(isExcluded);
    if (!ex.length || !snapsBy.has(id)) continue;
    fullBy.set(id, snapsBy.get(id)!);
    snapsBy.set(id, discountReadings(snapsBy.get(id)!, ex));
  }
  return { snapsBy, rawSnapsBy, fullBy, flagsBy };
}
/** How far back sign-ups are learned from (conversion drifts, and the work stays bounded). */
const LEARN_MS = 60 * DAY;
/** The readings and sign-ups as the matching needs them (studio-content-attribution.ts): every video that is not hidden,
 *  every person who is not ours. It does not depend on the page's range, so one match serves every range. */
export function attributionInput(data: Pick<Loaded, "accounts" | "videos" | "snapshots" | "signups" | "spike_flags">, now = Date.now()): Parameters<typeof attribute>[0] {
  const byAccount = new Map(data.accounts.map((a) => [a.id, a])), { snapsBy } = cleanReadings(data.videos, data.snapshots, data.spike_flags ?? []);
  const videos = data.videos.filter((v) => byAccount.has(v.account_id) && !v.hidden);
  const themes = accountThemes(videos.map((v) => ({ account_id: v.account_id, feature: v.tags?.feature ?? null, caption: v.caption })), new Map(data.accounts.map((a) => [a.id, a.default_feature])));
  const first = videos.reduce((m, v) => Math.min(m, Date.parse(v.first_seen_at)), now);
  const asked = data.signups.reduce((m, x) => (x.heard && !x.internal ? Math.min(m, Date.parse(x.created_at)) : m), now);
  return {
    // a day after the first reading, and not before people were asked where they heard of us: views from a time without
    // answers would read as views that brought no one
    since: Math.max(Math.min(Math.max(first + DAY, asked), now - DAY), now - LEARN_MS), until: now,
    accounts: data.accounts.map((a) => ({ id: a.id, platform: a.platform, handle: a.handle })),
    sources: videos.map((v) => {
      const a = byAccount.get(v.account_id)!;
      return { id: v.id, account_id: v.account_id, platform: a.platform, handle: a.handle, post_id: v.platform_post_id, theme: themeOfVideo(v.tags?.feature ?? null, v.caption) ?? (v.tags?.feature ? null : themes.get(v.account_id) ?? null), promotes: v.tags?.feature !== "none",
        posted_at: v.posted_at ? Date.parse(v.posted_at) : null, first_seen_at: Date.parse(v.first_seen_at), base: { views: v.base_views, likes: v.base_likes }, count_history: !!a.count_history,
        readings: (snapsBy.get(v.id) ?? []).map((r) => ({ t: Date.parse(r.captured_at), views: r.views, likes: r.likes })) };
    }),
    people: data.signups.filter((x) => !x.internal).map((x) => ({ id: x.user_id, at: Date.parse(x.created_at), heard: x.heard, heard_account: x.heard_account, heard_video: x.heard_video, utm_source: x.utm_source, ref: x.ref ?? null, aff: x.aff ?? null, country: x.country, first_at: x.first_at ? Date.parse(x.first_at) : null, want: wantOf(x) })),
  };
}

/** Readings as the highest count so far (from the video's first reading on), so a bad low read is never a later gain. */
export function highWater(v: Pick<VideoRow, "base_views" | "base_likes" | "base_comments" | "base_shares" | "base_saves"> | undefined, snaps: SnapshotRow[]): SnapshotRow[] {
  const hi: Record<string, number | null> = {};
  for (const k of COUNTS) hi[k] = (v as any)?.[`base_${k}`] ?? null;
  return snaps.map((s) => {
    const o: any = { ...s };
    for (const k of COUNTS) { const x = s[k]; if (x != null) hi[k] = hi[k] == null ? x : Math.max(hi[k]!, x); o[k] = x == null ? x : hi[k]; }
    return o as SnapshotRow;
  });
}
/** A video's views an hour now: the gain from the reading about an hour before its latest one (the latest at or before
 *  55 minutes earlier) to the latest, over the time between them; for a mover read every 15 minutes, its last hour.
 *  Only a gap of 6 h 15 min or less is a pace "now": a full read every 6 hours is the longest planned gap, and a longer
 *  one is a catch-up after missed reads (Dec 15 2026: the 88K @berghustles reel went 55,466 to 88,391 across 3 days of
 *  short full reads; spread over 6 hours that read 5.5K an hour, its real average was 460). Readings are written only when a count changes, so the latest
 *  reading must be recent: written by the account's latest read, or at its latest full read (a video on the newest pages
 *  is read every pull; older videos only on full reads, every 6 hours), and within 6 h 15 min of the moment asked. A past moment
 *  (a range that ends before the latest read) takes readings within 2 hours of it. */
export function pace1h(snaps: SnapshotRow[], until: number, a: Pick<AccountRow, "last_pulled_at" | "last_deep_at">): { views: number; at: string | null } {
  let i = snaps.length - 1;
  while (i >= 0 && Date.parse(snaps[i].captured_at) > until) i--;
  if (i < 1) return { views: 0, at: null };
  const L = snaps[i], tl = Date.parse(L.captured_at), slack = 10 * 60_000;
  // the reading about an hour before the latest: the latest one at or before 55 minutes earlier (the movers are read every
  // 15 minutes, so that is about an hour back; an hourly account read gives the reading before)
  let j = i - 1;
  while (j > 0 && Date.parse(snaps[j].captured_at) > tl - 55 * 60_000) j--;
  const P = snaps[j];
  const pulled = a.last_pulled_at ? Date.parse(a.last_pulled_at) : null, deep = a.last_deep_at ? Date.parse(a.last_deep_at) : null;
  const live = pulled != null && pulled <= until + slack;
  const fresh = live
    ? until - tl <= 6 * HOUR + 15 * 60_000 && (tl >= pulled! - slack || (deep != null && Math.abs(tl - deep) <= slack))
    : until - tl <= 2 * HOUR;
  const gap = tl - Date.parse(P.captured_at);
  if (!fresh || gap > 6 * HOUR + 15 * 60_000 || L.views == null || P.views == null) return { views: 0, at: L.captured_at };
  const hours = Math.max(0.25, gap / HOUR); // a video read for under an hour: its pace so far
  return { views: Math.max(0, Math.round((L.views - P.views) / hours)), at: L.captured_at };
}
const hiOf = (a: number | null | undefined, b: number | null | undefined): number | null => (a == null ? b ?? null : b == null ? a : Math.max(a, b));
export function summarize(input: { accounts: AccountRow[]; videos: VideoRow[]; snapshots: SnapshotRow[]; account_snapshots: AccountSnapshotRow[]; signups: SignupRow[]; pulls?: Array<{ at: string; usd: number }>; range: Range; hide_pre?: boolean; include_internal?: boolean; sales?: SalesInput | null; spike_flags?: SpikeFlagRow[] | null;
  /** keep every buyer and video in the sales part (the Features page) */
  full_sales?: boolean }): Summary {
  const { range } = input, off = range.tz_offset_min, until = range.until, since = range.since, prevSince = since - (until - since);
  const accounts = input.accounts, byAccount = new Map(accounts.map((a) => [a.id, a])), videoById = new Map(input.videos.map((v) => [v.id, v]));
  const flags = input.spike_flags ?? [];
  const { snapsBy, rawSnapsBy, fullBy, flagsBy } = cleanReadings(input.videos, input.snapshots, flags);
  const briefOf = (f: SpikeFlagRow): SpikeBrief => ({ id: f.id, level: f.level, status: f.status, start_at: f.start_at, end_at: f.end_at, views: Number(f.views), likes: Number(f.likes), excess_views: Number(f.excess_views), excluded: isExcluded(f), seen: !!f.seen_at });
  // every video counts from its first reading, the ones posted before tracking too (the owner's rule); hide_pre leaves those out
  const videos = input.videos.filter((v) => byAccount.has(v.account_id) && !v.hidden && !(input.hide_pre && v.pre_tracking));
  const signups = input.signups.filter((s) => input.include_internal || !s.internal);
  const handleKey = (p: string | null | undefined, h: string | null | undefined) => `${String(p ?? "").toLowerCase()}:${String(h ?? "").toLowerCase().replace(/^@/, "")}`;
  const accountByKey = new Map(accounts.map((a) => [handleKey(a.platform, a.handle), a]));
  const accountById = (s: SignupRow): AccountRow | null => {
    if (s.heard_account && byAccount.has(s.heard_account)) return byAccount.get(s.heard_account)!;
    if (s.heard_account && s.heard_account.includes(":")) { const [p, h] = s.heard_account.split(":"); return accountByKey.get(handleKey(p, h)) ?? null; }
    return typedAccount(s);
  };
  // version 6 sign-up (Dec 18 2026): "Which account or video?" is typed, not picked. A word in it that is one of our
  // tracked handles counts as stated, on the network they said they found us on when the handle is on several.
  const typedAccount = (s: SignupRow): AccountRow | null => {
    const h = typedHandle(s.heard_video, accounts.map((a) => a.handle));
    const hits = h ? accounts.filter((a) => a.handle.toLowerCase().replace(/^@/, "") === h) : [];
    return hits.find((a) => a.platform === s.heard) ?? hits[0] ?? null;
  };
  const linkAccount = (s: SignupRow): AccountRow | null => {
    if (!s.utm_source) return null;
    const u = s.utm_source.toLowerCase().replace(/^@/, "");
    return accounts.find((a) => a.handle.toLowerCase() === u || `${a.platform}-${a.handle.toLowerCase()}` === u || `${a.platform}:${a.handle.toLowerCase()}` === u) ?? null;
  };
  const inRange = (t: string, from: number, to: number) => { const x = Date.parse(t); return x >= from && x < to; };
  const S = signups.filter((s) => inRange(s.created_at, since, until)), Sprev = signups.filter((s) => inRange(s.created_at, prevSince, since));

  // sign-ups by account: stated first, a link second (a person counts once)
  const statedBy = new Map<string, SignupRow[]>(), linkBy = new Map<string, SignupRow[]>();
  for (const s of S) {
    const st = accountById(s); if (st) { const l = statedBy.get(st.id) ?? []; l.push(s); statedBy.set(st.id, l); continue; }
    const lk = linkAccount(s); if (lk) { const l = linkBy.get(lk.id) ?? []; l.push(s); linkBy.set(lk.id, l); }
  }

  const videoOut = (v: VideoRow): VideoOut => {
    const snaps = snapsBy.get(v.id) ?? [];
    const a = byAccount.get(v.account_id)!, hist = !!a.count_history;
    const raw = rawSnapsBy.get(v.id) ?? [], top = snaps[snaps.length - 1];
    const gain = gainBetween(v, snaps, since, until, hist, raw), total = gainBetween(v, snaps, 0, until, hist, raw);
    const eng = gain.likes + gain.comments + gain.shares + gain.saves;
    const cost = v.cost_usd ?? (a.cost_usd_per_video ?? null);
    return {
      id: v.id, account_id: v.account_id, platform: v.platform, handle: a.handle, url: v.url, caption: v.caption, posted_at: v.posted_at, duration_s: v.duration_s, thumb_key: v.thumb_key,
      first_seen_at: v.first_seen_at, pre_tracking: v.pre_tracking, hidden: v.hidden, feature: v.tags?.feature ?? null, tag_source: v.tag_source, tags: v.tags ?? {},
      label: v.tag_source === "owner" ? { status: "sure", method: "owner", confidence: 1, evidence: "set by you" } : v.feature_meta ? { status: v.feature_meta.status, method: v.feature_meta.method, confidence: v.feature_meta.confidence, evidence: v.feature_meta.evidence } : null,
      gain, total_gain: total, latest: { views: hiOf(v.views, top?.views), likes: hiOf(v.likes, top?.likes), comments: hiOf(v.comments, top?.comments), shares: hiOf(v.shares, top?.shares), saves: hiOf(v.saves, top?.saves) },
      velocity_1h: gainBetween(v, snaps, until - HOUR, until, hist).views, velocity_6h: gainBetween(v, snaps, until - 6 * HOUR, until, hist).views, velocity_24h: gainBetween(v, snaps, until - DAY, until, hist).views,
      velocity_7d: gainBetween(v, snaps, until - 7 * DAY, until, hist).views, ...(() => { const p = pace1h(snaps, until, a); return { pace_1h: p.views, pace_at: p.at }; })(),
      engagement: rate(eng, gain.views), signups_stated: 0, signups_link: 0, paid: 0, net_usd: 0, cost_usd: cost, cpm_usd: cost != null && gain.views > 0 ? (cost / gain.views) * 1000 : null,
      ...(flagsBy.has(v.id) ? {
        spikes: flagsBy.get(v.id)!.map(briefOf).sort((x, y) => (y.level === "high" ? 1 : 0) - (x.level === "high" ? 1 : 0) || y.start_at.localeCompare(x.start_at)),
        views_excluded: fullBy.has(v.id) ? Math.max(0, gainBetween(v, fullBy.get(v.id)!, since, until, hist, raw).views - gain.views) : 0,
      } : {}),
    };
  };
  const vids = videos.map(videoOut);
  const vidById = new Map(vids.map((v) => [v.id, v]));
  // a sign-up that named words about the video is matched to the video only when the words are in one caption
  const notes: string[] = [];
  for (const [aid, list] of statedBy) for (const s of list) {
    const own = vids.filter((v) => v.account_id === aid && (v.posted_at ? Date.parse(v.posted_at) <= Date.parse(s.created_at) : true));
    const words = String(s.heard_video ?? "").toLowerCase().replace(/[^\p{L}\p{N} ]+/gu, " ").split(/\s+/).filter((w) => w.length >= 4);
    const hits = words.length ? own.filter((v) => { const c = String(v.caption ?? "").toLowerCase(); return words.some((w) => c.includes(w)); }) : [];
    if (hits.length === 1) { hits[0].signups_stated++; if (s.paid) { hits[0].paid++; hits[0].net_usd += s.net_usd; } }
  }

  const accountOut = (a: AccountRow): AccountOut => {
    const own = vids.filter((v) => v.account_id === a.id);
    const gain = own.reduce((g, v) => addGain(g, v.gain), zeroGain());
    const stated = statedBy.get(a.id) ?? [], link = linkBy.get(a.id) ?? [];
    const payers = [...stated, ...link].filter((s) => s.paid);
    const net = payers.reduce((s, x) => s + x.net_usd, 0);
    const posted = own.filter((v) => v.posted_at && inRange(v.posted_at, since, until));
    const monthly = a.cost_usd_per_month != null ? a.cost_usd_per_month * ((until - since) / (30 * DAY)) : null;
    const perVideo = a.cost_usd_per_video != null ? a.cost_usd_per_video * posted.length : null;
    const own_cost = own.reduce((s, v) => s + (v.cost_usd != null && v.posted_at && inRange(v.posted_at, since, until) ? Number(v.cost_usd) : 0), 0);
    const cost = monthly != null || perVideo != null || own_cost > 0 ? (monthly ?? 0) + (perVideo ?? 0) + (a.cost_usd_per_video == null ? own_cost : 0) : null;
    const fs = input.account_snapshots.filter((s) => s.account_id === a.id && s.followers != null).sort((x, y) => x.day.localeCompare(y.day));
    const last = fs.at(-1) ?? null, first = [...fs].reverse().find((s) => Date.parse(`${s.day}T00:00:00Z`) <= since) ?? fs[0] ?? null;
    const eng = gain.likes + gain.comments + gain.shares + gain.saves;
    const n = stated.length + link.length;
    const best = [...own].sort((x, y) => y.gain.views - x.gain.views)[0] ?? null;
    return {
      id: a.id, platform: a.platform, handle: a.handle, display_name: a.display_name, url: a.url, owner_kind: a.owner_kind, enabled: a.enabled, avatar_key: a.avatar_key,
      tracking_since: a.tracking_since, last_pulled_at: a.last_pulled_at, last_status: a.last_status, last_error: a.last_error,
      missing: isMissing(a), missing_since: isMissing(a) ? a.missing_since ?? null : null, back_at: a.back_at ?? null,
      followers: a.followers ?? last?.followers ?? null, followers_delta: last && first && first !== last ? (last.followers ?? 0) - (first.followers ?? 0) : null,
      cost_usd_per_video: a.cost_usd_per_video, cost_usd_per_month: a.cost_usd_per_month, default_feature: a.default_feature,
      videos: own.length, videos_pre: input.videos.filter((v) => v.account_id === a.id && v.pre_tracking && !v.hidden).length, gain,
      median_views: median(own.filter((v) => Date.parse(v.first_seen_at) <= until).map((v) => v.gain.views)), best_video_id: best && best.gain.views > 0 ? best.id : null, engagement: rate(eng, gain.views),
      usual_daily: (() => {
        // what one of its new videos gains a day over its first 3 days (videos read from within 12 h of posting, 24 h or more ago);
        // the old median over every video tracked was near 0 (old videos barely move), so badges read 600x
        const xs = own.filter((v) => !v.pre_tracking && v.posted_at && until - Date.parse(v.posted_at) <= 30 * DAY && Date.parse(v.first_seen_at) - Date.parse(v.posted_at) <= 12 * HOUR && until - Date.parse(v.first_seen_at) >= DAY).map((v) => {
          const src = videoById.get(v.id)!, from = Date.parse(src.first_seen_at), to = Math.min(until, Date.parse(v.posted_at!) + 3 * DAY);
          return gainBetween(src, snapsBy.get(v.id) ?? [], from, to).views / Math.max(0.5, (to - from) / DAY);
        });
        return xs.length >= 3 ? median(xs) : null;
      })(),
      count_history: !!a.count_history,
      ...(() => {
        const recent = flags.filter((f) => f.account_id === a.id && f.status !== "real" && Date.parse(f.end_at) >= until - 30 * DAY);
        return { spike_flags: recent.length, spike_level: recent.some((f) => f.level === "high") ? "high" as const : recent.length ? "medium" as const : null, views_excluded: own.reduce((s, v) => s + (v.views_excluded ?? 0), 0) };
      })(),
      signups_stated: stated.length, signups_link: link.length, paid: payers.length, net_usd: net, conversion: n >= MIN_SIGNUPS ? payers.length / n : null,
      cost_usd: cost, cpm_usd: cost != null && gain.views > 0 ? (cost / gain.views) * 1000 : null, cost_per_signup: cost != null && n > 0 ? cost / n : null, cost_per_paid: cost != null && payers.length > 0 ? cost / payers.length : null,
    };
  };
  const accs = accounts.map(accountOut);

  // the days: views gained per day (and per account), sign-ups, stated ones, payers
  const daily: Summary["daily"] = [];
  const firstDay = startOfLocalDay(since, off);
  for (let t = firstDay; t < until; t += DAY) {
    const dayEnd = Math.min(t + DAY, until);
    const by: Record<string, number> = {};
    let views = 0;
    for (const v of videos) { const g = gainBetween(v, snapsBy.get(v.id) ?? [], Math.max(t, since), dayEnd, !!byAccount.get(v.account_id)?.count_history).views; if (g) { by[v.account_id] = (by[v.account_id] ?? 0) + g; views += g; } }
    const ss = S.filter((s) => inRange(s.created_at, Math.max(t, since), dayEnd));
    daily.push({ day: localDay(t, off), views, signups: ss.length, signups_stated: ss.filter((s) => accountById(s)).length, paid: ss.filter((s) => s.paid).length, by_account: by });
  }
  // the previous period, for the deltas
  const prevViews = videos.reduce((s, v) => s + gainBetween(v, snapsBy.get(v.id) ?? [], prevSince, since, !!byAccount.get(v.account_id)?.count_history).views, 0);
  const posted = (from: number, to: number) => videos.filter((v) => v.posted_at && inRange(v.posted_at, from, to)).length;
  const stated = S.filter((s) => accountById(s)).length, link = S.filter((s) => !accountById(s) && linkAccount(s)).length;
  const paidAll = S.filter((s) => s.paid), paidAttr = S.filter((s) => s.paid && (accountById(s) || linkAccount(s)));
  const totalGain = vids.reduce((g, v) => addGain(g, v.gain), zeroGain());
  const costs = accs.map((a) => a.cost_usd).filter((c): c is number => c != null);
  const cost = costs.length ? costs.reduce((s, c) => s + c, 0) : null;
  const attributed = stated + link;
  const eng = totalGain.likes + totalGain.comments + totalGain.shares + totalGain.saves;
  const kpis: Summary["kpis"] = {
    views: totalGain.views, views_prev: prevViews, videos: posted(since, until), videos_prev: posted(prevSince, since), signups: S.length, signups_prev: Sprev.length,
    signups_stated: stated, signups_link: link, signups_unknown: S.length - attributed, paid: paidAll.length, paid_prev: Sprev.filter((s) => s.paid).length, paid_attributed: paidAttr.length,
    conversion: S.length ? paidAll.length / S.length : null, conversion_attributed: attributed >= MIN_SIGNUPS ? paidAttr.length / attributed : null,
    net_usd: paidAttr.reduce((s, x) => s + x.net_usd, 0), engagement: rate(eng, totalGain.views),
    followers: accs.some((a) => a.followers != null) ? accs.reduce((s, a) => s + (a.followers ?? 0), 0) : null,
    followers_delta: accs.some((a) => a.followers_delta != null) ? accs.reduce((s, a) => s + (a.followers_delta ?? 0), 0) : null,
    cost_usd: cost, cpm_usd: cost != null && totalGain.views > 0 ? (cost / totalGain.views) * 1000 : null, cost_per_signup: cost != null && attributed > 0 ? cost / attributed : null, cost_per_paid: cost != null && paidAttr.length > 0 ? cost / paidAttr.length : null,
    ...(input.pulls ? (() => { const xs = input.pulls.filter((p) => inRange(p.at, since, until)); return { pull_calls: xs.length, pull_usd: Math.round(xs.reduce((s, p) => s + p.usd, 0) * 1e4) / 1e4 }; })() : {}),
    views_excluded: vids.reduce((s, v) => s + (v.views_excluded ?? 0), 0),
  };
  // what is pulling views now: the biggest gains of the last 24 hours, with their pace
  // (30 each: the app narrows them by account and feature, then shows 6)
  const now = [...vids].filter((v) => v.velocity_24h > 0).sort((x, y) => y.velocity_24h - x.velocity_24h).slice(0, 30);
  const now_1h = [...vids].filter((v) => v.pace_1h > 0).sort((x, y) => y.pace_1h - x.pace_1h || y.velocity_24h - x.velocity_24h).slice(0, 30);
  const now_7d = [...vids].filter((v) => v.velocity_7d > 0).sort((x, y) => y.velocity_7d - x.velocity_7d).slice(0, 30);
  // groups: a feature, an hour, a weekday, a length; each needs MIN_VIDEOS before it says anything
  const postedVids = vids.filter((v) => v.posted_at && inRange(v.posted_at, since, until));
  const by_feature = FEATURES.map(([feature, label]) => {
    const xs = vids.filter((v) => (v.feature ?? "none") === feature);
    const views = xs.reduce((s, v) => s + v.gain.views, 0), su = xs.reduce((s, v) => s + v.signups_stated + v.signups_link, 0), paid = xs.reduce((s, v) => s + v.paid, 0);
    return { feature, label, videos: xs.length, views, signups: su, paid, per_1k: views > 0 && xs.length >= MIN_VIDEOS ? (su / views) * 1000 : null, enough: xs.length >= MIN_VIDEOS };
  }).filter((f) => f.videos > 0);
  const group = <K,>(keys: K[], pick: (v: VideoOut) => K | null, label: (k: K) => any) => keys.map((k) => { const xs = postedVids.filter((v) => pick(v) === k); return { ...label(k), videos: xs.length, median_views: xs.length >= MIN_VIDEOS ? median(xs.map((v) => v.gain.views)) : null, enough: xs.length >= MIN_VIDEOS }; });
  const by_hour = group(Array.from({ length: 24 }, (_, i) => i), (v) => (v.posted_at ? localHour(Date.parse(v.posted_at), off) : null), (h) => ({ hour: h }));
  const by_weekday = group([0, 1, 2, 3, 4, 5, 6], (v) => (v.posted_at ? localWeekday(Date.parse(v.posted_at), off) : null), (d) => ({ day: d, label: DAYS[d] }));
  const by_length = group(LENGTHS.map((l) => l.key), (v) => (v.duration_s == null ? null : LENGTHS.find((l) => v.duration_s! >= l.from && v.duration_s! < l.to)?.key ?? null), (k) => { const l = LENGTHS.find((x) => x.key === k)!; return { key: l.key, label: l.label }; });
  const statedList = S.filter((s) => accountById(s) || s.heard_video).sort((x, y) => y.created_at.localeCompare(x.created_at)).slice(0, 60).map((s) => { const a = accountById(s); return { at: s.created_at, handle: a?.handle ?? null, platform: a?.platform ?? (s.heard ?? null), video: s.heard_video ?? null, country: s.country, paid: s.paid }; });
  const tracking = accounts.map((a) => a.tracking_since).filter(Boolean).sort()[0] ?? null;
  if (vids.some((v) => v.gain.revised)) notes.push("A platform revised a count downward on at least one video; the drop was not subtracted.");
  if (!accounts.some((a) => a.cost_usd_per_video != null || a.cost_usd_per_month != null)) notes.push("No account has a cost yet, so CPM and cost per sign-up are blank. Set costs under Accounts.");
  const sales = input.sales ? salesOf(input.sales) : null;
  const countries = topCountries(S, Sprev, input.signups, input.sales?.rows ?? null, { since, until });
  if (sales) {
    // each video and account carries its likely sales; the day rows carry the money
    const sv = new Map(sales.videos.map((x) => [x.id, x])), sa = new Map(sales.accounts.map((x) => [x.id, x]));
    for (const v of vids) { const x = sv.get(v.id); v.likely_signups = x?.likely_signups ?? 0; v.likely_sales = x?.likely_sales ?? 0; v.likely_usd = x?.likely_usd ?? 0; }
    for (const a of accs) { const x = sa.get(a.id); a.likely_signups = x?.likely_signups ?? 0; a.likely_sales = x?.likely_sales ?? 0; a.likely_usd = x?.likely_usd ?? 0; }
    const byDay = new Map(sales.daily.map((x) => [x.day, x]));
    for (const d of daily) { const x = byDay.get(d.day); d.revenue_usd = x?.usd ?? 0; d.new_customers = x?.new_customers ?? 0; }
  }
  if ((kpis.views_excluded ?? 0) > 0) notes.push(`${kpis.views_excluded!.toLocaleString("en-US")} views were left out as suspicious spikes (views with almost no likes). Review them under the bell.`);
  const spikes = input.spike_flags == null ? null : { unseen: flags.filter((f) => !f.seen_at && f.status === "open").length, open: flags.filter((f) => f.status === "open").length, high_open: flags.filter((f) => f.status === "open" && f.level === "high").length };
  return { range: { days: range.days, since: new Date(since).toISOString(), until: new Date(until).toISOString(), tracking_since: tracking }, kpis, daily, now, now_1h, now_7d, accounts: accs, videos: vids.sort((x, y) => y.gain.views - x.gain.views || (y.posted_at ?? "").localeCompare(x.posted_at ?? "")), stated: statedList, by_feature, by_hour, by_weekday, by_length, notes, sales, countries, spikes,
    ...(input.full_sales ? { gain_in: (id: string, from: number, to: number) => { const v = videoById.get(id); return v ? gainBetween(v, snapsBy.get(id) ?? [], from, to, !!byAccount.get(v.account_id)?.count_history) : zeroGain(); } } : {}) };

  function salesOf(si: SalesInput): SalesSummary {
    // every video counts toward a buyer, the ones the range hides too (a sale can come from any video moving at the time)
    const matched = (si.attribution ?? attribute(attributionInput({ accounts, videos: input.videos, snapshots: input.snapshots, signups: input.signups, spike_flags: input.spike_flags }, until))), match = matched.match;
    const buyers = new Map<string, BuyerInfo>();
    for (const s of input.signups) buyers.set(s.user_id, { user_id: s.user_id, signed_up_at: s.created_at, heard: s.heard, heard_account: s.heard_account, heard_video: s.heard_video, utm_source: s.utm_source, goals: s.goals ?? [], wants: s.wants ?? [], role: s.role ?? null, country: s.country, plan: s.plan ?? null, tools: si.tools.get(s.user_id) ?? [], internal: s.internal && !input.include_internal, came_for: s.came_for ?? null, first_tools: si.firstTools?.get(s.user_id) ?? [], pressed: s.pressed ?? null, opened: s.opened ?? [] });
    const apple = input.signups.filter((s) => s.billing_source === "apple" && s.paid && !s.internal && inRange(s.paid_at ?? s.created_at, since, until)).length;
    const out = summarizeSales({
      sales: si.rows, error: si.error ?? null, creatorPay: si.creatorPay, buyers,
      signups: input.signups.map((s) => ({ user_id: s.user_id, created_at: s.created_at, heard: s.heard, came_for: s.came_for ?? null, want: wantOf(s)?.kind ?? null, goals: s.goals ?? [], wants: s.wants ?? [], internal: s.internal && !input.include_internal })),
      range, views: totalGain.views, views_prev: prevViews,
      videos: input.videos.map((v) => ({ id: v.id, account_id: v.account_id })), match,
      apple_paid: apple, full: !!input.full_sales,
    });
    return input.full_sales ? { ...out, answers: matched.answers } : out;
  }
}

// ---------------------------------------------------------------------------------------------------
// Loading the rows
// ---------------------------------------------------------------------------------------------------
export type Loaded = { accounts: AccountRow[]; videos: VideoRow[]; snapshots: SnapshotRow[]; account_snapshots: AccountSnapshotRow[]; signups: SignupRow[]; pulls?: Array<{ at: string; usd: number }>;
  /** suspicious spike flags (content_spike_flags); null when the table is not there yet */
  spike_flags?: SpikeFlagRow[] | null };

export { readAll } from "./read-all.js";
import { gate, inPages, readAll, readAllWide } from "./read-all.js";

/** Everything the summary needs. Snapshots are loaded whole (small for months: only changed readings are written). */
export async function loadContent(sb: SupabaseClient, opts: { since: number; isInternal: (email: string | null | undefined) => boolean }): Promise<Loaded> {
  // Dec 28 2026: read side by side, at most six questions to the database at once (as the Admin numbers are). One after the
  // other, the same rows took 52 s on the server.
  const go = gate(6), all = <T,>(page: (a: number, b: number) => PromiseLike<{ data: any; error: any }>, cap?: number) => readAllWide<T>(go, page, cap);
  const since = new Date(opts.since - 60 * DAY).toISOString(), admin: any = (sb as any).auth?.admin;
  const [acc, vids, asnaps, snaps, custRows, users, ev, steps, ev2, fl] = await Promise.all([
    go(async () => { const r = await sb.from("content_accounts").select("*").order("created_at"); if (r.error) throw r.error; return r; }),
    // every column but the transcript (up to 20 KB a video since the feature labels, Dec 20 2026; the page never shows it)
    all<VideoRow>((a, b) => sb.from("content_videos").select(VIDEO_COLUMNS).order("posted_at", { ascending: false }).order("id").range(a, b), 20_000),
    all<AccountSnapshotRow>((a, b) => sb.from("content_account_snapshots").select("account_id,day,followers").order("day").order("account_id").range(a, b)),
    all<SnapshotRow>((a, b) => sb.from("content_snapshots").select("video_id,captured_at,views,likes,comments,shares,saves").order("captured_at", { ascending: true }).range(a, b), 200_000),
    // sign-ups: the answers at sign-up, the plan, the first paid invoice and the net cash in (Stripe fee removed)
    all<any>((a, b) => sb.from("studio_customers").select("user_id,created_at,onboarding,plan_id,status,stripe_customer_id,billing_source,owner_pass,country,affiliate_code").gte("created_at", since).order("created_at", { ascending: false }).order("user_id").range(a, b)),
    // a page that fails ends the list, as before
    admin?.listUsers ? inPages<any>((n) => go(async () => ((await admin.listUsers({ page: n + 1, perPage: 1000 }).catch(() => null))?.data?.users ?? []) as any[]), 20) : [],
    all<any>((a, b) => sb.from("studio_stripe_events").select("type,received_at,payload").eq("type", "invoice.paid").gte("received_at", since).order("received_at").order("id").range(a, b), 50_000),
    go(() => firstSteps(sb, opts.since - 60 * DAY)),
    // what this page's readings cost (every ScrapeCreators call made for it is booked in studio_events with use=content)
    all<any>((a, b) => sb.from("studio_events").select("created_at,usd").eq("kind", "vendor").in("name", ["scrapecreators", "monid"]).eq("props->>use", "content").gte("created_at", new Date(opts.since).toISOString()).order("created_at", { ascending: false }).order("id").range(a, b), 100_000),
    // the suspicious spike flags (null while the table is missing: the page still works)
    go(async () => sb.from("content_spike_flags").select("id,video_id,account_id,level,status,start_at,end_at,views,likes,comments,excess_views,seen_at").order("start_at").limit(5000)),
  ]);
  const emails = new Map<string, string | null>(users.map((u) => [u.id, u.email ?? null]));
  const ids = custRows.map((c) => c.stripe_customer_id).filter(Boolean);
  const paidAt = new Map<string, string>(), net = new Map<string, number>();
  if (ids.length) {
    for (const e of ev) {
      const o = e.payload?.data?.object ?? {}, c = o.customer;
      if (!c || o.livemode === false) continue;
      const paid = Number(o.amount_paid ?? 0) / 100;
      if (!(paid > 0)) continue;
      if (!paidAt.has(c)) paidAt.set(c, e.received_at);
      net.set(c, (net.get(c) ?? 0) + paid * (1 - 0.029) - 0.3);
    }
  }
  const signups: SignupRow[] = custRows.map((c) => {
    const ob = c.onboarding ?? {}, email = emails.get(c.user_id) ?? null;
    const real = !!c.stripe_customer_id && paidAt.has(c.stripe_customer_id) || (c.billing_source === "apple" && ["active", "trialing", "past_due"].includes(String(c.status)));
    const list = (x: any) => (Array.isArray(x) ? x.filter((y) => typeof y === "string").slice(0, 20) : []);
    return { user_id: c.user_id, created_at: c.created_at, heard: ob.heard ?? null, heard_account: ob.heard_account ?? null, heard_video: ob.heard_video ?? null, utm_source: ob.attribution?.utm_source ?? null, ref: ob.attribution?.ref ?? null, aff: c.affiliate_code ?? ob.attribution?.aff ?? null, country: c.country ?? null,
      paid: real && !c.owner_pass, paid_at: c.stripe_customer_id ? paidAt.get(c.stripe_customer_id) ?? null : null, net_usd: c.stripe_customer_id ? net.get(c.stripe_customer_id) ?? 0 : 0, internal: !!c.owner_pass || opts.isInternal(email),
      goals: list(ob.goals), wants: list(ob.wants), role: typeof ob.role === "string" ? ob.role : null, came_for: typeof ob.came_for === "string" ? ob.came_for.slice(0, 40) : null, plan: c.plan_id ?? null, stripe_customer_id: c.stripe_customer_id ?? null, billing_source: c.billing_source ?? null,
      first_at: Number.isFinite(Date.parse(ob.attribution?.at)) ? new Date(ob.attribution.at).toISOString() : null, ...stepsOfPerson(ob.attribution?.pressed, steps.get(c.user_id)) };
  });
  const pulls = ev2.map((e) => ({ at: e.created_at, usd: Number(e.usd) || 0 }));
  const spike_flags = fl.error ? null : ((fl.data ?? []) as SpikeFlagRow[]);
  if (fl.error && !/does not exist|schema cache/i.test(fl.error.message)) console.log(`[content] spike flags: ${fl.error.message.slice(0, 160)}`);
  return { accounts: (acc.data ?? []) as AccountRow[], videos: vids, snapshots: snaps, account_snapshots: asnaps, signups, pulls, spike_flags };
}

type FirstSteps = { pressed: string | null; opened: string[]; made: string | null };
/** What each person did first (migrations/2026_12_24_content_first_steps.sql). Without the function, or when it fails, the
 *  page still works: people are matched by their answers alone. */
async function firstSteps(sb: SupabaseClient, since: number): Promise<Map<string, FirstSteps>> {
  const out = new Map<string, FirstSteps>();
  try {
    const r = await sb.rpc("content_first_steps", { p_since: new Date(since).toISOString() });
    if (r.error) { console.log(`[content] first steps: ${r.error.message.slice(0, 160)}`); return out; }
    for (const x of Array.isArray(r.data) ? r.data : []) out.set(x[0], { pressed: x[1] ?? null, opened: x[2] ?? [], made: x[3] ?? null });
  } catch (e: any) { console.log(`[content] first steps: ${String(e?.message ?? e).slice(0, 160)}`); }
  return out;
}
/** What the app kept of their presses before sign-up (attribution.pressed, from Dec 24 2026) comes first: it also has the
 *  ones who pressed a tool, closed the box and signed up later. A press that says nothing (a chat) gives way to one that does. */
export function stepsOfPerson(kept: unknown, s: FirstSteps | undefined): { pressed: string | null; opened: string[]; made: string | null } {
  const all = [...(typeof kept === "string" ? kept.split(" ").filter((x) => /^[a-z][a-z0-9_-]{1,31}$/.test(x)).slice(0, 5) : []), ...(s?.pressed ? [s.pressed] : [])];
  return { pressed: all.find((x) => kindOfTool(x)) ?? all[0] ?? null, opened: s?.opened ?? [], made: s?.made ?? null };
}

/** The range from the page's "days" and the viewer's time zone: whole local days back from now ("all" = since tracking). */
/** A custom range: whole local days from `from` to `to` (YYYY-MM-DD, inclusive), capped at now. Null when the dates make no sense. */
export function rangeBetween(from: string, to: string, tz_offset_min: number, now = Date.now()): Range | null {
  const day = (s: string) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s ?? "")); return m ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) - tz_offset_min * 60_000 : NaN; };
  const a = day(from), b = day(to);
  if (!Number.isFinite(a) || !Number.isFinite(b) || b < a || b - a > 400 * DAY) return null;
  const since = a, until = Math.min(b + DAY, now);
  if (until <= since) return null;
  return { days: Math.round((b - a) / DAY) + 1, since, until, tz_offset_min };
}

export function rangeFor(days: number | null, tz_offset_min: number, now = Date.now(), trackingSince: string | null = null, earliestPost: string | null = null): Range {
  const until = now;
  if (days == null) {
    const starts = [trackingSince, earliestPost].filter(Boolean).map((x) => Date.parse(x!)).filter(Number.isFinite);
    return { days: null, since: starts.length ? startOfLocalDay(Math.min(...starts), tz_offset_min) : now - 365 * DAY, until, tz_offset_min };
  }
  return { days, since: startOfLocalDay(now, tz_offset_min) - (days - 1) * DAY, until, tz_offset_min };
}

/** Public-safe view of an account for the question after sign-up. */
export function accountForSignup(a: AccountRow): { id: string; platform: string; handle: string; display_name: string | null; avatar_key: string | null } {
  return { id: a.id, platform: a.platform, handle: a.handle, display_name: a.display_name, avatar_key: a.avatar_key };
}

/** What the owner may set on an account; anything else is dropped. */
export function sanitizeAccountInput(input: any): Partial<AccountRow> | { error: string } {
  const out: Record<string, any> = {};
  if (input?.platform != null) { if (!(PLATFORMS as readonly string[]).includes(input.platform)) return { error: "invalid_platform" }; out.platform = input.platform; }
  if (input?.handle != null) { const h = String(input.handle).trim().replace(/^@/, ""); if (!/^[A-Za-z0-9._-]{1,64}$/.test(h)) return { error: "invalid_handle" }; out.handle = h; }
  if (input?.url != null) { const u = String(input.url).trim().slice(0, 300); if (u && !/^https:\/\/(www\.)?(tiktok\.com|instagram\.com|youtube\.com)\//.test(u)) return { error: "invalid_url" }; out.url = u || null; }
  if (input?.owner_kind != null) { if (!["ours", "creator"].includes(input.owner_kind)) return { error: "invalid_owner_kind" }; out.owner_kind = input.owner_kind; }
  for (const k of ["cost_usd_per_video", "cost_usd_per_month"]) if (k in (input ?? {})) { const v = input[k]; if (v === null || v === "") out[k] = null; else { const n = Number(v); if (!Number.isFinite(n) || n < 0 || n > 100000) return { error: `invalid_${k}` }; out[k] = Math.round(n * 100) / 100; } }
  if ("default_feature" in (input ?? {})) { const f = input.default_feature; if (f === null || f === "") out.default_feature = null; else if (FEATURE_IDS.has(String(f))) out.default_feature = String(f); else return { error: "invalid_feature" }; }
  if (input?.enabled != null) out.enabled = !!input.enabled;
  if (input?.count_history != null) out.count_history = !!input.count_history;
  return out;
}
/** A handle and platform from a pasted profile link, when the owner gives a link instead of a handle. */
export function parseProfileLink(s: string): { platform: Platform; handle: string } | null {
  const m = String(s ?? "").trim().match(/^https?:\/\/(?:www\.)?(tiktok\.com\/@|instagram\.com\/|youtube\.com\/@)([A-Za-z0-9._-]{1,64})/i);
  if (!m) return null;
  const platform: Platform = /tiktok/i.test(m[1]) ? "tiktok" : /instagram/i.test(m[1]) ? "instagram" : "youtube";
  return { platform, handle: m[2] };
}

// ---------------------------------------------------------------------------------------------------
// Keeping the readings table small
// ---------------------------------------------------------------------------------------------------
export const THIN_AFTER_DAYS = 7;
/** Of the readings older than a week, keep the last one of each video on each day and drop the rest; hourly detail stays for
 *  the week the page can show it by the hour. Returns how many rows went. */
export async function thinSnapshots(sb: SupabaseClient, now = Date.now()): Promise<number> {
  const cutoff = new Date(now - THIN_AFTER_DAYS * DAY).toISOString();
  const old: Array<{ id: number; video_id: string; captured_at: string }> = [];
  for (let from = 0; from < 100_000; from += 1000) {
    const r = await sb.from("content_snapshots").select("id,video_id,captured_at").lt("captured_at", cutoff).order("captured_at", { ascending: true }).range(from, from + 999);
    if (r.error) throw r.error;
    old.push(...((r.data ?? []) as any[]));
    if ((r.data ?? []).length < 1000) break;
  }
  const keep = new Map<string, number>(); // video:day -> id of the last reading that day
  for (const s of old) keep.set(`${s.video_id}:${s.captured_at.slice(0, 10)}`, s.id);
  const keepIds = new Set(keep.values());
  const drop = old.filter((s) => !keepIds.has(s.id)).map((s) => s.id);
  for (let i = 0; i < drop.length; i += 500) {
    const r = await sb.from("content_snapshots").delete().in("id", drop.slice(i, i + 500));
    if (r.error) throw r.error;
  }
  return drop.length;
}
