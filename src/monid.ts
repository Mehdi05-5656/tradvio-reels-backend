/**
 * Monid (api.monid.ai): one prepaid wallet for many data providers, paid per call. Used for the Content page's Instagram
 * reel lists (AnyAPI's /instagram.user_reels), where ScrapeCreators' paging stops early: on Dec 15 2026 it walked
 * @berghustles to the end 4 of 4 times and @alic1ips (248 reels) once, at $0.00055 a call, while ScrapeCreators stopped
 * at 12 of 122 and 24 of 254. TikTok stays on ScrapeCreators (Monid's TikTok list has the region gap).
 *
 * The key lives only in Render's environment (MONID_API_KEY); it is never logged.
 */
import { recordEvent } from "./studio-events.js";
import type { PerfPost } from "./studio-performance.js";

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
  if (http !== 200 || j?.status !== "COMPLETED") throw new MonidError(`monid_provider_${http || String(j?.status ?? "failed").toLowerCase()}`);
  return j.output;
}

const num = (v: any) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));

/** AnyAPI's reel items as our posts. createdUtc is Unix seconds; the picture is the first media item's url. */
export function parseMonidReels(output: any): PerfPost[] {
  return ((output?.data?.reels ?? []) as any[]).filter((x) => /^[A-Za-z0-9_-]{5,64}$/.test(String(x?.shortcode ?? ""))).map((x) => {
    const pic = Array.isArray(x.media) ? x.media.find((m: any) => m?.url)?.url ?? null : null;
    const t = num(x.createdUtc);
    return {
      platform: "instagram" as const, platform_post_id: String(x.shortcode), url: `https://www.instagram.com/reel/${x.shortcode}/`,
      caption: x.caption ?? null, published_at: t ? new Date((t > 1e12 ? t : t * 1000)).toISOString() : null, duration_s: num(x.durationSeconds), thumb_url: pic,
      views: num(x.views), likes: x.countsHidden ? null : num(x.likes), comments: num(x.comments), shares: num(x.reshares ?? x.reposts), saves: num(x.saves),
    };
  });
}

/** Up to `pages` pages of an Instagram account's reels through Monid. Pages can overlap, so a page that adds nothing ends
 *  the walk. An empty page is asked once more before it counts (as with ScrapeCreators). */
export async function monidInstagramReels(deps: MonidDeps, handle: string, pages: number): Promise<PerfPost[]> {
  const env = deps.env ?? process.env;
  const route = env.CONTENT_MONID_ROUTE?.trim() || undefined;
  const seen = new Map<string, PerfPost>();
  let cursor: string | null = null;
  for (let i = 0; i < pages; i++) {
    const body: Record<string, unknown> = { handle: handle.replace(/^@/, ""), max_cost_usd: MONID_MAX_COST_USD, ...(route ? { route } : {}), ...(cursor ? { cursor } : {}) };
    let out = await monidRun(deps, "anyapi", "/instagram.user_reels", body);
    let got = parseMonidReels(out);
    if (!got.length && (i > 0 || seen.size === 0)) { await (deps.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms))))(1500); out = await monidRun(deps, "anyapi", "/instagram.user_reels", body); got = parseMonidReels(out); }
    let added = 0;
    for (const p of got) if (!seen.has(p.platform_post_id)) { seen.set(p.platform_post_id, p); added++; }
    cursor = out?.data?.nextCursor ? String(out.data.nextCursor) : null;
    if (!cursor || (i > 0 && added === 0)) break;
  }
  return [...seen.values()];
}
