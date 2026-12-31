// The Content page's numbers, worked out from one read of its tables (Dec 28 2026: moved here unchanged from
// studio-content-perf-routes.ts so the same code runs on the Content thread, content-worker.ts, or on the server's own).
//
// WHY: one open of the page reads some 140 pages of rows (32,000 sign-ups, 34,000 users, 44,000 booked calls, 26,000
// readings) and matches every buyer to the videos. On the web server's own thread that took 112 to 194 s on Dec 28 2026
// (10:24 to 10:37 PT) while customers' requests waited up to 20 s.
import type { SupabaseClient } from "@supabase/supabase-js";
import { isInternalEmail } from "./studio-admin-auth.js";
import { attributeAsync, type Attribution } from "./studio-content-attribution.js";
import { loadCharges, loadCreatorPay, loadFirstTools, loadSales, loadTools } from "./studio-content-sales.js";
import { featureReport } from "./studio-content-feature-report.js";
import { attributionInput, loadContent, rangeBetween, rangeFor, summarize, FEATURES, type Deps, type Loaded, type SalesInput } from "./studio-content-perf.js";

export const SIGN_TTL_S = 3600;
const MAX_VIDEOS = 600, KEEP_MS = 60_000;

/** One ask: the page's numbers or the four features side by side. days null = all time; from/to (local days) win over days.
 *  pulling: whether the server is reading the accounts right now (it knows, the thread does not). */
export type ContentAsk = { fn: "page" | "features"; days: number | null; tz: number; from: string | null; to: string | null; hide_pre: boolean; internal: boolean; fresh: boolean; pulling: boolean; now?: number };
/** Something was changed: what was read before must not be shown again. */
export type ContentDrop = { fn: "drop"; what: "data" | "sales" };
export type ContentCall = ContentAsk | ContentDrop;
export type ContentDeps = Deps & { load?: typeof loadContent; sales?: (sb: SupabaseClient, data: Loaded) => Promise<SalesInput> };

/** Links to the pictures, by their place in storage. */
export async function signAll(sb: SupabaseClient, keys: string[]): Promise<Map<string, string>> {
  const uniq = [...new Set(keys.filter(Boolean))];
  if (!uniq.length) return new Map();
  try {
    const r = await sb.storage.from("studio-outputs").createSignedUrls(uniq, SIGN_TTL_S);
    return new Map(((r.data ?? []) as any[]).filter((x) => x?.signedUrl && x?.path).map((x) => [x.path, x.signedUrl]));
  } catch { return new Map(); }
}

/** Answers the page's asks, on whichever thread calls it. The rows are kept a minute, counted from when their read ended
 *  (a read can take longer than a minute by itself: counted from its start, as before Dec 28 2026, it was old when it
 *  arrived and every change of the period read everything again); ?fresh=1 reads again. status 400 = a range that makes no sense. */
