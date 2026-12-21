/**
 * Monid (api.monid.ai): one prepaid wallet for many data providers, paid per call. Used for the Content page's Instagram
 * reel lists (AnyAPI's /instagram.user_reels), where ScrapeCreators' paging stops early: on Dec 15 2026 it walked
 * @berghustles to the end 4 of 4 times and @alic1ips (248 reels) once, at $0.00055 a call, while ScrapeCreators stopped
 * at 12 of 122 and 24 of 254. TikTok stays on ScrapeCreators (Monid's TikTok list has the region gap).
 *
 * The key lives only in Render's environment (MONID_API_KEY); it is never logged.
 */
import { recordEvent } from "./studio-events.js";
import { igShortcodeTime, type PerfPost } from "./studio-performance.js";

export const MONID_API = "https://api.monid.ai";
/** The most one reels call may cost: covers AnyAPI's quokka ($0.00054), apiall ($0.00095) and kiwi ($0.0012) routes. */
export const MONID_MAX_COST_USD = 0.0013;
const LISTED_USD = 0.00055;
const POLL_MS = 1500, POLL_FOR_MS = 60_000;

export type MonidDeps = { env?: Record<string, string | undefined>; fetch?: typeof fetch; sleep?: (ms: number) => Promise<void> };

export class MonidError extends Error { constructor(public code: string, message?: string) { super(message ?? code); } }

/** Run one endpoint and wait for its answer (Monid answers 202 while the provider works; the run is then read back). */
export async function monidRun(deps: MonidDeps, provider: string, endpoint: string, body: Record<string, unknown>, use = "content"): Promise<any> {
  const env = deps.env ?? process.env, key = env.MONID_API_KEY;
  if (!key) throw new MonidError("monid_unconfigured");
  const f = deps.fetch ?? fetch, sleep = deps.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const headers = { Authorization: `Bearer ${key}`, "Content-Type": "application/json", accept: "application/json" };
  const r = await f(`${MONID_API}/v1/run`, { method: "POST", headers, body: JSON.stringify({ provider, endpoint, input: { body } }), signal: AbortSignal.timeout(45_000) });
  let j: any = await r.json().catch(() => null);
  if (!j || (r.status >= 400 && r.status !== 404)) throw new MonidError(`monid_http_${r.status}`, String(j?.message ?? j?.error ?? r.status).slice(0, 160));
  const t0 = Date.now();
  while (["RUNNING", "PENDING", "QUEUED"].includes(String(j?.status)) && j?.runId && Date.now() - t0 < POLL_FOR_MS) {
    await sleep(POLL_MS);
    const g = await f(`${MONID_API}/v1/runs/${encodeURIComponent(j.runId)}`, { headers, signal: AbortSignal.timeout(30_000) });
    j = (await g.json().catch(() => null)) ?? j;
  }
  const usd = Number(j?.price?.amount?.value ?? LISTED_USD);
  recordEvent({ kind: "vendor", name: "monid", usd: Number.isFinite(usd) ? usd : LISTED_USD, props: { path: `${provider}${endpoint}`, status: j?.providerResponse?.httpStatus ?? r.status, use } });
  if (["RUNNING", "PENDING", "QUEUED"].includes(String(j?.status))) throw new MonidError("monid_timeout");
  const http = Number(j?.providerResponse?.httpStatus ?? (j?.status === "COMPLETED" ? 200 : 0));
  if (http === 404) throw new MonidError("account_not_found");
  // the provider's own words travel with the error (Dec 21 2026: @berghustles failed 7 of 10 reads as "monid_provider_400"
  // with no reason kept), cut short; they never hold the key
  if (http !== 200 || j?.status !== "COMPLETED") throw new MonidError(`monid_provider_${http || String(j?.status ?? "failed").toLowerCase()}`, providerWords(j));
  return j.output;
}

/** What a failed run says about why, in under 200 characters (the provider's message, error or body). */
export function providerWords(j: any): string {
  const pr = j?.providerResponse ?? {}, b = pr.body ?? pr.data ?? j?.output ?? null;
  const pick = [b?.message, b?.error?.message, b?.error, b?.detail, pr.message, j?.error?.message, j?.error, j?.message].find((x) => typeof x === "string" && x.trim());
  const txt = pick ?? (b != null ? JSON.stringify(b) : "");
  return String(txt).replace(/\s+/g, " ").slice(0, 200);
}
const num = (v: any) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));

/** AnyAPI's reel items as our posts. createdUtc is Unix seconds; the picture is the first media item's url. */
export function parseMonidReels(output: any): PerfPost[] {
  return ((output?.data?.reels ?? []) as any[]).filter((x) => /^[A-Za-z0-9_-]{5,64}$/.test(String(x?.shortcode ?? ""))).map((x) => {
    const pic = Array.isArray(x.media) ? x.media.find((m: any) => m?.url)?.url ?? null : null;
    const t = num(x.createdUtc);
    return {
      platform: "instagram" as const, platform_post_id: String(x.shortcode), url: `https://www.instagram.com/reel/${x.shortcode}/`,
      caption: x.caption ?? null, published_at: t ? new Date((t > 1e12 ? t : t * 1000)).toISOString() : igShortcodeTime(String(x.shortcode)), duration_s: num(x.durationSeconds), thumb_url: pic,
      views: num(x.views), likes: x.countsHidden ? null : num(x.likes), comments: num(x.comments), shares: num(x.reshares ?? x.reposts), saves: num(x.saves),
    };
  });
}

