// Clone8 Studio: TikTok Shop Content Studio (docs/tiktok-shop/PLAN.md, owner Nov 30 2026).
//
// What it is: a product link in, a batch of shoppable TikTok videos out. The method is the one the owner's reference
// creators teach (docs/tiktok-shop/RESEARCH.md): take a video that is already selling, turn it into a timed shot plan
// compressed to 10-15 s, and regenerate it in ONE Seedance reference-to-video call from 2-4 product-only photos, with a
// new person, a new place and new words. Native sound, cuts written into the prompt, 9:16.
//
// The pieces, and what each reuses:
//   1. Product: a TikTok Shop link is read once through ScrapeCreators (studio-shop.ts); up to 5 product photos go into
//      the library (the clearest first, Claude reads the first like any product, studio-products.ts), and the listing's
//      own videos are kept as the first "winners" (probe.shop_kit on the product picture: no migration).
//   2. Winners: the product's own videos, a keyword search for shoppable videos (last 7 days, 30 s or less), or any
//      TikTok link the person pastes (brought into the library with the assistant's link import).
//   3. Plan: Claude reads the winner (a frame a second and its words, heard with the shared speech-to-text) and writes
//      1-6 variants; each changes the person, the place, the opening and the words so a batch is never near-identical.
//   4. Make: each variant is an instrument job (options.shop) on the existing runner, so credits, refunds, the cost ledger
//      and the product check (the clip compared with the product photo; since Dec 1 2026 it no longer makes a video free) work as for
//      every other model. The hook line and the AI-generated note are laid over the clip afterwards (libass), never
//      generated into the picture (models garble text).
//
// Owner's decisions (Nov 30 2026): follow the method, not TikTok's rule pages; no AI doctors or other professionals in
// uniform (the writer never casts them); presenter words, never "I've used it for weeks"; the AI-generated note is a
// default the person can switch off. Prices: the provider's self-serve Seedance rates at the 50 % floor, by quality.
//
// Switches: STUDIO_TIKTOK_SHOP_ENABLED (admins see it) and STUDIO_TIKTOK_SHOP_OPEN (everyone). Both off by default.
import type { Express, Request, Response } from "express";
import type { SupabaseClient } from "@supabase/supabase-js";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { viaApi } from "./api/internal.js";
import { isStudioAdmin } from "./studio-admin-auth.js";
import { claudeJson } from "./studio-clips.js";
import { recordCost } from "./studio-costs.js";
import { castById, castFor, publicCast } from "./studio-cast.js";
import { describeProduct, loadImage, normalFacts, productOf, saveFacts, storeImage } from "./studio-products.js";
import { factsWithResearch, researchBrief, researchProduct, RESEARCH_VERSION, type ProductResearch } from "./studio-product-research.js";
import { CATEGORY_LABEL, type ProductFacts } from "./studio-product-looks.js";
import { imageSize, productImages, readTikTokProduct, resolveTikTokShopLink, tiktokShopCanonical, isTikTokShopUrl, ShopError } from "./studio-shop.js";
import { instrumentCredits, listPrice, MAX_PROMPT } from "./studio-instruments.js";
import { safeUrl } from "./text-bot/intake.js";
import { command } from "./video-render.js";
import { castAsset, castLike, placeholderLine, prepareReference, prepareReferenceWithin, type RefDeps } from "./studio-shop-reference.js";
import { assFilter } from "./studio-caption-video.js";
import { OVERHEAD, type PlanLike } from "./studio-pricing.js";
import { cleanStory, compileStoryPrompt, planStories, splitStory, STORY_PICTURES, templateById, STORY_FORMAT, storiesOffered, storyExtraCredits, type StoryVariant } from "./studio-product-ads.js";