export function contentAnswerer(sbFn: () => SupabaseClient, deps: ContentDeps = {}): (c: ContentCall) => Promise<{ status: number; body: string }> {
  const env = deps.env ?? process.env;
  const load = deps.load ?? loadContent;
  let cache: { at: number; data: Loaded } | null = null;
  let loading: Promise<Loaded> | null = null;
  let drops = 0; // changes made so far: a read that began before a change is not kept for the asks after it
  // the sales: Stripe's charges (read at most every 5 minutes, one read at a time), the creator pay and buyers' tools
  let salesCache: { at: number; data: SalesInput } | null = null;
  let salesLoading: Promise<SalesInput> | null = null;
  const SALES_TTL_MS = 5 * 60_000;
  const stale = (now: number, fresh: boolean) => !salesCache || fresh || now - salesCache.at >= SALES_TTL_MS;
  // Stripe is asked while the rows are still being read (Dec 28 2026: it used to start after them)
  let charges: Promise<any[]> | null = null;
  const askStripe = (now: number, fresh: boolean) => { if (deps.sales || charges || salesLoading || !stale(now, fresh)) return; charges = loadCharges(deps); charges.catch(() => {}); };
  const readSales = deps.sales ?? (async (sb: SupabaseClient, data: Loaded): Promise<SalesInput> => {
    const asked = charges ?? loadCharges(deps); charges = null;
    const byCustomer = new Map(data.signups.filter((x) => x.stripe_customer_id).map((x) => [x.stripe_customer_id!, x.user_id]));
    const [rows, creatorPay] = await Promise.all([
      loadSales(deps, (c) => (c ? byCustomer.get(c) ?? null : null), asked).then((r) => ({ r, error: null as string | null })).catch((e) => ({ r: null, error: String(e?.message ?? e).slice(0, 120) })),
      loadCreatorPay(sb).catch((e) => { console.log(`[content] creator pay: ${String(e?.message ?? e).slice(0, 120)}`); return { rows: [], ready: false }; }),
    ]);
    const buyerIds = rows.r ? rows.r.map((x) => x.user_id!).filter(Boolean) : [];
    const [tools, firstTools] = await Promise.all([buyerIds.length ? loadTools(sb, buyerIds).catch(() => new Map()) : new Map(), buyerIds.length ? loadFirstTools(sb, buyerIds).catch(() => new Map()) : new Map()]);
    if (rows.error) console.log(`[content] sales: ${rows.error}`);
    return { rows: rows.r, error: rows.error, creatorPay, tools, firstTools };
  });
  // who was matched to which video: worked out again when the readings are 5 minutes old, or at once when a label, a spike
  // verdict or a hidden video changes; in steps, so a page load never holds the server
  let matched: { at: number; key: string; value: Attribution } | null = null, matching: Promise<Attribution> | null = null;
  const matchKey = (d: Loaded) => [...(d.spike_flags ?? []).map((f) => `${f.id}${f.status}${f.level}`), ...d.videos.map((v) => `${v.id}${v.tags?.feature ?? ""}${v.hidden ? 1 : 0}`)].join();
  const matchFor = async (data: Loaded, now: number, fresh: boolean): Promise<Attribution> => {
    const key = matchKey(data);
    if (matched && !fresh && matched.key === key && now - matched.at < SALES_TTL_MS) return matched.value;
    matching ??= attributeAsync(attributionInput(data, now)).then((value) => { matched = { at: now, key, value }; return value; }).finally(() => { matching = null; });
    return matching;
  };
  const salesFor = async (sb: SupabaseClient, data: Loaded, now: number, fresh: boolean): Promise<SalesInput> => {
    if (stale(now, fresh)) {
      salesLoading ??= readSales(sb, data).then((d) => { salesCache = { at: now, data: d }; return d; }).finally(() => { salesLoading = null; });
      const [d, attribution] = await Promise.all([salesLoading, matchFor(data, now, fresh)]);
      return { ...d, attribution };
    }
    return { ...salesCache!.data, attribution: await matchFor(data, now, fresh) };
  };
  const rows = async (sb: SupabaseClient, now: number, fresh: boolean): Promise<Loaded> => {
    if (cache && !fresh && now - cache.at <= KEEP_MS) return cache.data;
    const t = Date.now(), before = drops;
    // the read's end on the caller's clock (tests set it)
    loading ??= load(sb, { since: now - 400 * 86400_000, isInternal: (e) => isInternalEmail(e, env) }).then((data) => { if (before === drops) cache = { at: now + (Date.now() - t), data }; return data; }).finally(() => { loading = null; });
    return loading;
  };
  const ok = (x: unknown) => ({ status: 200, body: JSON.stringify(x) }), bad = (x: unknown) => ({ status: 400, body: JSON.stringify(x) });
  const pageOf = async (c: ContentAsk, now: number) => {
    const sb = sbFn(), { days, tz } = c;
    // one load at a time: reads that arrive together wait for the same one (Dec 10 2026: two or three of the page's
    // reads each loaded every sign-up at once, 0.4 GB more memory, while the server was already held)
    const t0 = Date.now();
    askStripe(now, c.fresh);
    const data = await rows(sb, now, c.fresh);
    const loadedMs = Date.now() - t0;
    const tracking = data.accounts.map((a) => a.tracking_since).filter(Boolean).sort()[0] ?? null;
    // "all time" reaches back to the oldest post of an account that counts its history
    const history = new Set(data.accounts.filter((a) => a.count_history).map((a) => a.id));
    const earliest = data.videos.filter((v) => history.has(v.account_id) && v.posted_at).map((v) => v.posted_at!).sort()[0] ?? null;
    const custom = c.from != null && c.to != null ? rangeBetween(c.from, c.to, tz, now) : null;
    if (c.from != null && !custom) return bad({ error: "invalid_range", detail: "from and to are days (YYYY-MM-DD), from first, at most 400 days apart" });
    const sales = await salesFor(sb, data, now, c.fresh);
    const summary = summarize({ ...data, range: custom ?? rangeFor(days, tz, now, tracking, earliest), hide_pre: c.hide_pre, include_internal: c.internal, sales });
    // the page lists at most MAX_VIDEOS videos (the biggest gains first, every one that brought a sign-up kept): the
    // stress test put 12,000 videos at 9 MB a response, which no page needs
    const videos_total = summary.videos.length;
    if (summary.videos.length > MAX_VIDEOS) {
      const keep = new Set([...summary.videos.filter((v) => v.signups_stated + v.signups_link + v.paid > 0 || (v.likely_sales ?? 0) > 0).map((v) => v.id), ...(summary.sales?.videos ?? []).map((x) => x.id)]);
      summary.videos = summary.videos.filter((v, i) => i < MAX_VIDEOS || keep.has(v.id));
    }
    const signed = await signAll(sb, [...summary.videos.map((v) => v.thumb_key!), ...summary.accounts.map((a) => a.avatar_key!)]);
    for (const v of summary.videos) v.thumb_url = v.thumb_key ? signed.get(v.thumb_key) ?? null : null;
    for (const v of summary.now) v.thumb_url = v.thumb_key ? signed.get(v.thumb_key) ?? null : null;
    for (const a of summary.accounts) a.avatar_url = a.avatar_key ? signed.get(a.avatar_key) ?? null : null;
    const out = ok({ ...summary, videos_total, features: FEATURES, pulling: c.pulling, generated_at: new Date(now).toISOString() });
    (deps.log ?? console.log)(`[content] read ${((Date.now() - t0) / 1000).toFixed(1)} s (load ${(loadedMs / 1000).toFixed(1)} s)`);
    return out;
  };
  const featuresOf = async (c: ContentAsk, now: number) => {
    const sb = sbFn(), { days, tz } = c;
    askStripe(now, c.fresh);
    const data = await rows(sb, now, c.fresh);
    const tracking = data.accounts.map((a) => a.tracking_since).filter(Boolean).sort()[0] ?? null;
    const custom = c.from != null && c.to != null ? rangeBetween(c.from, c.to, tz, now) : null;
    if (c.from != null && !custom) return bad({ error: "invalid_range" });
    const sales = await salesFor(sb, data, now, c.fresh);
    const summary = summarize({ ...data, range: custom ?? rangeFor(days, tz, now, tracking, null), sales, full_sales: true });
    const report = featureReport(summary);
    const signed = await signAll(sb, report.groups.flatMap((g) => g.top.map((v) => v.thumb_key!)));
    for (const g of report.groups) for (const v of g.top) v.thumb_url = v.thumb_key ? signed.get(v.thumb_key) ?? null : null;
    return ok({ ...report, generated_at: new Date(now).toISOString() });
  };
  return async (c) => {
    if (c.fn === "drop") { if (c.what === "data") { cache = null; drops++; } else salesCache = null; return ok({}); }
    const now = c.now ?? deps.now?.() ?? Date.now();
    return c.fn === "features" ? featuresOf(c, now) : pageOf(c, now);
  };
}