/** Up to `pages` pages of an Instagram account's reels through Monid. Pages can overlap, so a page that adds nothing ends
 *  the walk. An empty page is asked once more before it counts (as with ScrapeCreators). */
export async function monidInstagramReels(deps: MonidDeps, handle: string, pages: number, opts: { route?: string | null; use?: string } = {}): Promise<PerfPost[]> {
  const env = deps.env ?? process.env;
  const route = opts.route === undefined ? env.CONTENT_MONID_ROUTE?.trim() || undefined : opts.route || undefined;
  const seen = new Map<string, PerfPost>();
  let cursor: string | null = null;
  for (let i = 0; i < pages; i++) {
    const body: Record<string, unknown> = { handle: handle.replace(/^@/, ""), max_cost_usd: MONID_MAX_COST_USD, ...(route ? { route } : {}), ...(cursor ? { cursor } : {}) };
    let out = await monidRun(deps, "anyapi", "/instagram.user_reels", body, opts.use);
    let got = parseMonidReels(out);
    if (!got.length && (i > 0 || seen.size === 0)) { await (deps.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms))))(1500); out = await monidRun(deps, "anyapi", "/instagram.user_reels", body, opts.use); got = parseMonidReels(out); }
    let added = 0;
    for (const p of got) if (!seen.has(p.platform_post_id)) { seen.set(p.platform_post_id, p); added++; }
    cursor = out?.data?.nextCursor ? String(out.data.nextCursor) : null;
    if (!cursor || (i > 0 && added === 0)) break;
  }
  return [...seen.values()];
}

// ---------------------------------------------------------------------------------------------------
// TikTok, side by side only (CONTENT_TT_COMPARE): Monid's TikTok lists, read next to ScrapeCreators and logged, never
// stored. Dec 15 2026: AnyAPI's default route returned 3 to 5 videos per account (the region gap ScrapeCreators has
// without region=US); Litescrape ($0.00015 a call, "alpha") was not yet tried.
// ---------------------------------------------------------------------------------------------------
export const TT_SOURCES: Record<string, { provider: string; endpoint: string; body: (handle: string, cursor: string | null) => Record<string, unknown> }> = {
  anyapi: { provider: "anyapi", endpoint: "/tiktok.profile_videos", body: (handle, cursor) => ({ handle, max_cost_usd: MONID_MAX_COST_USD, ...(cursor ? { cursor } : {}) }) },
  litescrape: { provider: "litescrape", endpoint: "/tiktok/profile-videos", body: (handle, cursor) => ({ handle, count: 30, ...(cursor ? { cursor } : {}) }) },
};
export const ttSources = (env: Record<string, string | undefined>) => env.MONID_API_KEY ? String(env.CONTENT_TT_COMPARE ?? "").split(",").map((s) => s.trim().toLowerCase()).filter((s) => s in TT_SOURCES) : [];

/** The video list in any of these answers: the first array (a few levels down) whose items carry a numeric id. */
export function tiktokItems(output: any): Array<{ id: string; views: number | null }> {
  const looks = (a: any) => Array.isArray(a) && a.some((x) => x && /^\d{5,30}$/.test(String(x.id ?? x.aweme_id ?? x.video_id ?? x.videoId ?? "")));
  const find = (o: any, depth: number): any[] | null => {
    if (!o || typeof o !== "object" || depth > 3) return null;
    if (looks(o)) return o;
    for (const k of ["data", "items", "videos", "itemList", "aweme_list", "posts", "result"]) { const r = find(o[k], depth + 1); if (r) return r; }
    for (const v of Object.values(o)) { const r = Array.isArray(v) || (v && typeof v === "object") ? find(v, depth + 1) : null; if (r) return r; }
    return null;
  };
  return (find(output, 0) ?? []).map((x: any) => ({ id: String(x.id ?? x.aweme_id ?? x.video_id ?? x.videoId), views: num(x.views ?? x.playCount ?? x.stats?.playCount ?? x.statsV2?.playCount ?? x.statistics?.play_count) })).filter((x) => /^\d{5,30}$/.test(x.id));
}
const ttCursor = (o: any): string | null => {
  const more = o?.hasMore ?? o?.has_more ?? o?.data?.hasMore ?? o?.data?.has_more;
  const c = o?.data?.nextCursor ?? o?.nextCursor ?? o?.cursor ?? o?.data?.cursor ?? o?.max_cursor ?? o?.data?.max_cursor ?? null;
  return more === false || c == null || c === "" || c === 0 || c === "0" ? null : String(c);
};

/** Up to `pages` pages of one TikTok source; stops when a page adds nothing. */
export async function monidTikTokIds(deps: MonidDeps, source: string, handle: string, pages = 3): Promise<Map<string, number | null>> {
  const s = TT_SOURCES[source]; if (!s) throw new MonidError("unknown_source");
  const seen = new Map<string, number | null>(); let cursor: string | null = null;
  for (let i = 0; i < pages; i++) {
    const out = await monidRun(deps, s.provider, s.endpoint, s.body(handle.replace(/^@/, ""), cursor), "content_compare");
    let added = 0; for (const x of tiktokItems(out)) if (!seen.has(x.id)) { seen.set(x.id, x.views); added++; }
    cursor = ttCursor(out);
    if (!cursor || added === 0) break;
  }
  return seen;
}