type Env = Record<string, string | undefined>;
type Deps = { env?: Env; log?: (line: string) => void; fetch?: typeof fetch };
export class ShopStudioError extends Error { constructor(public code: string, message = code, public status = 400) { super(message); } }
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const clean = (v: unknown, max: number) => String(v ?? "").replace(/[\u0000-\u001f\u007f​-‏‪-‮⁦-⁩]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
const MODEL = (env: Env) => env.STUDIO_TIKTOK_SHOP_MODEL || "claude-sonnet-5-5";

export const shopStudioEnabled = (env: Env = process.env) => env.STUDIO_TIKTOK_SHOP_ENABLED === "true" || env.STUDIO_TIKTOK_SHOP_OPEN === "true";
export const shopStudioOpen = (env: Env = process.env) => env.STUDIO_TIKTOK_SHOP_OPEN === "true";

// ---------------------------------------------------------------------------------------------------
// Formats, qualities, lengths
// ---------------------------------------------------------------------------------------------------
export type ShopFormatId = "remake" | "pov" | "presenter" | "problem" | "unbox" | "fitcheck"
  | "grwm" | "beforeafter" | "asmr" | "dayinlife" | "gift" | "taste" | "howto" | "pettry" | "test" | "styled" | "restock" | "custom" | "story";
/** `hands`: only hands are seen (no face, few or no words), like Hold & show and Unbox. */
export type ShopFormat = { id: ShopFormatId; title: string; promise: string; detail: string; needs_source: boolean; uses_cast: boolean; apparel_only?: boolean; hands?: boolean; default_seconds: ShopSeconds; recipe: string };
/** The words on the page sell the outcome first (owner: "better keywords, more psychologically dominant text"). */
export const SHOP_FORMATS: ShopFormat[] = [
  { id: "remake", title: "Remake a winner", promise: "Already proven to sell. Now it's yours.", detail: "Pick a video that's selling right now. We keep its beats and swap in your product, a new face, a new room and new words.", needs_source: true, uses_cast: false, default_seconds: 15,
    recipe: "Follow the reference video's shot order, framing, pacing and quick hard cuts beat for beat, compressed to the length asked. Everything else is new: the person, the room and the words." },
  { id: "pov", title: "Hold & show", promise: "The format top affiliates post 10 times a day.", detail: "First-person hands pick up your product, turn it to the light, open it and show what matters. Feels filmed on a phone.", needs_source: false, uses_cast: false, hands: true, default_seconds: 12,
    recipe: "First-person point of view: the camera is the viewer's own eyes and phone. Only hands and forearms are seen. The hands pick the product up, turn it slowly to the light, show the label up close, then use or open it the way the real product is used." },
  { id: "presenter", title: "Presenter", promise: "A face that sells, without you on camera.", detail: "A Clone8 cast member holds your product and sells it to camera in a real place: car, kitchen, bathroom, desk.", needs_source: false, uses_cast: true, default_seconds: 12,
    recipe: "Selfie-style talking video: the person holds the phone at arm's length or it rests on a dashboard or counter, speaks straight to camera, holds the product up beside their face, turns it to show the label, and uses it once." },
  // owner, Dec 1 2026: a sixth way that is not a remake; the most common TikTok Shop shape after the hold-and-show
  { id: "problem", title: "Problem → solution", promise: "Show the pain. Then make it vanish.", detail: "The first seconds show an annoying everyday problem, then your product fixes it on camera, with the clean result at the end.", needs_source: false, uses_cast: false, default_seconds: 12,
    // owner, Dec 1 2026: "it doesn't show the problem part well enough": the problem now gets ~40 % and is felt, not named
    recipe: "Problem then solution, told in pictures. THE PROBLEM comes first and takes about the first 40 % of the video, in two beats: a wider shot that shows how bad it is (the mess, the failure, the annoyance, obvious at a glance), then a close shot of someone trying the usual way and it failing (it smears, clings, spills, stays), so the viewer feels the frustration. THE SOLUTION follows: the product enters and is used once, the fix happening on camera in one continuous action, the clean part crisp against the part still showing the problem; the last beat holds on the clean result with the product beside it. One person or just hands, one real room. Never show a fake miracle or a result the product could not give." },
  { id: "unbox", title: "Unbox it", promise: "Curiosity is the hook. The reveal is the sale.", detail: "Hands open the package on a real table and reveal your product, ASMR close-ups, no face.", needs_source: false, uses_cast: false, hands: true, default_seconds: 12,
    recipe: "Unboxing on a real table, hands only, close and slightly overhead: the package is opened, the product is lifted out and revealed, turned to the light, set down hero-centred. Crisp ASMR sounds of the packaging." },
  { id: "fitcheck", title: "Fit check", promise: "Mirror try-on: the outfit from every angle.", detail: "A mirror selfie try-on that shows the fit, the fabric and the turn. For clothes, shoes and accessories.", needs_source: false, uses_cast: false, apparel_only: true, default_seconds: 12,
    recipe: "Mirror selfie try-on in a bedroom or fitting room: the person wears the product, holds the phone in the mirror, turns to show the front, the side and the back, then a close-up of the fabric or detail." },
  // owner, Dec 1 2026: eleven more ways, each its own shape (docs/tiktok-shop/FORMATS_MENU.md A-K)
  { id: "grwm", title: "Get ready with me", promise: "The routine they copy, with your product in it.", detail: "A person gets ready at a mirror; your product is part of the routine, used up close, then the finished look.", needs_source: false, uses_cast: false, default_seconds: 12,
    recipe: "Get ready with me: a person at a bathroom or bedroom mirror getting ready, filmed on a phone propped on the counter. Two quick steps of the routine, then the product is picked up and used up close (the texture, the application, the label), then the finished look in the mirror with a small satisfied smile." },
  { id: "beforeafter", title: "Before & after", promise: "One cut. The change does the selling.", detail: "The same spot before, then the same spot after your product, framed the same way, the difference obvious.", needs_source: false, uses_cast: false, default_seconds: 10,
    recipe: "Before and after, the same framing twice: first the spot before (dull, messy, worn, frizzy), held long enough to see it clearly; the product is used once in a quick middle beat; then a hard cut to exactly the same framing after, the change obvious but believable. Same light, same angle, same place in both. Never a fake miracle." },
  { id: "asmr", title: "Satisfying use", promise: "No words needed. The sound sells it.", detail: "Macro close-ups of your product doing its thing, crisp sounds, slow and satisfying.", needs_source: false, uses_cast: false, hands: true, default_seconds: 10,
    recipe: "Satisfying ASMR: macro close-ups only, hands only, slow deliberate movements. The product is opened, pressed, poured, spread or used, each beat a different close angle, every sound crisp and close (clicks, pours, peels, brushes). Clean surface, soft daylight, no talking." },
  { id: "dayinlife", title: "Day in my life", promise: "It belongs in their day. Now in yours.", detail: "Three or four moments of a real day, morning to evening, your product in each one.", needs_source: false, uses_cast: false, default_seconds: 12,
    recipe: "Day in my life: three or four short moments of one person's real day (morning, out, work or gym, evening), quick hard cuts, natural light changing through the day. The product appears in each moment, used the way it really is used, never forced." },
  { id: "gift", title: "Gift idea", promise: "The gift they didn't know they wanted.", detail: "Wrapped, handed over, opened, the reaction. Made for the holidays.", needs_source: false, uses_cast: false, default_seconds: 12,
    recipe: "Gift idea: the product wrapped in paper and ribbon on a table, then handed to a second person who opens it, lifts the product out, and reacts with real delight; a close-up of the product in their hands at the end. Warm festive light, real home." },
  { id: "taste", title: "First taste", promise: "Honest first reactions sell food.", detail: "Someone tries it for the first time, the first bite or sip, and reacts honestly.", needs_source: false, uses_cast: false, default_seconds: 10,
    recipe: "First taste: a person opens the product, pours or serves it, takes the first bite or sip on camera, pauses, then reacts honestly and warmly, turning the package to show it. Close on the food or drink, then their face." },
  { id: "howto", title: "How to use it", promise: "Show it's easy and they'll buy it.", detail: "Three quick steps, hands on, the result at the end.", needs_source: false, uses_cast: false, hands: true, default_seconds: 12,
    recipe: "How to use it in three steps: hands only, a clean work surface, close framing. Step one, step two, step three, each a clear action with the product, quick hard cuts between steps; the last beat holds on the result with the product beside it." },
  { id: "pettry", title: "Pet tries it", promise: "A pet's reaction is the best review.", detail: "The pet meets your product for the first time; their reaction is the hook.", needs_source: false, uses_cast: false, hands: true, default_seconds: 10,
    recipe: "Pet tries it: the product is set down or offered, a cat or dog notices it, sniffs, then engages happily (plays, eats, lies on it, uses it); low camera at the pet's level, the owner's hands only. The pet's reaction is the hero; keep it natural and kind." },
  { id: "test", title: "Put to the test", promise: "It survives. They trust it.", detail: "A drop, a spill, a pour or a stretch on camera, and your product passes.", needs_source: false, uses_cast: false, hands: true, default_seconds: 10,
    recipe: "Put to the test: hands only. One clear, realistic test the product is made for (a drop onto a hard floor, water poured over it, ice and a shake, a stretch, a scrub), shown in one continuous action, then a close-up proving it passed. Never an impossible stunt; only what the real product can do." },
  { id: "styled", title: "Styled 3 ways", promise: "One piece, three looks, one cart.", detail: "The same item worn three different ways, quick cuts between looks.", needs_source: false, uses_cast: false, apparel_only: true, default_seconds: 12,
    recipe: "Styled three ways: the same person wears the product in three different outfits (casual, dressed up, going out), a mirror or a wall as background, a quick hard cut and a small turn for each look, the product clearly the same in all three." },
  { id: "restock", title: "Restock with me", promise: "Rows of it. Strangely satisfying.", detail: "A fridge, vanity or shelf restocked with your product, rows filling up, crisp sounds.", needs_source: false, uses_cast: false, hands: true, default_seconds: 10,
    recipe: "Restock with me: hands only, a fridge, vanity, pantry shelf or organiser, satisfying rows. The hands place several of the product neatly in a row, then a wider shot of the full, tidy result. Crisp sounds of each item set down; clean, bright, organised." },
];
/** "Your own idea" (owner, Dec 1 2026: "if they don't like any of the scripts, allow them to make their own ... put in
 *  sentences explaining what they want the video to consist of, and it makes the new script and the film"). Never shown
 *  as a card: it is the plan page's chat box. The seller's words are the brief; the usual rules still apply. */
export const CUSTOM_FORMAT: ShopFormat = { id: "custom", title: "Your own idea", promise: "Your words, made into the video.", detail: "Described in your own words.", needs_source: false, uses_cast: false, default_seconds: 12,
  recipe: "The seller's own idea: follow the plan's person, place and beats exactly as written, one continuous phone video with quick hard cuts between beats." };
export const formatById = (id: unknown) => SHOP_FORMATS.find((f) => f.id === id) ?? (id === "custom" ? CUSTOM_FORMAT : id === "story" ? STORY_FORMAT : null); // "story": studio-product-ads.ts
export type ShopSeconds = 10 | 12 | 15;
export const SHOP_SECONDS: ShopSeconds[] = [10, 12, 15];
export type ShopQualityId = "draft" | "standard" | "best";
export type ShopQuality = { id: ShopQualityId; title: string; line: string; endpoint: string; resolution: "480p" | "720p" };
/** Owner (Nov 30 2026): 720p is the default; credits move with the quality the person picks. */
export const SHOP_QUALITIES: ShopQuality[] = [
  { id: "draft", title: "Fast", line: "480p. Cheapest, softer picture. Good for testing many hooks.", endpoint: "bytedance/seedance-2.0/reference-to-video", resolution: "480p" },
  { id: "standard", title: "Standard", line: "720p. The sharpness TikTok shows best.", endpoint: "bytedance/seedance-2.0/reference-to-video", resolution: "720p" },
  { id: "best", title: "Best", line: "720p on the newest engine. Steadier hands, truer labels.", endpoint: "bytedance/seedance-2.5/reference-to-video", resolution: "720p" },
];
export const qualityById = (id: unknown) => SHOP_QUALITIES.find((q) => q.id === id) ?? SHOP_QUALITIES[1];
export const SHOP_LIMITS = { refs: 4, photos_kept: 5, variants: 6, source_seconds: 90, words: 60 };
/** Words a person says naturally in `seconds` (about 2.4 a second, leaving room to breathe and show the product). */
export const wordBudget = (seconds: number) => Math.floor(seconds * 2.4);
/** A spoken line cut back to whole sentences inside the budget (never mid-sentence). */
export function fitLine(line: string, seconds: number): string {
  const max = wordBudget(seconds), words = line.split(/\s+/).filter(Boolean);
  if (words.length <= max) return line;
  const sentences = line.match(/[^.!?]+[.!?]+["\u201d]?\s*/g) ?? [line];
  let out = "";
  for (const x of sentences) { const next = (out + x).trim(); if (next.split(/\s+/).length > max) break; out = next + " "; }
  return out.trim() || words.slice(0, max).join(" ");
}

/** What a run costs us and what it sells for (the provider's rate card, at Seedance's margin, the 50 % floor). */
export function shopPrice(plans: PlanLike[], quality: ShopQuality, seconds: number, withVideo: boolean, env: Env = process.env): { usd: number; credits: number } {
  const p = listPrice(quality.endpoint);
  if (!p) throw new ShopStudioError("shop_unpriced", "This quality cannot be priced right now", 503);
  const rate = (withVideo ? p.with_video?.[quality.resolution] : undefined) ?? p.by_resolution?.[quality.resolution] ?? p.usd;
  const usd = Math.round(rate * seconds * 10000) / 10000;
  return { usd, credits: instrumentCredits(usd, plans, env, { inst: { id: quality.endpoint, provider: "bytedance", output: "video" } as any, seconds }) };
}

// ---------------------------------------------------------------------------------------------------
// The listing: product photos and the listing's own videos (one ScrapeCreators call, ours)
// ---------------------------------------------------------------------------------------------------
export type WinnerVideo = { id: string; url: string; author: string | null; title: string | null; views: number | null; likes: number | null; posted_at: string | null; seconds: number | null; cover: string | null; from: "listing" | "search" | "link"; sold?: number | null };
const num = (v: unknown) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));
const iso = (v: unknown) => { const n = num(v); if (n == null) return typeof v === "string" && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : null; return new Date(n < 1e12 ? n * 1000 : n).toISOString(); };
/** Every object in a response that looks like a TikTok video (an id plus a play count or a video url). */
export function videosIn(o: any, from: WinnerVideo["from"], depth = 0, out: WinnerVideo[] = []): WinnerVideo[] {
  if (!o || typeof o !== "object" || depth > 9) return out;
  if (Array.isArray(o)) { for (const x of o) videosIn(x, from, depth + 1, out); return out; }
  const a = o.aweme_info && typeof o.aweme_info === "object" ? o.aweme_info : o;
  const id = String(a.item_id ?? a.aweme_id ?? a.video_id ?? a.id ?? "").trim();
  const stats = a.statistics ?? a.stats ?? {};
  const views = num(a.play_count ?? stats.play_count ?? stats.playCount ?? a.views);
  const author = clean(a.author_name ?? a.author?.unique_id ?? a.author?.uniqueId ?? a.author?.nickname ?? (typeof a.author === "string" ? a.author : ""), 40) || null;
  const looksLikeVideo = /^\d{15,21}$/.test(id) && (views != null || a.content_url || a.url || a.video);
  if (looksLikeVideo && !out.some((v) => v.id === id)) {
    const durRaw = num(a.duration ?? a.video?.duration ?? a.video_duration);
    const seconds = durRaw == null ? null : durRaw > 1000 ? Math.round(durRaw / 100) / 10 : durRaw;
    const cover = [a.cover, a.cover_url, a.video?.cover?.url_list?.[0], a.video?.origin_cover?.url_list?.[0], a.video?.cover].find((c) => typeof c === "string" && /^https:\/\//.test(c)) ?? null;
    const url = [a.url, a.share_url, a.content_url].find((u) => typeof u === "string" && /^https:\/\/(www\.|m\.|vm\.|vt\.)?tiktok\.com\//.test(u)) ?? (author ? `https://www.tiktok.com/@${author}/video/${id}` : `https://www.tiktok.com/@_/video/${id}`);
    out.push({ id, url, author, title: clean(a.title ?? a.desc ?? a.description, 140) || null, views, likes: num(a.like_count ?? a.digg_count ?? stats.digg_count ?? stats.diggCount),
      posted_at: iso(a.upload_time ?? a.create_time ?? a.createTime), seconds, cover, from });
  }
  for (const [k, v] of Object.entries(o)) if (v && typeof v === "object" && k !== "author" && k !== "statistics") videosIn(v, from, depth + 1, out);
  return out;
}
/** Units the listing says it has sold (the first number under a sold-count key). */
export function soldCount(o: any): number | null {
  let found: number | null = null;
  const walk = (x: any, d: number) => {
    if (found != null || !x || typeof x !== "object" || d > 8) return;
    for (const [k, v] of Object.entries(x)) {
      if (/^(sold_count|global_sold_count|sold)$/i.test(k) && num(v) != null) { found = num(v); return; }
      if (v && typeof v === "object") walk(v, d + 1);
    }
  };
  walk(o, 0);
  return found;
}
/** Views a day since it was posted: what "selling right now" can be read as from public numbers. */
export function heat(v: Pick<WinnerVideo, "views" | "posted_at">, now = Date.now()): number {
  const days = v.posted_at ? Math.max(0.5, (now - Date.parse(v.posted_at)) / 86_400_000) : 30;
  return (v.views ?? 0) / days;
}
/** Winners first: 30 s or less (when known), posted within `days`, by views a day. */
export function rankWinners(list: WinnerVideo[], o: { days?: number; maxSeconds?: number; now?: number } = {}): WinnerVideo[] {
  const now = o.now ?? Date.now(), days = o.days ?? 30, max = o.maxSeconds ?? 30;
  const seen = new Set<string>();
  return list.filter((v) => { if (seen.has(v.id)) return false; seen.add(v.id); return true; })
    .filter((v) => v.seconds == null || v.seconds <= max)
    .filter((v) => !v.posted_at || now - Date.parse(v.posted_at) <= days * 86_400_000)
    .sort((a, b) => heat(b, now) - heat(a, now));
}

async function scrape(deps: Deps, path: string, use: string, userId: string | null): Promise<any> {
  const env = deps.env ?? process.env, key = env.SCRAPECREATORS_API_KEY;
  if (!key) throw new ShopStudioError("shop_reader_unavailable", "Reading TikTok isn't set up right now", 503);
  const r = await (deps.fetch ?? fetch)(`https://api.scrapecreators.com${path}`, { headers: { "x-api-key": key, accept: "application/json" }, signal: AbortSignal.timeout(45_000) }).catch(() => null);
  recordCost({ job_id: null, user_id: userId, tool: "tiktok_shop", provider: "scrapecreators", product: path.split("?")[0], source: use, units: { calls: 1 }, usd: OVERHEAD.scrapecreators_usd_per_call, basis: "estimated", note: null });
  if (!r || !r.ok) throw new ShopStudioError("shop_read_failed", "TikTok didn't answer that request. Try again in a moment.", 502);
  return r.json().catch(() => null);
}
/** The brand and the noun of a product name: "BASED white bottle" -> "BASED bottle"; "HydroJug insulated water jug"
 *  -> "HydroJug jug". Colours, sizes and adjectives are dropped; the first word (usually the brand) and the last stay. */
export function shortQuery(name: string): string {
  const w = clean(name, 80).replace(/[()|,]/g, " ").split(/\s+/).filter(Boolean);
  if (w.length <= 2) return w.join(" ");
  return `${w[0]} ${w[w.length - 1]}`;
}
export async function readListing(deps: Deps, url: string, userId: string | null) {
  const body = await scrape(deps, `/v1/tiktok/product?url=${encodeURIComponent(tiktokShopCanonical(url))}&region=US`, "shop_listing", userId);
  const p = readTikTokProduct(body);
  const out = { ...p, images: productImages(body), videos: videosIn(body, "listing"), sold: soldCount(body) };
  // what the vendor sent (shape only, no values): the listing's own videos came back empty on the first live imports
  deps.log?.(`[tiktok-shop] listing read ${JSON.stringify({ images: out.images.length, videos: out.videos.length, sold: out.sold, keys: body && typeof body === "object" ? Object.keys(body).slice(0, 12) : null, related: Array.isArray(body?.related_videos) ? body.related_videos.length : Array.isArray(body?.data?.related_videos) ? body.data.related_videos.length : null })}`);
  return out;
}
/** Shoppable videos for a phrase. The vendor's search takes the words and a region; we filter and rank ourselves. */
export async function searchWinners(deps: Deps, query: string, userId: string | null): Promise<WinnerVideo[]> {
  const q = clean(query, 80);
  if (q.length < 2) throw new ShopStudioError("shop_search_empty", "Type what the product is (two words is enough)");
  const body = await scrape(deps, `/v1/tiktok/search/keyword?query=${encodeURIComponent(q)}&region=US&trim=true`, "shop_search", userId);
  return videosIn(body, "search");
}

/** Most viewed first (owner, Dec 1 2026: views a day "useless"; total views is what people read). */
export function byViews(list: WinnerVideo[]): WinnerVideo[] {
  return [...list].sort((a, b) => (b.views ?? 0) - (a.views ?? 0));
}
/** Off-topic videos out. First the research's "not" words in the caption; then, when there are search results to
 *  judge, Claude (Haiku, captions only, our cost) keeps the ones about the same kind of product. The listing's own
 *  videos always stay. Never throws: on any failure the word filter alone is kept. */
export async function relevantWinners(deps: Deps & { claude?: (body: any) => Promise<any> }, list: WinnerVideo[], r: ProductResearch, userId: string): Promise<WinnerVideo[]> {
  const bad = r.not.filter((w) => w.length >= 3).map((w) => new RegExp(`\\b${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "i"));
  const kept = list.filter((v) => v.from === "listing" || !bad.some((re) => re.test(v.title ?? "")));
  const judge = kept.filter((v) => v.from !== "listing" && (v.title ?? "").trim().length >= 6).slice(0, 40);
  if (!judge.length) return kept;
  try {
    const env = deps.env ?? process.env;
    const out = await (deps.claude ?? ((body: any) => claudeJson({ env, log: deps.log, fetch: deps.fetch } as any, body, "tiktok_shop_relevance", userId)))({
      model: env.STUDIO_TIKTOK_SHOP_RELEVANCE_MODEL || "claude-haiku-5-5", max_tokens: 4000,
      output_config: { effort: "low", format: { type: "json_schema", schema: { type: "object", additionalProperties: false, required: ["keep"], properties: { keep: { type: "array", items: { type: "string" } } } } } },
      messages: [{ role: "user", content: [{ type: "text", text: `Product: ${r.name}. ${r.what}\nKeep the TikTok videos whose caption shows they are about this product or the same kind of product (a competitor's version counts). Drop anything else. Return the ids to keep.\n${judge.map((v) => `${v.id}: ${(v.title ?? "").slice(0, 140)}`).join("\n")}` }] }],
    });
    const keep = new Set((Array.isArray(out?.keep) ? out.keep : []).map(String));
    if (!keep.size) return kept; // a blank answer never empties the page
    return kept.filter((v) => v.from === "listing" || !judge.includes(v) || keep.has(v.id));
  } catch { return kept; }
}
/** A picture for every card: the listing's own videos arrive without one (owner, Dec 1 2026: dark cards for minutes).
 *  One read per missing cover (our cost, ~$0.002), at most 12 a search, all at once, remembered for 6 hours. */
const COVERS = new Map<string, { cover: string | null; at: number }>();
export async function withCovers(deps: Deps, list: WinnerVideo[], userId: string | null): Promise<WinnerVideo[]> {
  const now = Date.now();
  const need = list.filter((v) => !v.cover && !(COVERS.get(v.id) && now - COVERS.get(v.id)!.at < 6 * 3600_000)).slice(0, 12);
  await Promise.all(need.map(async (v) => {
    // never holds the page: a cover that takes longer than 8 s is skipped this time (the card says "Tap to watch")
    const body = await Promise.race([scrape(deps, `/v2/tiktok/video?url=${encodeURIComponent(v.url)}&trim=true`, "shop_cover", userId).catch(() => null), new Promise<null>((r) => setTimeout(() => r(null), 8000))]);
    const got = body ? videosIn(body, v.from).find((x) => x.id === v.id) ?? videosIn(body, v.from)[0] : null;
    if (body) COVERS.set(v.id, { cover: got?.cover ?? null, at: now }); // a timeout is tried again next search
  }));
  const out = list.map((v) => (v.cover ? v : { ...v, cover: COVERS.get(v.id)?.cover ?? null }));
  if (need.length) deps.log?.(`[tiktok-shop] covers ${JSON.stringify({ asked: need.length, filled: need.filter((v) => COVERS.get(v.id)?.cover).length })}`);
  return out;
}

// ---------------------------------------------------------------------------------------------------
// The plan: Claude reads the winner (frames + words) and writes the variants
// ---------------------------------------------------------------------------------------------------
export type Beat = { from: number; to: number; shot: string };
export type ShopVariant = { title: string; hook: string; line: string | null; person: string; setting: string; beats: Beat[]; caption: string; sound: string;
  /** who is in it when the seller picked people: a Cast id ("ethan") or one of their own characters (its picture's asset id) */
  who?: string | null };
const VARIANT_SCHEMA = {
  type: "object", additionalProperties: false, required: ["title", "hook", "line", "person", "setting", "beats", "caption", "sound"],
  properties: {
    title: { type: "string", description: "2-4 words naming this take, e.g. 'Kitchen counter reveal'" },
    hook: { type: "string", description: "the on-screen hook for the first 3 seconds, 3-8 words, scroll-stopping (curiosity, surprise or a bold claim about what it does). No prices, no emojis" },
    line: { type: "string", description: "what the person says, presenter voice ('this…', 'look at…'), never claiming they used it for weeks; empty when nobody speaks" },
    person: { type: "string", description: "who is on screen: age range, look, hair, clothes and colours, in one short sentence of at most 18 words; 'hands only' for hands-only formats (Hold & show, Unbox, Satisfying use, How to use it, Put to the test, Restock). Never a doctor, nurse, lab coat, scrubs, uniform, or a real or famous person" },
    setting: { type: "string", description: "the real place, in one short sentence of at most 18 words, different for every variant" },
    beats: { type: "array", description: "2-6 beats that cover the whole length", items: { type: "object", additionalProperties: false, required: ["from", "to", "shot"], properties: { from: { type: "number" }, to: { type: "number" }, shot: { type: "string", description: "framing + what happens, one sentence of at most 20 words" } } } },
    caption: { type: "string", description: "the TikTok caption: one short line that makes people tap the product, then 3-5 hashtags including #tiktokshop" },
    sound: { type: "string", description: "the real sounds heard (room tone, the product's own sounds); never music" },
  },
};
// Structured output takes no minItems/maxItems (Claude refuses them, seen Nov 30 2026): counts are capped in code.
const PLAN_SCHEMA = {
  type: "object", additionalProperties: false, required: ["read", "variants"],
  properties: {
    read: { type: "string", description: "for a remake: the winning video in 2-3 sentences (what happens, why it works); otherwise empty" },
    variants: { type: "array", description: "exactly the number of variants asked for", items: VARIANT_SCHEMA },
  },
};
/** Beats cleaned to the length: in order, inside 0..seconds, the last one ending exactly at the end. */
export function cleanBeats(raw: any, seconds: number): Beat[] {
  const list = (Array.isArray(raw) ? raw : []).map((b: any) => ({ from: Math.max(0, Number(b?.from) || 0), to: Number(b?.to) || 0, shot: clean(b?.shot, 260) }))
    .filter((b) => b.shot).sort((a, b) => a.from - b.from).slice(0, 8);
  if (!list.length) return [{ from: 0, to: seconds, shot: "The product in use, shown clearly." }];
  const out: Beat[] = [];
  for (let i = 0; i < list.length; i++) {
    const from = i === 0 ? 0 : out[i - 1].to;
    let to = i === list.length - 1 ? seconds : Math.min(seconds, Math.max(from + 0.5, list[i].to));
    if (to >= seconds && i < list.length - 1) to = Math.min(seconds, from + 0.5);
    out.push({ from: Math.round(from * 10) / 10, to: Math.round(to * 10) / 10, shot: list[i].shot });
    if (to >= seconds) break;
  }
  out[out.length - 1].to = seconds;
  return out.filter((b) => b.to > b.from);
}
/** Professional costumes the writer never casts (owner, Nov 30 2026; see PLAN.md decision 2). */
const UNIFORM = /\b(doctor|dr\.|physician|nurse|surgeon|dentist|pharmacist|dermatologist|lab ?coat|scrubs|stethoscope|clinic(al)?|medical professional|white coat)\b/gi;
export function cleanVariant(raw: any, seconds: number, format: ShopFormat): ShopVariant {
  const person = clean(raw?.person, 300).replace(UNIFORM, "").replace(/\s+/g, " ").trim() || (format.hands ? "hands only" : "a friendly person in everyday clothes");
  const said = clean(raw?.line, 320);
  const line = said ? fitLine(said, seconds) : null;
  return {
    title: clean(raw?.title, 40) || format.title,
    hook: clean(raw?.hook, 70).replace(/[#@]/g, ""),
    line: format.hands ? (line && line.split(/\s+/).length <= 14 ? line : null) : line,
    person, setting: clean(raw?.setting, 240) || "a real, lived-in home",
    beats: cleanBeats(raw?.beats, seconds),
    caption: clean(raw?.caption, 300),
    sound: clean(raw?.sound, 160) || "natural room sound and the product's own sounds",
  };
}

const PLAN_SYSTEM = `You plan TikTok Shop videos for affiliates and sellers. Each video is ONE AI generation of 10-15 seconds, vertical 9:16, looking like it was filmed on a phone by a real person, with quick hard cuts inside it. You write the plan, not the prompt.
Rules:
- The product must stay exactly as in the photos: same shape, size, colour, label and count. Never describe it as bigger, glowing, or doing something it can't.
- Every variant is clearly different from the others: a different person, a different place, a different first shot and a different hook. A batch must never look like copies.
- The person suits the product: someone it really works on (a hair styling product: a person with enough hair on top to style; a beard oil: a beard). Write their hair length, colour and amount plainly: it stays the same from the first shot to the last.
- The person: everyday people, believable for the product's buyer. Never a doctor, nurse, dentist, pharmacist, lab coat, scrubs, stethoscope or any uniform of authority, and never a real or famous person.
- Words spoken are a presenter's: "this…", "look at…", "here's why…". Never "I've used this for weeks" or a personal result.
- The hook is the most important line: 3-8 words, makes the viewer stop (curiosity, surprise, a bold but true claim about what it does).
- No prices, discounts, dates or claims of health effects in any words.
- Beats: 2-6 beats that cover the whole length exactly, each one framing plus action in at most 20 words, the product clearly visible in most of them, the label readable at least once. About one beat per 2-3 seconds (10 s: 3-4 beats, 15 s: 4-6). The whole plan becomes the video model's instructions, which have a hard limit of 2000 characters: be concrete and brief, no filler words. The spoken line is separate and must fit the length when said at a natural pace.
- Real use, real place: set every scene where the product is really used and show it used the way it really is (a shampoo in a shower, lathered into wet hair, never in a living room; a phone case on a phone; dog food in a bowl at mealtime). When in doubt, choose the most common real place for it.`;

/** `speech`: false = nobody speaks (sounds only); true or absent = a spoken line where the format has one. */
export type PlanInput = { facts: ProductFacts; format: ShopFormat; seconds: ShopSeconds; count: number; notes: string | null; people?: Array<{ key: string; name: string; line: string }>; speech?: boolean;
  /** the seller's own idea, in their words (format custom), and the Cast they may be matched to when they name a kind of person */
  brief?: string | null; castChoices?: Array<{ id: string; line: string }>;
  /** what research found about the product (how it is used, what sells it, who buys it) */
  research?: string | null;
  source: { frames: Buffer[]; words: string; seconds: number } | null; photo: { bytes: Buffer; mediaType: string } | null };
/** Who the planner must put in each video: one person in every video, or several taking turns (video 1 the first,
 *  video 2 the second, ...). Their faces come from their pictures; the plan only dresses them and places them. */
export function peopleLine(people: Array<{ name: string; line: string }>, n: number): string | null {
  if (!people.length) return null;
  if (people.length === 1) return `The person is always ${people[0].name} (${people[0].line}); describe their clothes and the place, not their face.`;
  const turns = Array.from({ length: n }, (_, i) => `video ${i + 1}: ${people[i % people.length].name}`).join("; ");
  return `The people: ${people.map((x) => `${x.name} (${x.line})`).join("; ")}. Who is in each video: ${turns}. Write each variant's person as that person (start with their name), describing their clothes and the place, not their face.`;
}
export async function planVariants(deps: Deps & { claude?: (body: any) => Promise<any> }, p: PlanInput, userId: string): Promise<{ read: string | null; variants: ShopVariant[] }> {
  const env = deps.env ?? process.env;
  const n = Math.max(1, Math.min(SHOP_LIMITS.variants, Math.floor(p.count) || 1));
  const f = p.facts;
  const content: any[] = [];
  if (p.photo) content.push({ type: "text", text: "The product photo:" }, { type: "image", source: { type: "base64", media_type: p.photo.mediaType, data: p.photo.bytes.toString("base64") } });
  content.push({ type: "text", text: [
    `Product: ${f.name} (${CATEGORY_LABEL[f.category] ?? f.category}). ${f.line ?? ""}`.trim(),
    f.colour ? `Main colour: ${f.colour}.` : null, f.label_text ? `Label words: ${f.label_text}.` : null,
    f.use ? `Where and how it is used: ${f.use}` : null,
    p.research ? `What we know about this product (use it so every video shows it used the real way):\n${p.research}` : null,
    `Format: ${p.format.title}. ${p.format.recipe}`,
    p.speech === false ? "Nobody speaks in these videos: leave every spoken line empty. Sounds only (the product, the room); the pictures carry it." : null,
    peopleLine(p.people ?? [], n),
    p.brief ? `THE SELLER'S OWN IDEA. Follow it closely: who is in it, where, what happens and in what order. Fill in only what they left out, and keep every rule above (no uniforms of authority, no health claims, no prices). Their words: "${p.brief}"` : null,
    p.brief && p.castChoices?.length ? `If the idea asks for a kind of person (e.g. "a shirtless guy", "a young woman"), set cast_id to the closest of these Clone8 presenters and write the person as them; otherwise cast_id "none":\n${p.castChoices.map((c) => `${c.id}: ${c.line}`).join("\n")}` : null,
    `Length: exactly ${p.seconds} seconds. Write ${n} variant${n === 1 ? "" : "s"}. A spoken line has at most ${wordBudget(p.seconds)} words.`,
    p.notes ? `The seller's notes (follow them unless they break a rule): ${p.notes}` : null,
  ].filter(Boolean).join("\n") });
  if (p.source) {
    content.push({ type: "text", text: `The winning video to remake (${Math.round(p.source.seconds)} s; ${p.source.frames.length} frames, one a second, in order). Keep its beats, pacing, framing and concept, compressed to ${p.seconds} s. Keep the same kind of person as in it (same gender, a similar age, hair and style) but a different face; change the room and every word. Each variant stays as close to the winner as it can.` });
    for (const b of p.source.frames) content.push({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: b.toString("base64") } });
    content.push({ type: "text", text: p.source.words ? `What is said in it: "${p.source.words.slice(0, 1500)}". Write new words with the same job (hook, proof, call to action); never reuse its sentences.` : "Nobody speaks in it." });
  }
  const choices = p.brief ? (p.castChoices ?? []).map((c) => c.id) : [];
  const schema = choices.length ? { ...PLAN_SCHEMA, properties: { ...PLAN_SCHEMA.properties, variants: { ...PLAN_SCHEMA.properties.variants, items: { ...VARIANT_SCHEMA, required: [...VARIANT_SCHEMA.required, "cast_id"], properties: { ...VARIANT_SCHEMA.properties, cast_id: { type: "string", enum: [...choices, "none"] } } } } } } : PLAN_SCHEMA;
  const out = await (deps.claude ?? ((body: any) => claudeJson({ env, log: deps.log, fetch: deps.fetch } as any, body, p.brief ? "tiktok_shop_own_idea" : "tiktok_shop_plan", userId)))({
    model: MODEL(env), max_tokens: 4000, system: PLAN_SYSTEM,
    output_config: { format: { type: "json_schema", schema } }, messages: [{ role: "user", content }],
  });
  const people = p.people ?? [];
  const variants = (Array.isArray(out?.variants) ? out.variants : []).slice(0, n).map((v: any) => cleanVariant(v, p.seconds, p.format))
    .map((v: ShopVariant) => (p.speech === false ? { ...v, line: null } : v))
    .map((v: ShopVariant, i: number) => (people.length ? { ...v, who: people[i % people.length].key } : v))
    .map((v: ShopVariant, i: number) => { const c = (out?.variants?.[i] ?? {}).cast_id; return !people.length && choices.includes(c) ? { ...v, who: c } : v; });
  if (!variants.length) throw new ShopStudioError("shop_plan_failed", "The plan came back empty. Try again.", 502);
  return { read: p.source ? clean(out?.read, 600) || null : null, variants };
}

// ---------------------------------------------------------------------------------------------------
// The prompt (ours, built on the server from the plan; never more than 2,500 characters)
// ---------------------------------------------------------------------------------------------------
const DANGLING = /\s+(a|an|the|with|and|or|of|to|as|then|his|her|their|its|on|in|at|for|toward|towards|from|by|while|into|onto|over|under|before|after|that|which|who)$/i;
/** Cut to at most n characters: at a comma or a full stop when one is near the end, otherwise on a word; never mid-word,
 *  never ending on "with a" or "and the". */
export function cutWords(t: string, n: number): string {
  const s = t.trim();
  if (s.length <= n) return s;
  const head = s.slice(0, n + 1);
  const clause = Math.max(head.lastIndexOf(", "), head.lastIndexOf(". "), head.lastIndexOf("; "));
  let out = clause > n * 0.6 ? head.slice(0, clause) : head.slice(0, Math.max(head.lastIndexOf(" "), Math.floor(n * 0.5)));
  out = out.replace(/[\s,;:\-–—(]+$/, "");
  for (let i = 0; i < 4 && DANGLING.test(out); i++) out = out.replace(DANGLING, "");
  return out;
}
/** Whole sentences that fit in n characters (the first sentence cut on a word when even it is too long). */
export function cutSentences(t: string, n: number): string {
  const s = t.trim();
  if (s.length <= n) return s;
  const parts = s.match(/[^.!?]+[.!?]+(\s|$)|[^.!?]+$/g) ?? [s];
  let out = "";
  for (const x of parts) { if ((out + x).trim().length > n) break; out += x; }
  return out.trim() || cutWords(s, n);
}
/** The largest per-beat length that keeps all the beats within `room` characters (long beats are cut first). */
function beatCap(lens: number[], room: number): number {
  if (lens.reduce((a, x) => a + x, 0) <= room) return Infinity;
  let lo = 0, hi = Math.max(...lens);
  while (lo < hi) { const mid = Math.ceil((lo + hi) / 2); if (lens.reduce((a, x) => a + Math.min(x, mid), 0) <= room) lo = mid; else hi = mid - 1; }
  return lo;
}

/**
 * The model's prompt, always within the model's limit (MAX_PROMPT, 2000 characters; the instrument check refuses
 * anything longer, before any charge). Incident Dec 1 2026: real plans for the longer new formats came to ~2400
 * characters and were refused with "prompt is longer than 2000 characters" (the old cap here was 2500).
 * Fitting order: the closing rules and the sound shorten first, then the person, the place and the recipe's later
 * sentences, and the beats share whatever room is left (the longest beats give way first, cut at a comma or a whole
 * word). The product's identity and the spoken line are never cut.
 */
export function compilePrompt(v: ShopVariant, facts: ProductFacts, format: ShopFormat, seconds: number, o: { remake: boolean; withVideo: boolean; cast: boolean; refs: number }, max = MAX_PROMPT): string {
  const end = (t: string) => t.trim().replace(/[.;,\s]+$/, "");
  const product = [facts.name, facts.colour ? `(${facts.colour})` : null, facts.label_text ? `with the label "${cutWords(facts.label_text, 110)}"` : null].filter(Boolean).join(" ");
  const refs = o.cast ? `the other ${Math.max(1, o.refs)} reference image${o.refs === 1 ? "" : "s"}` : `the ${o.refs > 1 ? `${o.refs} reference images` : "reference image"}`;
  const intro = `Create a ${seconds}-second, 9:16 photorealistic smartphone UGC video${o.remake && o.withVideo ? " matching the reference video's shot order, framing and quick hard cuts" : ", handheld, with quick hard cuts between beats"}.`;
  const recipe = format.id === "remake" ? "" : format.recipe;
  // owner, Dec 1 2026: a hair clay video began with a buzz cut and ended with long thick hair (the winner's hair leaked in)
  const same = v.person === "hands only" ? null : "The person looks the same in every shot: same face, same hair length, colour and amount, same clothes; the product only changes what it really changes (a styling product restyles the hair they already have and never adds hair).";
  const keep = `Preserve the EXACT product from ${refs}: ${product}. Same shape, size, proportions, colour, material, label text and count in every shot; never invent text, logos, glow or extra products.`;
  const said = v.line ? `Spoken to camera, in a natural, upbeat American voice, clearly: "${v.line}"` : "Nobody speaks.";
  // each level shortens the parts around the beats a little more; the beats take the room that is left, down to minBeat
  const levels = [
    { person: 300, setting: 240, recipe: 900, use: 140, sound: 160, tail: "full", minBeat: Infinity },
    { person: 300, setting: 240, recipe: 900, use: 140, sound: 90, tail: "short", minBeat: 130 },
    { person: 160, setting: 140, recipe: 400, use: 110, sound: 70, tail: "short", minBeat: 95 },
    { person: 110, setting: 100, recipe: 260, use: 90, sound: 50, tail: "short", minBeat: 70 },
    { person: 80, setting: 70, recipe: 160, use: 60, sound: 30, tail: "short", minBeat: 45 },
    { person: 60, setting: 50, recipe: 100, use: 40, sound: 20, tail: "short", minBeat: 25 },
  ] as const;
  const build = (k: (typeof levels)[number], cap: number) => {
    const who = o.cast ? `The person is the one in the first reference image: keep their face, hair and build exactly. They wear: ${end(cutWords(v.person.replace(/^[A-Z][a-z]+,\s*/, ""), k.person))}.` : v.person === "hands only" ? "Only hands and forearms are seen, natural skin, no rings or nail art that hides the product." : `Person: ${end(cutWords(v.person, k.person))}.`;
    const used = facts.use ? `It is used ${end(cutWords(facts.use, k.use))}; show it used exactly that way, in that place.` : null;
    const beats = v.beats.map((b) => `${b.from.toFixed(1)}-${b.to.toFixed(1)}s: ${cap === Infinity ? b.shot : cutWords(b.shot, cap)}`).join("\n");
    const sound = `Sound: ${end(cutWords(v.sound, k.sound))}; no music, no narration other than the spoken line.`;
    const tail = k.tail === "full"
      ? `${sound} Natural practical movement, realistic contact and gravity, consistent product geometry. No captions, no subtitles, no on-screen text, no watermark, no end card.`
      : `${sound} Realistic movement and contact. No captions, on-screen text, watermark or end card.`;
    const head = [intro, recipe ? cutSentences(recipe, k.recipe) : ""].filter(Boolean).join(" ");
    return [head, who, same, `Setting: ${end(cutWords(v.setting, k.setting))}.`, keep, used, beats, said, tail].filter(Boolean).join("\n\n");
  };
  const lens = v.beats.map((b) => b.shot.length);
  for (const k of levels) {
    // the beats' room = the limit minus everything else (built with empty beats: only their time stamps remain)
    const cap = beatCap(lens, max - build(k, 0).length);
    if (cap === Infinity || cap >= k.minBeat) { const t = build(k, cap); if (t.length <= max) return t; }
  }
  // extreme inputs only: the shortest level, the beats cut as far as needed, then a last safe cut on a word
  const k = levels[levels.length - 1];
  const t = build(k, Math.max(10, beatCap(lens, max - build(k, 0).length)));
  return t.length <= max ? t : cutWords(t, max);
}

// ---------------------------------------------------------------------------------------------------
// The order the formats are shown in for one product (owner, Dec 1 2026: "the picker doesn't understand the product
// well enough ... it didn't show the most relevant options ranked properly"). A word list in the app missed products it
// had no word for (a hair clay ranked as generic beauty: Satisfying use 2nd, Get ready with me 3rd). Now Claude reads the
// product once and orders every format the way a top TikTok Shop affiliate would sell it; the order is kept on the
// product (probe.shop_kit.rank) and the page's word list is only the fallback. The page never says it is ranked.
// ---------------------------------------------------------------------------------------------------
/** What the page shows of the research (never the search phrases' internals beyond what helps the person). */
export function publicResearch(r: ProductResearch | null | undefined) {
  if (!r || r.v !== RESEARCH_VERSION) return null;
  return { brand: r.brand, what: r.what, steps: r.steps, points: r.points, search: r.search, confidence: r.confidence };
}
export const RANK_VERSION = 1;
const RANKABLE = () => SHOP_FORMATS.filter((f) => f.id !== "remake");
const RANK_SYSTEM = `You decide which TikTok Shop video formats best sell one product. You know what top TikTok Shop affiliates post for each kind of product and what converts.
Order EVERY format from most to least likely to sell this exact product. Think about how the product is really used, by whom and where.
- First: formats that show the product doing its real job in its real place, the way buyers expect to see it (a hair clay: worked into hair at a mirror, the styled result; a cleaning spray: the dirty spot, then clean; a snack: the first bite).
- Last: formats that cannot honestly show this product (wearing it when it is not worn; a pet for a non-pet product; tasting something not edible; restocking a single large item).
Return only the ids.`;
export async function rankFormats(deps: Deps & { claude?: (body: any) => Promise<any> }, facts: ProductFacts, userId: string, research?: string | null): Promise<ShopFormatId[]> {
  const env = deps.env ?? process.env;
  const list = RANKABLE();
  const text = [
    `Product: ${facts.name} (${CATEGORY_LABEL[facts.category] ?? facts.category}). ${facts.line ?? ""}`.trim(),
    facts.use ? `Where and how it is used: ${facts.use}` : null,
    facts.label_text ? `Label: ${facts.label_text}` : null,
    research || null,
    "Formats:", ...list.map((f) => `- ${f.id}: ${f.title}. ${f.detail}`),
  ].filter(Boolean).join("\n");
  const schema = { type: "object", additionalProperties: false, required: ["order"], properties: { order: { type: "array", items: { type: "string", enum: list.map((f) => f.id) } } } };
  const out = await (deps.claude ?? ((body: any) => claudeJson({ env, log: deps.log, fetch: deps.fetch } as any, body, "tiktok_shop_rank", userId)))({
    model: env.STUDIO_TIKTOK_SHOP_RANK_MODEL || MODEL(env), max_tokens: 4000, system: RANK_SYSTEM,
    output_config: { effort: "low", format: { type: "json_schema", schema } }, messages: [{ role: "user", content: [{ type: "text", text }] }],
  });
  return cleanRank(out?.order);
}
/** Known ids only, each once; Remake a winner is never ranked (the page always puts it last). */
export function cleanRank(raw: unknown): ShopFormatId[] {
  const ids = new Set(RANKABLE().map((f) => f.id));
  return [...new Set((Array.isArray(raw) ? raw : []).map(String))].filter((x): x is ShopFormatId => ids.has(x as ShopFormatId));
}
/** The kept order, or a new one (kept on the product). Never throws: no order means the page uses its own. */
async function productRank(sb: SupabaseClient, deps: Deps, u: string, row: any, facts?: ProductFacts): Promise<ShopFormatId[]> {
  const kit = row?.probe?.shop_kit ?? {};
  if (kit.rank?.v === RANK_VERSION && Array.isArray(kit.rank.order) && kit.rank.order.length) return cleanRank(kit.rank.order);
  try {
    const order = await rankFormats(deps, facts ?? normalFacts(row.probe.product), u, researchBrief(row.probe?.shop_kit?.research));
    if (order.length < 4) return [];
    const now = await sb.from("studio_assets").select("probe").eq("id", row.id).eq("user_id", u).maybeSingle();
    const probe = now.data?.probe ?? row.probe ?? {};
    await sb.from("studio_assets").update({ probe: { ...probe, shop_kit: { ...(probe.shop_kit ?? {}), rank: { v: RANK_VERSION, order, at: new Date().toISOString() } } } }).eq("id", row.id).eq("user_id", u);
    return order;
  } catch (e: any) { deps.log?.(`[tiktok-shop] rank failed ${String(e?.message ?? e).slice(0, 160)}`); return []; }
}

// ---------------------------------------------------------------------------------------------------
// Own characters (owner, Dec 1 2026: "an add character option ... saved as presets for future options so the user
// doesn't have to keep editing a specific look"). A character is described, one picture is made per run (Seedream 5.0
// Pro 1.5k, $0.054, 7 credits, the same as a product shot), the person keeps the one they like; it is saved in their
// library as a picture marked probe.own_character and offered beside the Cast in every format with a person.
// ---------------------------------------------------------------------------------------------------
export type OwnCharacter = { name: string; gender: "man" | "woman"; age: "20s" | "30s" | "40s" | "50s" | "60s+"; look: string };
const AGES = ["20s", "30s", "40s", "50s", "60s+"] as const;
export const CHARACTER_ENDPOINT = "bytedance/seedream/v5.0/pro/text-to-image";
export function cleanCharacter(raw: any): OwnCharacter {
  const o = raw && typeof raw === "object" ? raw : {};
  const name = clean(o.name, 24).replace(/[^\p{L}\p{N} '.-]/gu, "").trim();
  if (!name) throw new ShopStudioError("character_name_required", "Give your character a name");
  const look = clean(o.look, 300).replace(UNIFORM, "").replace(/\s+/g, " ").trim();
  if (look.length < 12) throw new ShopStudioError("character_look_required", "Describe how they look: hair, face, build, clothes");
  return { name, gender: o.gender === "woman" ? "woman" : "man", age: (AGES as readonly string[]).includes(o.age) ? o.age : "20s", look };
}
export function characterPrompt(c: OwnCharacter): string {
  const who = c.gender === "woman" ? "woman" : "man", age = c.age === "60s+" ? "in their sixties" : `in their ${c.age.replace("s", "")}s`;
  return cutWords(`Photorealistic vertical smartphone photo, head to waist, of one adult ${who} ${age}: ${c.look}. Looking straight into the lens with a relaxed, friendly expression. `
    + "Natural and believable like a popular TikTok creator: healthy hair, real skin texture, not retouched. An invented person, not a celebrity or any real person. "
    + "Soft natural light, a simple real room softly blurred behind. No text, no logos, no brand names, no uniform.", MAX_PROMPT);
}
/** What the page gets for an own character: never more than its own words. */
export function pickCharacter(c: any) {
  const k = (() => { try { return cleanCharacter(c); } catch { return null; } })();
  return k ? { name: k.name, gender: k.gender, age: k.age, line: cutWords(k.look, 70) } : { name: "Character", gender: "man", age: "20s", line: "" };
}
/** Cast ids and own-character asset ids into the people the planner casts (unknown ones are dropped). */
export async function resolvePeople(sb: SupabaseClient, u: string, keys: string[]): Promise<Array<{ key: string; name: string; line: string }>> {
  const own = keys.filter((k) => UUID_RE.test(k));
  const rows = own.length ? await sb.from("studio_assets").select("id,probe").eq("user_id", u).in("id", own) : { data: [] as any[], error: null };
  if (rows.error) throw rows.error;
  return keys.map((k) => {
    const c = castById(k);
    if (c?.image) return { key: k, name: c.name, line: c.line };
    const r = (rows.data ?? []).find((x: any) => x.id === k && x.probe?.own_character);
    if (!r) return null;
    const o = pickCharacter(r.probe.own_character);
    return { key: k, name: o.name, line: `a ${o.gender} in their ${o.age}: ${o.line}` };
  }).filter(Boolean) as Array<{ key: string; name: string; line: string }>;
}
/** The request for the instrument quote: one 9:16 picture at 1.5k; the job keeps the character for "keep". */
export function characterQuoteRequest(options: any) {
  const c = cleanCharacter(options?.character);
  return { character: c, req: { endpoint: CHARACTER_ENDPOINT, params: { prompt: characterPrompt(c), aspect_ratio: "9:16", resolution: "1.5k" }, inputs: {} }, keep: { character: c, look_title: `Character: ${c.name}`.slice(0, 60) } };
}

// ---------------------------------------------------------------------------------------------------
// Quote: options.shop on an instrument job
// ---------------------------------------------------------------------------------------------------
export type ShopRun = { product: string; format: ShopFormatId; quality: ShopQualityId; seconds: ShopSeconds; variant: ShopVariant; source: string | null; closer: boolean; cast: string | null; text: boolean; label: boolean;
  /** a story's own pictures (Product Ads: the seller's pet, place or person), filmed in both takes */ pictures?: string[] };
export function cleanRun(raw: any): ShopRun {
  const o = raw && typeof raw === "object" ? raw : {};
  const format = formatById(o.format);
  if (!format) throw new ShopStudioError("shop_format_unknown", "Pick a format");
  if (!UUID_RE.test(String(o.product ?? ""))) throw new ShopStudioError("shop_product_required", "Add your product first");
  const seconds = (SHOP_SECONDS as number[]).includes(Number(o.seconds)) ? (Number(o.seconds) as ShopSeconds) : format.default_seconds;
  const source = UUID_RE.test(String(o.source ?? "")) ? String(o.source) : null;
  if (format.needs_source && !source) throw new ShopStudioError("shop_source_required", "Pick the winning video to remake");
  const cast = UUID_RE.test(String(o.cast ?? "")) ? String(o.cast) : null;
  if (format.uses_cast && !cast) throw new ShopStudioError("shop_cast_required", "Pick who presents it");
  return { product: String(o.product), format: format.id, quality: qualityById(o.quality).id, seconds, variant: format.id === "story" ? cleanStory(o.variant, seconds) : cleanVariant(o.variant, seconds, format), source, closer: !!o.closer && !!source, cast: format.hands ? null : cast, text: o.text === true, label: o.label === true,
    ...(format.id === "story" ? { pictures: [...new Set<string>((Array.isArray(o.pictures) ? o.pictures : []).map((x: unknown) => String(x)).filter((x: string) => UUID_RE.test(x)))].slice(0, STORY_PICTURES) } : {}) };
}
/** The request for the instrument quote, and what the job keeps (the runner rebuilds the body from `shop.params`). */
export async function shopQuoteRequest(sb: SupabaseClient, u: string, options: any, deps: RefDeps = {}) {
  const run = cleanRun(options?.shop);
  const format = formatById(run.format)!, quality = qualityById(run.quality);
  const a = await sb.from("studio_assets").select("id,probe,kind,status").eq("id", run.product).eq("user_id", u).maybeSingle();
  if (a.error) throw a.error;
  if (!a.data?.probe?.product) throw new ShopStudioError("shop_product_not_found", "That product is not in your library", 404);
  const facts = normalFacts(a.data.probe.product);
  // Fit check is made for clothes, shoes and accessories, but a product read as "other" may still be worn (a hat, a bag):
  // the page says so beside the choice and lets the person decide (owner rule, Nov 26 2026: inform, don't block)
  const kit = a.data.probe.shop_kit ?? {};
  const refs = [...new Set([run.product, ...((Array.isArray(kit.refs) ? kit.refs : []) as string[])].filter((x) => UUID_RE.test(String(x))))].slice(0, SHOP_LIMITS.refs);
  // a winner sent as the reference: its real face is never sent (studio-shop-reference.ts). A face in it is covered, the
  // video gets a face picture (the person picked, else a Cast member like the original) and the placeholder line.
  let covered: string | null = null, autoCast: string | null = null;
  if (run.closer && run.source) {
    const scan = await prepareReferenceWithin(sb, deps, u, run.source);
    if (scan?.faces && scan.covered_key) {
      const person = run.variant.person !== "hands only";
      if (person && !run.cast) {
        const c = castLike(run.variant.person, run.source);
        if (c) { try { run.cast = await castAsset(sb, u, c, deps.fetch ?? fetch); autoCast = c.id; } catch (e: any) { deps.log?.(`[tiktok-shop] cast picture failed ${String(e?.message ?? e).slice(0, 120)}`); } }
      }
      if (!person || run.cast) covered = scan.covered_key;
    }
  }
  // a story's own pictures (the seller's pet, place or person) come after the product photos (studio-product-ads.ts)
  const pictures = format.id === "story" ? (run.pictures ?? []) : [];
  const images = [...(run.cast ? [run.cast, ...refs] : refs), ...pictures].slice(0, 9);
  const inputs: Record<string, string[]> = { image_urls: images };
  if (run.closer && run.source) inputs.video_urls = [run.source];
  const shape = { remake: format.id === "remake", cast: !!run.cast, refs: refs.length };
  const line = covered ? placeholderLine(!!run.cast) : null;
  // a story's problem shots as their own take without the product photo (studio-product-ads.ts splitStory); the plan's
  // times move so the reveal falls on a whole second
  const split = format.id === "story" ? splitStory(run.variant as StoryVariant, facts, run.seconds, { cast: run.cast ?? null, refs: refs.length, pictures, endpoint: quality.endpoint, resolution: quality.resolution, env: deps.env }) : null;
  if (split) run.variant = split.variant;
  const body = split ? split.main.prompt : format.id === "story" ? compileStoryPrompt(run.variant as StoryVariant, facts, run.seconds, { cast: !!run.cast, refs: refs.length, pictures: pictures.length }) : compilePrompt(run.variant, facts, format, run.seconds, { ...shape, withVideo: !!inputs.video_urls }, line ? MAX_PROMPT - line.length - 2 : MAX_PROMPT);
  const prompt = line ? `${line}\n\n${body}` : body;
  // a music-only story (studio-product-ads.ts) asks for no sound: nothing stray to replace, our music goes on after
  const params = { prompt, duration: run.seconds, resolution: quality.resolution, aspect_ratio: "9:16", generate_audio: format.id === "story" ? (run.variant as StoryVariant).story?.sound === "real" : true };
  // the same video without the reference, ready for the rare refusal (the runner sends it once, studio-instruments.ts)
  // priced on the whole length (both takes are billed per second); the main take is sent for its own length
  const sent = split ? { ...params, duration: split.main.seconds } : params;
  const fallback_params = inputs.video_urls ? { ...params, prompt: compilePrompt(run.variant, facts, format, run.seconds, { ...shape, withVideo: false }) } : undefined;
  return {
    run, format, quality, facts,
    req: { endpoint: quality.endpoint, params, inputs },
    keep: { shop: { ...run, params: sent, title: run.variant.title, ...(split ? { problem: split.problem, split_at: split.at, room: split.room } : {}), ...(format.id === "story" && templateById(options?.shop?.template) ? { template: templateById(options.shop.template)!.id } : {}), ...(fallback_params ? { fallback_params } : {}), ...(covered ? { covered_key: covered } : {}), ...(autoCast ? { auto_cast: autoCast } : {}) }, product: run.product, look_title: `${format.title}: ${run.variant.title}`.slice(0, 60) },
  };
}

// ---------------------------------------------------------------------------------------------------
// After the clip renders (the instrument runner calls this after the product check): the hook line and the AI note
// ---------------------------------------------------------------------------------------------------
const esc = (s: string) => s.replace(/[{}\\]/g, "").replace(/\n/g, " ");
/** TikTok's own text look: bold white with a black edge, upper third, the hook for its first seconds (only when the
 *  person switches words on: owner, Nov 30 2026, "not sure why we have text by default"). The AI note sits at the foot
 *  for the whole clip in a dark pill (44 px), large enough to read on a phone (it was 30 px at 75 % white: unreadable).
 *  Sized on a 1080x1920 canvas (libass scales it to the clip). */
export function shopOverlayAss(hook: string | null, label: boolean, seconds: number): string | null {
  if (!hook && !label) return null;
  const t = (s: number) => { const m = Math.floor(s / 60), r = s - m * 60; return `0:${String(m).padStart(2, "0")}:${r.toFixed(2).padStart(5, "0")}`; };
  const ev = [
    hook ? `Dialogue: 0,${t(0)},${t(Math.min(seconds, 3.2))},Hook,,0,0,0,,{\\fad(80,200)}${esc(hook)}` : null,
    label ? `Dialogue: 0,${t(0)},${t(seconds)},Note,,0,0,0,,AI-generated` : null,
  ].filter(Boolean);
  return ["[Script Info]", "ScriptType: v4.00+", "PlayResX: 1080", "PlayResY: 1920", "WrapStyle: 0", "ScaledBorderAndShadow: yes", "",
    "[V4+ Styles]", "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
    "Style: Hook,Montserrat ExtraBold,74,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,6,0,8,110,110,430,1",
    "Style: Note,Poppins SemiBold,44,&H00FFFFFF,&H00FFFFFF,&H70000000,&H70000000,0,0,0,0,100,100,1,0,3,10,0,2,60,60,96,1", "",
    "[Events]", "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text", ...ev, ""].join("\n");
}
/** Burns the overlay into the clip in place. Never throws: a clip without its text is still the person's clip. */
export async function finishShopVideo(deps: Deps & { run?: (args: string[]) => Promise<unknown> }, job: any, file: string, seconds: number): Promise<boolean> {
  const env = deps.env ?? process.env, log = deps.log ?? (() => undefined), s = job?.options?.shop ?? {};
  // words on screen are opt-in (text: true); the AI note stays on unless switched off
  // both overlays are opt-in (owner, Dec 1 2026: "remove the AI-generated tag ... no competitors have that")
  const ass = shopOverlayAss(s.text === true ? clean(s.variant?.hook, 70) || null : null, s.label === true, seconds);
  if (!ass || !(seconds > 0)) return false;
  const dir = await mkdtemp(join(tmpdir(), "studio-shop-"));
  try {
    const a = join(dir, "o.ass"), out = join(dir, "out.mp4");
    await writeFile(a, ass);
    await (deps.run ?? ((args: string[]) => command("ffmpeg", args, undefined, 300_000)))(["-v", "error", "-nostdin", "-y", "-i", file, "-vf", assFilter(a, env), "-c:v", "libx264", "-preset", "veryfast", "-crf", "19", "-c:a", "copy", "-movflags", "+faststart", out]);
    await writeFile(file, await readFile(out));
    return true;
  } catch (e: any) { log(`[tiktok-shop] overlay skipped ${JSON.stringify({ job: job?.id, error: String(e?.message ?? e).slice(0, 160) })}`); return false; }
  finally { await rm(dir, { recursive: true, force: true }).catch(() => undefined); }
}

// ---------------------------------------------------------------------------------------------------
// The words check (tests Nov 30 2026: Seedance's own sound added "Is that yours?" to a silent video and a garbled extra
// sentence to a spoken one). Heard with the shared speech-to-text (about $0.0001 a second, ours).
// ---------------------------------------------------------------------------------------------------
const norm = (t: string) => t.toLowerCase().replace(/[^a-z0-9' ]+/g, " ").split(/\s+/).filter(Boolean);
/** How the heard words compare with the planned line: share of heard words that were planned, and of planned ones heard. */
export function speechMatch(planned: string | null, heard: string): { ok: boolean; extra: number; covered: number } {
  const h = norm(heard), p = norm(planned ?? "");
  if (!p.length) return { ok: h.length === 0, extra: h.length, covered: 1 };
  const bag = new Set(p), heardSet = new Set(h);
  const extra = h.filter((w) => !bag.has(w)).length;
  const covered = p.filter((w) => heardSet.has(w)).length / p.length;
  return { ok: covered >= 0.8 && extra <= Math.max(2, Math.round(p.length * 0.15)), extra, covered: Math.round(covered * 100) / 100 };
}
export type SpeechCheck = { ok: boolean; heard: string; fixed?: "sound_bed" | null };
/** Hears the clip. Nobody should speak but someone did: the sound is replaced by a matched sound bed (the person keeps a
 *  clean clip). Words that drifted from the plan: `ok: false`, and the runner does not charge for it. Never throws. */
export async function checkShopSpeech(deps: Deps & { hear?: (audio: Buffer, seconds: number) => Promise<string>; bed?: (text: string, seconds: number) => Promise<Buffer>; run?: (args: string[]) => Promise<unknown> }, job: any, file: string, seconds: number): Promise<SpeechCheck | null> {
  const env = deps.env ?? process.env, log = deps.log ?? (() => undefined), s = job?.options?.shop ?? {};
  if (!(seconds > 0) || (!deps.hear && !env.ELEVENLABS_API_KEY && !env.GROQ_API_KEY)) return null;
  const dir = await mkdtemp(join(tmpdir(), "studio-shop-words-"));
  const run = deps.run ?? ((args: string[]) => command("ffmpeg", args, undefined, 120_000));
  try {
    const mp3 = join(dir, "a.mp3");
    await run(["-v", "error", "-nostdin", "-y", "-i", file, "-vn", "-ac", "1", "-ar", "16000", "-b:a", "48k", mp3]);
    const heard = await (deps.hear ?? (async (audio: Buffer, secs: number) => { const { hearAudio } = await import("./studio-stt.js"); return (await hearAudio({ env, fetch: deps.fetch }, { audio, seconds: secs, use: "tiktok_shop_check", userId: job.user_id })).words.map((w) => w.text).join(" "); }))(await readFile(mp3), seconds);
    const planned = clean(s.variant?.line, 400) || null;
    const m = speechMatch(planned, heard);
    if (!planned && !m.ok) {
      // a silent video that spoke: its sound becomes a clean bed of the planned sounds
      const text = `${clean(s.variant?.sound, 160) || "quiet room tone"}, natural, no music, no voice`;
      const bed = await (deps.bed ?? (async (t: string, secs: number) => { const { soundEffect } = await import("./studio-eleven.js"); return soundEffect({ env, log, fetch: deps.fetch } as any, { text: t, duration_seconds: Math.min(22, Math.max(0.5, Math.round(secs * 10) / 10)) }); }))(text, seconds);
      const a = join(dir, "bed.mp3"), out = join(dir, "out.mp4");
      await writeFile(a, bed);
      await run(["-v", "error", "-nostdin", "-y", "-i", file, "-i", a, "-map", "0:v", "-map", "1:a", "-c:v", "copy", "-c:a", "aac", "-b:a", "160k", "-shortest", out]);
      await writeFile(file, await readFile(out));
      recordCost({ job_id: job.id, user_id: job.user_id ?? null, tool: "instrument", provider: "elevenlabs", product: "sound-effects", source: "tiktok_shop_bed", units: { seconds: Math.round(seconds * 10) / 10 }, usd: Math.round(seconds * 40 * 0.000165 * 10000) / 10000, basis: "estimated", note: "40 credits a second at the Pro rate" });
      log(`[tiktok-shop] stray words replaced ${JSON.stringify({ job: job.id, heard: heard.slice(0, 80) })}`);
      return { ok: true, heard, fixed: "sound_bed" };
    }
    return { ok: m.ok, heard };
  } catch (e: any) { log(`[tiktok-shop] words check skipped ${JSON.stringify({ job: job?.id, error: String(e?.message ?? e).slice(0, 160) })}`); return null; }
  finally { await rm(dir, { recursive: true, force: true }).catch(() => undefined); }
}

// ---------------------------------------------------------------------------------------------------
// Reading a winner for the plan: a frame a second (at most 20) and its words
// ---------------------------------------------------------------------------------------------------
export async function readSource(sb: SupabaseClient, deps: Deps, u: string, id: string): Promise<{ frames: Buffer[]; words: string; seconds: number }> {
  const a = await sb.from("studio_assets").select("id,kind,status,object_key,probe").eq("id", id).eq("user_id", u).maybeSingle();
  if (a.error) throw a.error;
  if (!a.data || a.data.kind !== "video" || a.data.status !== "ready") throw new ShopStudioError("shop_source_missing", "That video is not in your library yet", 404);
  const seconds = Number(a.data.probe?.duration) || 0;
  if (seconds > SHOP_LIMITS.source_seconds) throw new ShopStudioError("shop_source_long", `Pick a video under ${SHOP_LIMITS.source_seconds} s: winners this format copies are short`);
  const dl = await sb.storage.from("studio-uploads").download(a.data.object_key);
  if (dl.error || !dl.data) throw new ShopStudioError("shop_source_missing", "That video could not be read", 404);
  const dir = await mkdtemp(join(tmpdir(), "studio-shop-src-"));
  try {
    const file = join(dir, "s.mp4"), mp3 = join(dir, "s.mp3");
    await writeFile(file, Buffer.from(await dl.data.arrayBuffer()));
    const step = seconds > 20 ? seconds / 20 : 1;
    await command("ffmpeg", ["-v", "error", "-nostdin", "-y", "-i", file, "-vf", `fps=${(1 / step).toFixed(4)},scale=384:-2`, "-frames:v", "20", "-q:v", "5", join(dir, "f%02d.jpg")], undefined, 120_000);
    const frames: Buffer[] = [];
    for (let i = 1; i <= 20; i++) { try { frames.push(await readFile(join(dir, `f${String(i).padStart(2, "0")}.jpg`))); } catch { break; } }
    let words = "";
    const env = deps.env ?? process.env;
    if (env.ELEVENLABS_API_KEY || env.GROQ_API_KEY) {
      try {
        await command("ffmpeg", ["-v", "error", "-nostdin", "-y", "-i", file, "-vn", "-ac", "1", "-ar", "16000", "-b:a", "48k", mp3], undefined, 120_000);
        const { hearAudio } = await import("./studio-stt.js");
        const heard = await hearAudio({ env, fetch: deps.fetch }, { audio: await readFile(mp3), seconds, use: "tiktok_shop_source", userId: u });
        words = heard.words.map((w) => w.text).join(" ");
      } catch (e: any) { deps.log?.(`[tiktok-shop] words skipped ${String(e?.message ?? e).slice(0, 160)}`); }
    }
    return { frames, words, seconds };
  } finally { await rm(dir, { recursive: true, force: true }).catch(() => undefined); }
}

// ---------------------------------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------------------------------
export function registerTikTokShop(app: Express, sbFn: () => SupabaseClient, plans: PlanLike[], deps: Deps = {}): void {
  const env = deps.env ?? process.env, log = deps.log ?? ((l: string) => console.log(l));
  const d: Deps = { ...deps, env, log };
  const gate = async (req: Request, res: Response): Promise<string | null> => {
    const u = req.auth && "user_id" in req.auth ? req.auth.user_id : null;
    if (!u) { res.status(401).json({ error: "unauthorized" }); return null; }
    if (!shopStudioEnabled(env) || (!shopStudioOpen(env) && !(await isStudioAdmin(req, sbFn(), env)))) { res.status(404).json({ error: "not_found" }); return null; }
    return u;
  };
  // the routes that spend our money before any credit is (the TikTok reader, product research, the format order, the
  // winners search, plans): a Clone8 plan first, like every run (owner rules: non-payers run nothing; margin floor). The
  // page shows the plans dialog on "subscription_required" (src/lib/api.ts). Admins are never stopped.
  const paid = async (req: Request, res: Response): Promise<string | null> => {
    const u = await gate(req, res); if (!u) return null;
    if (viaApi(req) || (await isStudioAdmin(req, sbFn(), env))) return u; // the Clone8 API pays from the account's own dollar balance (src/api)
    const c = await sbFn().from("studio_customers").select("status").eq("user_id", u).maybeSingle();
    if (!c.error && c.data && ["active", "trialing"].includes(String(c.data.status))) return u;
    res.status(409).json({ error: "subscription_required", detail: "TikTok Shop Studio comes with a Clone8 plan. Pick a plan to start." });
    return null;
  };
  const fail = (res: Response, e: any) => {
    const code = e?.code ?? null;
    if (e instanceof ShopStudioError || e instanceof ShopError || (code && typeof e?.status === "number")) return res.status(e.status).json({ error: code, detail: e.message });
    log(`[tiktok-shop] error ${String(e?.message ?? e).slice(0, 300)}`);
    return res.status(500).json({ error: "server_error" });
  };
  const signedMany = async (sb: SupabaseClient, keys: string[]) => {
    const out = new Map<string, string>();
    if (!keys.length) return out;
    const r = await sb.storage.from("studio-uploads").createSignedUrls(keys, 3600);
    for (const x of r.data ?? []) if (x.path && x.signedUrl) out.set(x.path, x.signedUrl);
    return out;
  };
  /** A product with its reference photos and its winners, for the page. */
  const view = async (sb: SupabaseClient, u: string, row: any) => {
    const kit = row.probe?.shop_kit ?? {};
    const refIds: string[] = [...new Set([row.id, ...((Array.isArray(kit.refs) ? kit.refs : []) as string[])])].filter((x) => UUID_RE.test(String(x))).slice(0, SHOP_LIMITS.photos_kept + 1);
    const r = await sb.from("studio_assets").select("id,object_key,status").eq("user_id", u).in("id", refIds);
    const rows = (r.data ?? []).filter((x: any) => x.status === "ready");
    const urls = await signedMany(sb, rows.map((x: any) => x.object_key));
    const photos = refIds.map((id) => rows.find((x: any) => x.id === id)).filter(Boolean).map((x: any) => ({ id: x.id, url: urls.get(x.object_key) ?? null }));
    const chosen: string[] = (Array.isArray(kit.chosen) ? kit.chosen : refIds.slice(0, SHOP_LIMITS.refs)).filter((x: string) => photos.some((p) => p.id === x));
    return { ...productOf(row), url: photos[0]?.url ?? null, photos, chosen: chosen.length ? chosen : [row.id], videos: rankWinners(Array.isArray(kit.videos) ? kit.videos : [], { days: 365 }), sold: kit.sold ?? null, read_at: kit.read_at ?? null, research: publicResearch(kit.research) };
  };

  app.get("/api/studio/tiktok-shop/config", async (req, res) => {
    const u = await gate(req, res); if (!u) return;
    res.setHeader("Cache-Control", "private, no-store");
    try {
      const admin = await isStudioAdmin(req, sbFn(), env);
      const prices = SHOP_QUALITIES.map((q) => ({ id: q.id, title: q.title, line: q.line, resolution: q.resolution, credits: Object.fromEntries(SHOP_SECONDS.map((s) => [s, shopPrice(plans, q, s, false, env).credits])), closer: Object.fromEntries(SHOP_SECONDS.map((s) => [s, shopPrice(plans, q, s, true, env).credits])) }));
      const stories = storiesOffered(env, admin) ? [STORY_FORMAT].map(({ recipe: _r, ...f }) => ({ ...f, extra_credits: Object.fromEntries(SHOP_SECONDS.map((s) => [s, storyExtraCredits(plans, s, false)])), extra_credits_real: Object.fromEntries(SHOP_SECONDS.map((s) => [s, storyExtraCredits(plans, s, true)])) })) : []; // studio-product-ads.ts
      res.json({ formats: [...SHOP_FORMATS.map(({ recipe: _r, ...f }) => f), ...stories], qualities: prices, seconds: SHOP_SECONDS, default_quality: "standard", limits: SHOP_LIMITS,
        cast: castFor({ admin }).filter((c) => !!c.image).map(publicCast) });
    } catch (e) { fail(res, e); }
  });

  // the person's products (the same list as Products), each with its reference photos and its winners
  app.get("/api/studio/tiktok-shop/products", async (req, res) => {
    const u = await gate(req, res); if (!u) return;
    res.setHeader("Cache-Control", "private, no-store");
    try {
      const sb = sbFn();
      const r = await sb.from("studio_assets").select("id,name,object_key,probe,created_at").eq("user_id", u).eq("kind", "image").eq("status", "ready").not("probe->product", "is", null).order("created_at", { ascending: false }).limit(40);
      if (r.error) throw r.error;
      res.json({ products: await Promise.all((r.data ?? []).map((row: any) => view(sb, u, row))) });
    } catch (e) { fail(res, e); }
  });

  // a TikTok Shop link: its photos into the library, Claude reads the first, its videos kept as winners (one read, ours)
  app.post("/api/studio/tiktok-shop/products", async (req, res) => {
    const u = await paid(req, res); if (!u) return;
    const url = clean(req.body?.url, 1000);
    if (!safeUrl(url) || !isTikTokShopUrl(url)) return res.status(400).json({ error: "shop_link_invalid", detail: "Paste a TikTok Shop product link (Share › Copy link on the product)" });
    try {
      const sb = sbFn(), f = d.fetch ?? fetch;
      // a short share link (tiktok.com/t/…, vt./vm.) is followed to the product first; the sharer's ids are dropped
      const product = await resolveTikTokShopLink(url, f);
      const listing = await readListing(d, product, u);
      const kept: string[] = [];
      for (const src of listing.images) {
        if (kept.length >= SHOP_LIMITS.photos_kept) break;
        const got = await f(src, { signal: AbortSignal.timeout(30_000) }).catch(() => null);
        if (!got || !got.ok || !/^image\/(jpeg|png|webp)/i.test(String(got.headers.get("content-type") ?? ""))) continue;
        const bytes = Buffer.from(await got.arrayBuffer());
        const size = imageSize(bytes);
        if (!bytes.length || bytes.length > 20 * 1024 * 1024 || (size && Math.min(size.w, size.h) < 400)) continue;
        kept.push(await storeImage(sb, u, bytes, `${listing.title ?? "Product"}${kept.length ? ` ${kept.length + 1}` : ""}`));
      }
      if (!kept.length) throw new ShopStudioError("product_link_no_picture", "We couldn't find a product photo in that listing. Upload one instead.", 422);
      const img = await loadImage(sb, u, kept[0]);
      const facts = normalFacts({ ...(await describeProduct(d, { bytes: img.bytes, mediaType: img.mediaType }, { title: listing.title, text: listing.text }, u)), source_url: product, price: listing.price, shop: true });
      // what it really is and how it is used (Claude + a web search, once; studio-product-research.ts). A failed
      // research never stops the import: the photo reading stays and the page can ask again later.
      const research = await researchProduct(d, { url: product, title: listing.title, text: listing.text, facts, photo: { bytes: img.bytes, mediaType: img.mediaType } }, u)
        .catch((e: any) => { log(`[tiktok-shop] research failed ${String(e?.message ?? e).slice(0, 160)}`); return null; });
      const known = factsWithResearch(facts, research);
      await saveFacts(sb, u, img.row, known);
      const kit = { refs: kept.slice(1), chosen: kept.slice(0, SHOP_LIMITS.refs), videos: listing.videos.slice(0, 40), sold: listing.sold, read_at: new Date().toISOString(), ...(research ? { research } : {}), listing_title: listing.title ?? null, listing_text: listing.text ? String(listing.text).slice(0, 1500) : null };
      const probe = { ...(img.row.probe ?? {}), product: known, shop_kit: kit };
      const up = await sb.from("studio_assets").update({ probe }).eq("id", img.row.id).eq("user_id", u);
      if (up.error) throw up.error;
      res.status(201).json({ product: await view(sb, u, { ...img.row, probe }) });
      void productRank(sb, d, u, { ...img.row, probe }, known); // the format order, ready before the page asks
    } catch (e) { fail(res, e); }
  });

  // which photos the video is built from (2-4 product-only ones work best; the first is the product's main picture)
  app.post("/api/studio/tiktok-shop/products/:id/photos", async (req, res) => {
    const u = await gate(req, res); if (!u) return;
    try {
      const sb = sbFn();
      if (!UUID_RE.test(req.params.id)) throw new ShopStudioError("shop_product_not_found", "No such product", 404);
      const a = await sb.from("studio_assets").select("id,name,object_key,probe,created_at").eq("id", req.params.id).eq("user_id", u).maybeSingle();
      if (a.error) throw a.error;
      if (!a.data?.probe?.product) throw new ShopStudioError("shop_product_not_found", "No such product", 404);
      const add: string[] = (Array.isArray(req.body?.add) ? req.body.add : []).map(String).filter((x: string) => UUID_RE.test(x)).slice(0, SHOP_LIMITS.photos_kept);
      if (add.length) {
        const own = await sb.from("studio_assets").select("id").eq("user_id", u).eq("kind", "image").eq("status", "ready").in("id", add);
        if (own.error) throw own.error;
        if ((own.data ?? []).length !== add.length) throw new ShopStudioError("shop_photo_not_found", "Those pictures are not in your library", 404);
      }
      const kit = a.data.probe.shop_kit ?? {};
      const refs = [...new Set([...(Array.isArray(kit.refs) ? kit.refs : []), ...add])].filter((x) => x !== a.data!.id).slice(-SHOP_LIMITS.photos_kept);
      const all = [a.data.id, ...refs];
      const chosen: string[] = (Array.isArray(req.body?.chosen) ? req.body.chosen : kit.chosen ?? all).map(String).filter((x: string) => all.includes(x)).slice(0, SHOP_LIMITS.refs);
      if (!chosen.length) throw new ShopStudioError("shop_photo_required", "Keep at least one photo");
      const probe = { ...a.data.probe, shop_kit: { ...kit, refs, chosen } };
      const up = await sb.from("studio_assets").update({ probe }).eq("id", a.data.id).eq("user_id", u);
      if (up.error) throw up.error;
      res.json({ product: await view(sb, u, { ...a.data, probe }) });
    } catch (e) { fail(res, e); }
  });

  // winners for a product: its listing's videos, plus a search for shoppable videos (last 7 days, 30 s or less)
  app.post("/api/studio/tiktok-shop/find", async (req, res) => {
    const u = await paid(req, res); if (!u) return;
    try {
      const sb = sbFn();
      const id = String(req.body?.product ?? "");
      let listing: WinnerVideo[] = [], name = "", research: ProductResearch | null = null;
      if (UUID_RE.test(id)) {
        const a = await sb.from("studio_assets").select("probe").eq("id", id).eq("user_id", u).maybeSingle();
        if (a.error) throw a.error;
        listing = Array.isArray(a.data?.probe?.shop_kit?.videos) ? a.data!.probe.shop_kit.videos : [];
        name = clean(a.data?.probe?.product?.name, 60);
        research = a.data?.probe?.shop_kit?.research?.v === RESEARCH_VERSION ? a.data!.probe.shop_kit.research : null;
      }
      const asked = clean(req.body?.query, 80);
      const typed = req.body?.typed === true;
      const days = [7, 30, 90].includes(Number(req.body?.days)) ? Number(req.body.days) : 7;
      const maxSeconds = Number(req.body?.max_seconds) === 60 ? 60 : 30;
      // what to search (owner, Dec 1 2026: the product's own words found bathtubs and paint for a hair clay): the phrase
      // the person typed or tapped, else the research's buyer phrases (three at once), else the name
      const terms = typed || (asked && !research) ? [asked] : research?.search.length ? [...new Set([asked, ...research.search].filter(Boolean))].slice(0, 3) : [asked || name.split(/\s+/).slice(0, 4).join(" ")];
      const runs = await Promise.all(terms.filter((t) => t.length >= 2).map((t) => searchWinners(d, t, u).catch(() => [] as WinnerVideo[])));
      let found = runs.flat();
      let window = days;
      if (!typed && !research && rankWinners([...listing, ...found], { days, maxSeconds }).length < 4) {
        const short = shortQuery(name);
        if (short && !terms.includes(short)) found = [...found, ...(await searchWinners(d, short, u).catch(() => []))];
      }
      for (const w of [30, 90]) { if (window >= w || rankWinners([...listing, ...found], { days: window, maxSeconds }).length >= 4) break; window = w; }
      // every video, the listing's own included, inside the window and the length (they skipped both before)
      let videos = rankWinners([...listing, ...found], { days: window, maxSeconds });
      // off-topic videos out: words the research says are not it, then Claude on the captions (the listing's own stay)
      if (research) videos = await relevantWinners(d, videos, research, u);
      videos = byViews(videos).slice(0, 30);
      videos = await withCovers(d, videos, u);
      res.json({ query: terms[0] ?? "", terms: research?.search ?? [], days: window, widened: window !== days, videos });
    } catch (e) { fail(res, e); }
  });

  // a winner into the library (a TikTok link; our cost), so it can be read and used as the remake's reference
  app.post("/api/studio/tiktok-shop/source", async (req, res) => {
    const u = await paid(req, res); if (!u) return;
    const url = clean(req.body?.url, 600);
    if (!safeUrl(url) || !/^https:\/\/([a-z]+\.)?tiktok\.com\//i.test(url)) return res.status(400).json({ error: "shop_source_invalid", detail: "Paste a TikTok video link" });
    try {
      const sb = sbFn();
      const { importLink } = await import("./studio-assistant.js");
      // one retry on the vendor's own failure (live, Nov 30 2026: a 500 on a video that read fine 30 s later)
      const once = () => importLink(sb, { env, fetch: d.fetch, log } as any, u, url, { maxSeconds: SHOP_LIMITS.source_seconds });
      const a = await once().catch(async (e: any) => {
        if (e?.code !== "link_fetch_failed" || !/\((5\d\d|0)\)/.test(String(e?.message ?? ""))) throw e;
        log(`[tiktok-shop] source read failed once, retrying ${JSON.stringify({ error: String(e.message).slice(0, 120) })}`);
        await new Promise((r) => setTimeout(r, Number(env.STUDIO_TIKTOK_SHOP_RETRY_MS ?? 2500)));
        return once();
      });
      const row = await sb.from("studio_assets").select("id,name,object_key,probe").eq("id", a.asset_id).eq("user_id", u).maybeSingle();
      const s = row.data ? await sb.storage.from("studio-uploads").createSignedUrl(row.data.object_key, 3600) : null;
      res.status(201).json({ source: { id: a.asset_id, url: s?.data?.signedUrl ?? null, seconds: Number(row.data?.probe?.duration) || a.seconds || null, from: url } });
      // read for faces now, so the video can start at once (studio-shop-reference.ts)
      void prepareReference(sb, d, u, a.asset_id).catch(() => undefined);
    } catch (e) { fail(res, e); }
  });

  // a dropped winner: read for faces right after its upload (the page calls this; the video waits for it otherwise)
  app.post("/api/studio/tiktok-shop/reference/:id/prepare", async (req, res) => {
    const u = await paid(req, res); if (!u) return;
    try {
      if (!UUID_RE.test(req.params.id)) throw new ShopStudioError("shop_source_missing", "That video is not in your library yet", 404);
      const scan = await prepareReference(sbFn(), d, u, req.params.id);
      res.json({ faces: scan?.faces ?? null, covered: !!scan?.covered_key });
    } catch (e) { fail(res, e); }
  });

  // a Cast character into the person's library (same as Hooks' route, behind this studio's switch)
  app.post("/api/studio/tiktok-shop/cast/:id", async (req, res) => {
    const u = await gate(req, res); if (!u) return;
    try {
      const c = castById(req.params.id);
      if (!c?.image) throw new ShopStudioError("cast_unknown", "No such presenter", 404);
      const sb = sbFn();
      const have = await sb.from("studio_assets").select("id").eq("user_id", u).eq("status", "ready").eq("probe->>cast_id", c.id).limit(1);
      if (have.error) throw have.error;
      if (have.data?.length) return res.json({ asset_id: have.data[0].id, cast: c.id });
      const r = await (d.fetch ?? fetch)(c.image, { signal: AbortSignal.timeout(30_000) });
      if (!r.ok) throw new ShopStudioError("cast_not_ready", "This presenter's picture could not be read", 502);
      const id = await storeImage(sb, u, Buffer.from(await r.arrayBuffer()), `Character ${c.name}`);
      const up = await sb.from("studio_assets").update({ probe: { cast_id: c.id, character: true } }).eq("id", id).eq("user_id", u);
      if (up.error) throw up.error;
      res.status(201).json({ asset_id: id, cast: c.id });
    } catch (e) { fail(res, e); }
  });

  // research a product brought in before research existed (or again, when asked); the page calls it once per product
  app.post("/api/studio/tiktok-shop/products/:id/research", async (req, res) => {
    const u = await paid(req, res); if (!u) return;
    try {
      if (!UUID_RE.test(req.params.id)) throw new ShopStudioError("shop_product_not_found", "That product is not in your library", 404);
      const sb = sbFn();
      const img = await loadImage(sb, u, req.params.id);
      if (!img.row.probe?.product) throw new ShopStudioError("shop_product_not_found", "That product is not in your library", 404);
      const kit = img.row.probe.shop_kit ?? {};
      if (kit.research?.v === RESEARCH_VERSION && req.body?.again !== true) return res.json({ product: await view(sb, u, img.row) });
      const facts = normalFacts(img.row.probe.product);
      const research = await researchProduct(d, { url: facts.source_url, title: kit.listing_title, text: kit.listing_text, facts, photo: { bytes: img.bytes, mediaType: img.mediaType } }, u);
      const known = factsWithResearch(facts, research);
      const { rank: _old, ...rest } = kit; // the format order is read again from the new facts
      const probe = { ...img.row.probe, product: known, shop_kit: { ...rest, research } };
      const up = await sb.from("studio_assets").update({ probe }).eq("id", img.row.id).eq("user_id", u);
      if (up.error) throw up.error;
      res.json({ product: await view(sb, u, { ...img.row, probe }) });
    } catch (e) { fail(res, e); }
  });

  // the order the formats are shown in for a product (Claude once, kept on the product; [] = the page's own order)
  app.get("/api/studio/tiktok-shop/products/:id/order", async (req, res) => {
    const u = await paid(req, res); if (!u) return;
    res.setHeader("Cache-Control", "private, no-store");
    try {
      if (!UUID_RE.test(req.params.id)) throw new ShopStudioError("shop_product_not_found", "That product is not in your library", 404);
      const sb = sbFn();
      const r = await sb.from("studio_assets").select("id,probe").eq("id", req.params.id).eq("user_id", u).maybeSingle();
      if (r.error) throw r.error;
      if (!r.data?.probe?.product) throw new ShopStudioError("shop_product_not_found", "That product is not in your library", 404);
      res.json({ order: await productRank(sb, d, u, r.data) });
    } catch (e) { fail(res, e); }
  });

  // the person's own characters (made with options.character, kept from a finished picture)
  app.get("/api/studio/tiktok-shop/characters", async (req, res) => {
    const u = await gate(req, res); if (!u) return;
    res.setHeader("Cache-Control", "private, no-store");
    try {
      const sb = sbFn();
      const r = await sb.from("studio_assets").select("id,object_key,probe,created_at").eq("user_id", u).eq("kind", "image").eq("status", "ready").not("probe->own_character", "is", null).order("created_at", { ascending: false }).limit(60);
      if (r.error) throw r.error;
      const urls = await signedMany(sb, (r.data ?? []).map((x: any) => x.object_key));
      res.json({ characters: (r.data ?? []).map((x: any) => ({ id: x.id, ...pickCharacter(x.probe.own_character), image: urls.get(x.object_key) ?? null })) });
    } catch (e) { fail(res, e); }
  });
  // keep one finished picture as a character: copied into the library, marked, reusable in every format with a person
  app.post("/api/studio/tiktok-shop/characters", async (req, res) => {
    const u = await gate(req, res); if (!u) return;
    try {
      const sb = sbFn(), b = req.body ?? {};
      if (!UUID_RE.test(String(b.job_id ?? ""))) throw new ShopStudioError("character_job_required", "Pick a picture to keep");
      const j = await sb.from("studio_jobs").select("id,status,options,outputs").eq("id", String(b.job_id)).eq("user_id", u).maybeSingle();
      if (j.error) throw j.error;
      const c = j.data?.options?.character;
      const out = Array.isArray(j.data?.outputs) ? j.data!.outputs.find((o: any) => o.kind === "image") : null;
      if (!j.data || !c || j.data.status !== "done" || !out?.key) throw new ShopStudioError("character_not_ready", "That picture is not ready yet", 409);
      const have = await sb.from("studio_assets").select("id").eq("user_id", u).eq("status", "ready").eq("probe->>character_job", j.data.id).limit(1);
      if (have.error) throw have.error;
      if (have.data?.length) return res.json({ id: have.data[0].id });
      const dl = await sb.storage.from("studio-outputs").download(String(out.key));
      if (dl.error || !dl.data) throw dl.error ?? new ShopStudioError("character_not_ready", "That picture could not be read", 502);
      const kept = cleanCharacter({ ...c, ...(b.name ? { name: b.name } : {}) });
      const id = await storeImage(sb, u, Buffer.from(await dl.data.arrayBuffer()), `Character ${kept.name}`);
      const up = await sb.from("studio_assets").update({ probe: { character: true, character_job: j.data.id, own_character: kept } }).eq("id", id).eq("user_id", u);
      if (up.error) throw up.error;
      res.status(201).json({ id, ...pickCharacter(kept) });
    } catch (e) { fail(res, e); }
  });
  // remove from the characters list (the picture stays in the library)
  app.delete("/api/studio/tiktok-shop/characters/:id", async (req, res) => {
    const u = await gate(req, res); if (!u) return;
    try {
      if (!UUID_RE.test(req.params.id)) throw new ShopStudioError("character_unknown", "No such character", 404);
      const sb = sbFn();
      const r = await sb.from("studio_assets").select("id,probe").eq("id", req.params.id).eq("user_id", u).maybeSingle();
      if (r.error) throw r.error;
      if (!r.data?.probe?.own_character) throw new ShopStudioError("character_unknown", "No such character", 404);
      const { own_character: _o, ...rest } = r.data.probe;
      const up = await sb.from("studio_assets").update({ probe: { ...rest, character: false } }).eq("id", r.data.id).eq("user_id", u);
      if (up.error) throw up.error;
      res.json({ ok: true });
    } catch (e) { fail(res, e); }
  });

  // the plan: 1-6 variants, free (Claude and the speech-to-text are ours)
  app.post("/api/studio/tiktok-shop/plan", async (req, res) => {
    const u = await paid(req, res); if (!u) return;
    try {
      const sb = sbFn(), b = req.body ?? {};
      const format = formatById(b.format);
      if (!format) throw new ShopStudioError("shop_format_unknown", "Pick a format");
      if (!UUID_RE.test(String(b.product ?? ""))) throw new ShopStudioError("shop_product_required", "Add your product first");
      const img = await loadImage(sb, u, String(b.product));
      if (!img.row.probe?.product) throw new ShopStudioError("shop_product_not_found", "That product is not in your library", 404);
      const facts = normalFacts(img.row.probe.product);
      const seconds = (SHOP_SECONDS as number[]).includes(Number(b.seconds)) ? (Number(b.seconds) as ShopSeconds) : format.default_seconds;
      if (format.needs_source && !UUID_RE.test(String(b.source ?? ""))) throw new ShopStudioError("shop_source_required", "Pick the winning video to remake");
      if (format.id === "story") { // studio-product-ads.ts
        if (!storiesOffered(env, await isStudioAdmin(req, sb, env))) throw new ShopStudioError("shop_format_unknown", "Pick a format");
        const people = await resolvePeople(sb, u, [...new Set<string>((Array.isArray(b.people) ? b.people : []).map((x: unknown) => String(x)))].slice(0, SHOP_LIMITS.variants));
        res.json({ format: format.id, seconds, ...(await planStories(d, { facts, seconds, count: Number(b.count) || 3, notes: clean(b.notes, 400) || null, research: researchBrief(img.row.probe?.shop_kit?.research), firstPerson: b.voice === "first_person", keyword: clean(b.keyword, 12) || null, people, photo: { bytes: img.bytes, mediaType: img.mediaType } }, u)) });
        return;
      }
      const source = format.needs_source ? await readSource(sb, d, u, String(b.source)) : null;
      // who is in it: Cast members and/or the person's own characters, taking turns across the videos (any format with a
      // person; hands-only formats have nobody to cast). The old single cast_id still works.
      const keys: string[] = format.hands ? [] : [...new Set<string>((Array.isArray(b.people) ? b.people : b.cast_id ? [b.cast_id] : []).map((x: unknown) => String(x)))].slice(0, SHOP_LIMITS.variants);
      const people = await resolvePeople(sb, u, keys);
      if (format.uses_cast && !people.length) throw new ShopStudioError("shop_cast_required", "Pick who presents it");
      // the seller's own idea: one video from their words; a kind of person they name is matched to the Cast
      const brief = format.id === "custom" ? clean(b.brief, 1500) : "";
      if (format.id === "custom" && brief.length < 8) throw new ShopStudioError("shop_brief_required", "Say what you want the video to show");
      const castChoices = brief ? castFor({}).filter((c) => !!c.image).map((c) => ({ id: c.id, line: `${c.name}, ${c.gender}, ${c.age}: ${cutWords(c.look, 150)}` })) : undefined;
      const out = await planVariants(d, { facts, format, seconds, count: brief ? 1 : Number(b.count) || 3, notes: clean(b.notes, 400) || null, people, speech: b.speech === false ? false : undefined, source, photo: { bytes: img.bytes, mediaType: img.mediaType }, brief: brief || null, castChoices, research: researchBrief(img.row.probe?.shop_kit?.research) }, u);
      res.json({ format: format.id, seconds, ...out });
    } catch (e) { fail(res, e); }
  });
}
