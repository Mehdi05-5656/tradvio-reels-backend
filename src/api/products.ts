// The Clone8 API's product videos: a company gives its product, chooses how the ad should be, and gets a finished
// vertical video back. It covers the two product features of the app with one request shape:
//   story ads        (Product Ads page: the templates, an example ad to copy, the company's own pictures)
//   presenter videos (TikTok Shop Studio: the formats, Clone8's presenters or an own character, an own idea)
//
//   GET  /v1/product-videos/options   templates, formats, presenters, lengths and prices in dollars
//   GET  /v1/characters               the presenters, and the account's own characters
//   POST /v1/files                    an upload slot for a picture or a video (then PUT the bytes, then /complete)
//   POST /v1/files/:id/complete
//   POST /v1/products                 a product from its page link, a picture link or an uploaded picture
//   GET  /v1/products
//   POST /v1/product-videos/plan      the script, free, to read before paying (optional)
//   POST /v1/product-videos           make the video: a job, followed with GET /v1/jobs/:id or a webhook
//
// Nothing here knows how an ad is made. Every step calls the Studio's own route for it, as the key's account
// (src/api/internal.ts), so products are read, scripts written and videos priced by the code the app runs. What is
// different is the money: the app's price in credits is turned into dollars at one rate that keeps the same margin,
// held from the account's API balance when the job is made, and charged when the video is done (src/api/bridge.ts).
import type { Express, Request, Response } from "express";
import type { SupabaseClient } from "@supabase/supabase-js";
import { ApiError, idempotencyKey, publicJob, requestHash } from "./jobs.js";
import { BridgeStop, type Adapter, type Ctx } from "./bridge.js";
import { usdText } from "./pricing.js";
import type { StudioCall, StudioReply } from "./internal.js";

export const PRODUCT_VIDEO = "product_video";
export const SECONDS = [10, 12, 15] as const;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SLOW = { timeoutMs: 180_000 };
const DEMO_MEDIA = "https://n0vjuejp1iev9hnr.public.blob.vercel-storage.com";   // the public store the app's example films are in
const IMAGE_MAX = 15 * 1024 * 1024;
/** A credit price in dollars, as micro-dollars, rounded up to the cent (a price is read by people: $5.99, not $5.986867). */
export const centsUp = (credits: number, usdPerCredit: number) => Math.ceil(credits * usdPerCredit * 100 - 1e-9) * 10_000;

export type ProductKit = {
  sbFn: () => SupabaseClient; env: Record<string, string | undefined>; now: () => number; log: (l: string) => void;
  h: (fn: (req: Request, res: Response) => Promise<unknown>) => (req: Request, res: Response) => void;
  /** the caller of this request: its key, its workspace, whether it is the owner's own account */
  ctx: (res: Response) => { key: any; workspace: any; owner: boolean };
  rpc: <T = any>(sb: SupabaseClient, fn: string, args: Record<string, unknown>) => Promise<T>;
  safeUrl: (url: string) => Promise<unknown>;
  /** calls to the Studio's own routes as one account */
  studio: (userId: string) => StudioCall;
  /** dollars one Studio credit costs through the API (the plans' credit value, raised for the card fee on a top-up) */
  usdPerCredit: () => Promise<number>;
  liveEndpoints: () => Set<string>;
  fetch?: typeof fetch;
  /** a picture's bytes stored in an account's library; returns its id (default: studio-products.ts storeImage) */
  storeImage?: (sb: SupabaseClient, user: string, bytes: Buffer, name: string) => Promise<string>;
  /** a video link fetched into an account's library (default: studio-library.ts importFile) */
  importVideo?: (sb: SupabaseClient, user: string, url: string) => Promise<{ asset_id: string }>;
};

const str = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max) : "");
const bad = (message: string, code = "invalid_input") => new ApiError(422, code, message);
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
function httpsLink(v: unknown, field: string): string {
  const s = str(v, 1000);
  let u: URL; try { u = new URL(s); } catch { throw bad(`${field} must be a full https link`); }
  if (u.protocol !== "https:" || u.username || u.password) throw bad(`${field} must be an https link without a password`);
  return u.toString();
}
/** What the Studio answered, as an API error with the Studio's own reason. A plan is never the reason here. */
function refuse(r: StudioReply): ApiError {
  const code = String(r.json?.error ?? `studio_${r.status}`).slice(0, 60), detail = str(r.json?.detail, 400) || "Clone8 could not do that.";
  if (r.status >= 500 || r.status === 0) return new ApiError(502, "upstream_unavailable", "Clone8 could not do that right now. Try again shortly. Nothing was charged.");
  return new ApiError(r.status === 404 ? 404 : r.status === 409 ? 409 : 422, code, detail);
}
const ok = (r: StudioReply) => r.status === 200 || r.status === 201;

// ---------------------------------------------------------------------------------------------------
// What a caller may ask for, checked and put in one shape (the request an api_job keeps)
// ---------------------------------------------------------------------------------------------------
export type ProductRef = { id: string } | { url: string } | { image_url: string } | { file_id: string };
export type VideoRequest = {
  product: ProductRef;
  template: string | null;
  example: { file_id: string } | { video_url: string } | null;
  description: string | null;
  character: string | null;
  pictures: string[];
  seconds: 10 | 12 | 15;
  quality: "draft" | "standard" | "best";
  sound: "music" | "real";
  on_screen_text: boolean;
  ai_label: boolean;
  script: Record<string, unknown> | null;
};
function productRef(v: unknown): ProductRef {
  if (typeof v === "string") { if (!UUID.test(v)) throw bad("product must be a product id, or an object with url, image_url or file_id"); return { id: v }; }
  if (!isObj(v)) throw bad("product is required: a product id, or an object with url (the product's page), image_url (a picture of it) or file_id (an uploaded picture)");
  const given = ["id", "url", "image_url", "file_id"].filter((k) => v[k] !== undefined && v[k] !== null);
  if (given.length !== 1) throw bad("product takes exactly one of: id, url, image_url, file_id");
  if (given[0] === "id" || given[0] === "file_id") { if (!UUID.test(String(v[given[0]]))) throw bad(`product.${given[0]} is not an id`); return given[0] === "id" ? { id: String(v.id) } : { file_id: String(v.file_id) }; }
  return given[0] === "url" ? { url: httpsLink(v.url, "product.url") } : { image_url: httpsLink(v.image_url, "product.image_url") };
}
const KNOWN = ["product", "template", "example", "description", "character", "pictures", "seconds", "quality", "sound", "on_screen_text", "ai_label", "script", "webhook_url"];
/** A request body, checked. Anything unknown is refused so a typo is not silently ignored. */
export function videoRequest(body: unknown): VideoRequest {
  if (!isObj(body)) throw bad("Send a JSON object");
  const extra = Object.keys(body).filter((k) => !KNOWN.includes(k));
  if (extra.length) throw bad(`Unknown field${extra.length > 1 ? "s" : ""}: ${extra.join(", ")}`);
  const template = body.template === undefined || body.template === null ? null : str(body.template, 40);
  if (template !== null && !/^[a-z0-9_]{2,40}$/.test(template)) throw bad("template must be an id from GET /v1/product-videos/options");
  let example: VideoRequest["example"] = null;
  if (body.example !== undefined && body.example !== null) {
    if (!isObj(body.example)) throw bad("example must be an object with file_id (an uploaded video) or video_url");
    const has = ["file_id", "video_url"].filter((k) => (body.example as any)[k] != null);
    if (has.length !== 1) throw bad("example takes exactly one of: file_id, video_url");
    example = has[0] === "file_id" ? (UUID.test(String(body.example.file_id)) ? { file_id: String(body.example.file_id) } : (() => { throw bad("example.file_id is not an id"); })()) : { video_url: httpsLink(body.example.video_url, "example.video_url") };
  }
  const character = body.character === undefined || body.character === null ? null : str(body.character, 40);
  if (character !== null && !UUID.test(character) && !/^[a-z0-9_-]{1,40}$/.test(character)) throw bad("character must be an id from GET /v1/characters");
  const pictures = body.pictures === undefined || body.pictures === null ? [] : body.pictures;
  if (!Array.isArray(pictures) || pictures.length > 3 || pictures.some((p) => !UUID.test(String(p)))) throw bad("pictures: up to 3 file ids of uploaded pictures");
  const seconds = body.seconds === undefined || body.seconds === null ? 15 : Number(body.seconds);
  if (!(SECONDS as readonly number[]).includes(seconds)) throw bad("seconds must be 10, 12 or 15");
  const pick = <T extends string>(v: unknown, of: readonly T[], d: T, f: string): T => { if (v === undefined || v === null) return d; if (!of.includes(v as T)) throw bad(`${f} must be one of: ${of.join(", ")}`); return v as T; };
  if (body.script !== undefined && body.script !== null && !isObj(body.script)) throw bad("script must be the object POST /v1/product-videos/plan returned");
  return {
    product: productRef(body.product), template, example, description: str(body.description, 1500) || null, character, pictures: pictures.map(String),
    seconds: seconds as 10 | 12 | 15, quality: pick(body.quality, ["draft", "standard", "best"] as const, "standard", "quality"), sound: pick(body.sound, ["music", "real"] as const, "music", "sound"),
    on_screen_text: body.on_screen_text === true, ai_label: body.ai_label === true, script: (body.script as any) ?? null,
  };
}

// ---------------------------------------------------------------------------------------------------
// The catalogue: what there is to choose from, as the Studio's own config gives it
// ---------------------------------------------------------------------------------------------------
type Catalogue = { stories: any[]; storyPrices: { credits: Record<string, number>; credits_real: Record<string, number> }; formats: any[]; qualities: any[]; cast: any[]; own: any[] };
async function catalogue(call: StudioCall): Promise<Catalogue> {
  const [ads, shop, mine] = await Promise.all([call("GET", "/api/studio/product-ads/config"), call("GET", "/api/studio/tiktok-shop/config"), call("GET", "/api/studio/tiktok-shop/characters")]);
  if (!ok(shop) && !ok(ads)) throw refuse(ok(shop) ? ads : shop);
  const q0 = ok(ads) ? (ads.json.qualities ?? [])[0] ?? {} : {};
  return {
    // a template's `direction` is how we film it: never part of what a caller sees
    stories: ok(ads) ? (ads.json.templates ?? []).filter((t: any) => t.film && !t.held) : [],
    storyPrices: { credits: q0.credits ?? {}, credits_real: q0.credits_real ?? {} },
    formats: ok(shop) ? (shop.json.formats ?? []).filter((f: any) => f.id !== "story") : [],
    qualities: ok(shop) ? shop.json.qualities ?? [] : [],
    cast: ok(shop) ? shop.json.cast ?? [] : [],
    own: ok(mine) ? mine.json.characters ?? [] : [],
  };
}
/** Which of the two features a request is, and the format it runs as. */
export function route(v: VideoRequest, c: Catalogue): { kind: "story"; template: string | null } | { kind: "shop"; format: any } {
  if (v.template) {
    if (c.stories.some((t) => t.id === v.template)) return { kind: "story", template: v.template };
    const f = v.template === "custom" ? { id: "custom", title: "Your own idea", default_seconds: 12 } : c.formats.find((x) => x.id === v.template);
    if (!f) throw bad("Unknown template. GET /v1/product-videos/options lists them.", "unknown_template");
    return { kind: "shop", format: f };
  }
  // nothing chosen: a presenter means a presenter video from the description; otherwise a story ad (which may copy the example)
  if (v.character) return { kind: "shop", format: { id: "custom", title: "Your own idea", default_seconds: 12 } };
  return { kind: "story", template: null };
}
/** The app's price in credits for a request, from the same tables the app shows. */
export function creditsFor(v: VideoRequest, c: Catalogue, r: ReturnType<typeof route>): number {
  if (r.kind === "story") {
    const n = Number((v.sound === "real" ? c.storyPrices.credits_real : c.storyPrices.credits)[String(v.seconds)]);
    if (!(n > 0)) throw new ApiError(503, "price_unavailable", "Story ads cannot be priced right now. Nothing was charged.");
    return n;
  }
  const q = c.qualities.find((x) => x.id === v.quality);
  // a remake that follows the example closely sends it to the video engine too, which costs more (the app's "closer")
  const n = Number((r.format.id === "remake" ? q?.closer ?? q?.credits : q?.credits)?.[String(v.seconds)]);
  if (!(n > 0)) throw new ApiError(503, "price_unavailable", "That video cannot be priced right now. Nothing was charged.");
  return n;
}
/** Checks that need the catalogue: the pieces a format needs are there, and nothing is given that it cannot use. */
export function checkAgainst(v: VideoRequest, c: Catalogue, r: ReturnType<typeof route>): void {
  if (r.kind === "story") {
    if (v.character) throw bad("Story ads do not use a presenter. Leave character out, or choose a presenter format (GET /v1/product-videos/options).");
    if (v.example && "video_url" in v.example && /tiktok\.com/i.test(v.example.video_url) === false && !/\.(mp4|mov)(\?|$)/i.test(v.example.video_url)) throw bad("example.video_url must be a direct link to an MP4 or MOV file (or upload it and pass file_id)");
    return;
  }
  const f = r.format;
  if (v.pictures.length) throw bad("pictures are for story ads. A presenter video takes a character instead.");
  if (f.id === "custom" && (v.description ?? "").length < 8) throw bad("description is required for your own idea: say what the video should show");
  if (f.needs_source && !v.example) throw bad(`The "${f.id}" format remakes an example: pass example with a TikTok video link (video_url) or an uploaded video (file_id).`);
  if (f.uses_cast && !v.character) throw bad(`The "${f.id}" format needs a presenter: pass character (GET /v1/characters).`);
  if (f.hands && v.character) throw bad(`The "${f.id}" format shows hands only: leave character out.`);
  if (v.character && !UUID.test(v.character) && !c.cast.some((x) => x.id === v.character)) throw bad("Unknown character. GET /v1/characters lists them.", "unknown_character");
  if (v.character && UUID.test(v.character) && !c.own.some((x) => x.id === v.character)) throw bad("That character is not one of this account's. GET /v1/characters lists them.", "unknown_character");
}

// ---------------------------------------------------------------------------------------------------
// Products and files, through the Studio
// ---------------------------------------------------------------------------------------------------
const publicProduct = (p: any) => ({ id: p.asset_id, name: p.name ?? p.facts?.name ?? null, category: p.facts?.category ?? null, description: p.facts?.line ?? null, use: p.facts?.use ?? null, colour: p.facts?.colour ?? null, price: p.facts?.price ?? null, source_url: p.facts?.source_url ?? null, image_url: p.url ?? null, created_at: p.created_at ?? null });

/** A picture from a link, into the account's library. */
async function pictureFromLink(kit: ProductKit, user: string, url: string, name: string): Promise<string> {
  try { await kit.safeUrl(url); } catch { throw bad("That picture link is not an https address on the public internet"); }
  const r = await (kit.fetch ?? fetch)(url, { redirect: "manual", signal: AbortSignal.timeout(30_000), headers: { accept: "image/*" } }).catch(() => null);
  if (!r || !r.ok) throw bad("The picture at that link could not be downloaded. Link straight to a JPG, PNG or WebP file.", "image_unreadable");
  const type = String(r.headers.get("content-type") ?? "");
  if (!/^image\/(jpeg|png|webp)/i.test(type)) throw bad("That link is not a JPG, PNG or WebP picture.", "image_unreadable");
  const bytes = Buffer.from(await r.arrayBuffer());
  if (!bytes.length || bytes.length > IMAGE_MAX) throw bad("The picture must be under 15 MB.", "image_too_large");
  const store = kit.storeImage ?? (async (sb, u, b, n) => (await import("../studio-products.js")).storeImage(sb, u, b, n));
  return store(kit.sbFn(), user, bytes, name);
}
/** The product a request names: one already kept, or one brought in now. Returns the Studio's product. */
export async function ensureProduct(kit: ProductKit, call: StudioCall, user: string, ref: ProductRef): Promise<any> {
  if ("id" in ref) {
    const list = await call("GET", "/api/studio/products"); if (!ok(list)) throw refuse(list);
    const p = (list.json.products ?? []).find((x: any) => x.asset_id === ref.id);
    if (!p) throw new ApiError(404, "product_not_found", "There is no product by that id in this account.");
    return p;
  }
  if ("url" in ref) { const r = await call("POST", "/api/studio/products/import", { url: ref.url }, SLOW); if (!ok(r)) throw refuse(r); return r.json.product; }
  const asset = "file_id" in ref ? ref.file_id : await pictureFromLink(kit, user, ref.image_url, "Product");
  const r = await call("POST", "/api/studio/products", { asset_id: asset }, SLOW); if (!ok(r)) throw refuse(r);
  return r.json.product;
}

// ---------------------------------------------------------------------------------------------------
// The script, and the Studio request that films it
// ---------------------------------------------------------------------------------------------------
/** The example as the Studio wants it: a library video for a story to copy, a prepared source for a remake. */
async function exampleId(kit: ProductKit, call: StudioCall, user: string, v: VideoRequest, shop: boolean): Promise<string | null> {
  if (!v.example) return null;
  if ("file_id" in v.example) {
    if (shop) { const p = await call("POST", `/api/studio/tiktok-shop/reference/${v.example.file_id}/prepare`, {}, SLOW); if (!ok(p)) throw refuse(p); }
    return v.example.file_id;
  }
  const url = v.example.video_url;
  if (/^https:\/\/([a-z]+\.)?tiktok\.com\//i.test(url)) { const s = await call("POST", "/api/studio/tiktok-shop/source", { url }, SLOW); if (!ok(s)) throw refuse(s); return String(s.json.source?.id); }
  const imp = kit.importVideo ?? (async (sb, u, link) => { const m = await import("../studio-library.js"); return m.importFile(sb, { env: kit.env, log: kit.log }, u, link, null as any); });
  let id: string;
  try { id = (await imp(kit.sbFn(), user, url)).asset_id; } catch (e: any) { if (e?.code) throw bad("The example video at that link could not be fetched. Link straight to an MP4 or MOV file.", "example_unreadable"); throw e; }
  if (shop) { const p = await call("POST", `/api/studio/tiktok-shop/reference/${id}/prepare`, {}, SLOW); if (!ok(p)) throw refuse(p); }
  return id;
}
export type Planned = { product: any; kind: "story" | "shop"; format: string; template: string | null; example: string | null; seconds: number; script: any; credits_hint: number };
/** Product, example and script, ready to film. The script is the caller's if they sent one, else written now (free). */
export async function plan(kit: ProductKit, call: StudioCall, user: string, v: VideoRequest, kept: { product?: string; example?: string | null } = {}): Promise<Planned> {
  const c = await catalogue(call), r = route(v, c);
  checkAgainst(v, c, r);
  const product = await ensureProduct(kit, call, user, kept.product ? { id: kept.product } : v.product);
  const example = kept.example !== undefined ? kept.example : await exampleId(kit, call, user, v, r.kind === "shop");
  const credits = creditsFor(v, c, r);
  if (r.kind === "story") {
    let script = v.script;
    if (!script) {
      const p = await call("POST", "/api/studio/product-ads/plan", { product: product.asset_id, ...(r.template ? { template: r.template } : {}), ...(example ? { reference: example } : {}), pictures: v.pictures, seconds: v.seconds, notes: v.description ? v.description.slice(0, 400) : null }, SLOW);
      if (!ok(p)) throw refuse(p);
      script = (p.json.variants ?? [])[0];
      if (!script) throw new ApiError(502, "plan_empty", "The script came back empty. Try again. Nothing was charged.");
    }
    return { product, kind: "story", format: "story", template: r.template, example, seconds: v.seconds, script, credits_hint: credits };
  }
  const f = r.format;
  let script = v.script;
  if (!script) {
    const body = f.id === "custom"
      ? { product: product.asset_id, format: "custom", seconds: v.seconds, count: 1, people: v.character ? [v.character] : [], speech: true, brief: v.description }
      : { product: product.asset_id, format: f.id, seconds: v.seconds, count: 1, source: example, people: f.hands || !v.character ? [] : [v.character], notes: v.description ? v.description.slice(0, 400) : null, speech: !f.hands };
    const p = await call("POST", "/api/studio/tiktok-shop/plan", body, SLOW);
    if (!ok(p)) throw refuse(p);
    script = (p.json.variants ?? [])[0];
    if (!script) throw new ApiError(502, "plan_empty", "The script came back empty. Try again or say it another way. Nothing was charged.");
  }
  return { product, kind: "shop", format: f.id, template: f.id, example, seconds: v.seconds, script, credits_hint: credits };
}
/** The Studio's own request for the video, exactly as the app's pages build it (ProductAds.tsx, TikTokShop.tsx). */
export async function studioRequest(call: StudioCall, v: VideoRequest, p: Planned): Promise<Record<string, unknown>> {
  if (p.kind === "story") {
    const variant = p.script?.story ? { ...p.script, story: { ...p.script.story, sound: v.sound } } : p.script;
    return { tool: "instrument", asset_id: null, options: { shop: { product: p.product.asset_id, format: "story", ...(p.template ? { template: p.template } : {}), quality: "standard", seconds: p.seconds, variant, pictures: v.pictures, source: null, closer: false, cast: null, text: true, label: v.ai_label } } };
  }
  // the person in it: a presenter is copied into the account's library once; an own character is already a library picture
  const who: string | null = p.script?.who ?? v.character ?? null;
  let cast: string | null = null;
  if (who && p.format !== "pov") {
    if (UUID.test(who)) cast = who;
    else { const c = await call("POST", `/api/studio/tiktok-shop/cast/${encodeURIComponent(who)}`, {}); if (!ok(c)) throw refuse(c); cast = String(c.json.asset_id); }
  }
  const custom = p.format === "custom";
  return { tool: "instrument", asset_id: null, options: { shop: { product: p.product.asset_id, format: p.format, quality: v.quality, seconds: p.seconds, variant: p.script, source: custom ? null : p.example, closer: !custom && !!p.example, cast, text: v.on_screen_text, label: v.ai_label } } };
}

// ---------------------------------------------------------------------------------------------------
// The job's run: how the bridge turns a product-video job into a Studio job, and what it collects
// ---------------------------------------------------------------------------------------------------
/** A Studio refusal while preparing: final when it is the caller's input, tried again when it is our side. */
const stop = (e: any): never => { if (e instanceof ApiError && e.status < 500) throw new BridgeStop(/refus|nsfw|moderat/i.test(e.code) ? "refused" : "failed", e.code, e.message); throw e; };
export function productVideoAdapter(kit: ProductKit): Adapter {
  return {
    async prepare(c: Ctx) {
      const { sb, job, owner } = c, call = kit.studio(owner), v = job.request as VideoRequest & { _product?: string; _example?: string | null; _credits?: number };
      // what an earlier try already brought in is kept on the job, so a retry never imports twice
      const keep = async (patch: Record<string, unknown>) => { Object.assign(v, patch); const r = await sb.from("api_jobs").update({ request: v }).eq("id", job.id); if (r.error) throw r.error; };
      // each piece is kept the moment it exists: a script that fails to come must not make the next try read the product again
      let p: Planned;
      try {
        if (!v._product) await keep({ _product: (await ensureProduct(kit, call, owner, v.product)).asset_id });
        if (v._example === undefined) { const cat = await catalogue(call); await keep({ _example: await exampleId(kit, call, owner, v, route(v, cat).kind === "shop") }); }
        p = await plan(kit, call, owner, v, { product: v._product, example: v._example });
      } catch (e) { return stop(e); }
      let req: Record<string, unknown>;
      try { req = await studioRequest(call, v, p); } catch (e) { return stop(e); }
      const q = await call("POST", "/api/studio/quote", req, SLOW);
      if (!ok(q)) return stop(refuse(q));
      const credits = Number(q.json.credits ?? q.json.quote?.credits) || 0, options = q.json.options ?? q.json.quote?.options;
      if (!(credits > 0) || !isObj(options)) throw new Error("the Studio's quote came back without a price");
      await keep({ _credits: credits });
      return { tool: "instrument", asset_id: null, options };
    },
    async collect({ job, studio }) {
      const outs: any[] = Array.isArray(studio.outputs) ? studio.outputs : [];
      const files = outs.filter((o) => o && typeof o.key === "string" && (o.kind ?? "video") === "video").map((o) => ({ kind: "video" as const, seconds: Number(o.duration) || null, _bucket: "studio-outputs", _key: String(o.key), ...(o.poster_key ? { _poster_key: String(o.poster_key) } : {}) }));
      // charged what the Studio priced it at when it was handed over, in dollars; api_settle_job never lets that pass the hold
      const rate = await kit.usdPerCredit(), credits = Number(job.request?._credits) || 0;
      return { files: files as any, units: { video: files.length }, charge_micros: credits > 0 ? centsUp(credits, rate) : Number(job.reserved_micros) };
    },
  };
}

// ---------------------------------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------------------------------
/** What a caller may choose from: templates, presenters, lengths and today's prices (for /v1 and for the console). */
export async function productOptions(kit: ProductKit, userId: string) {
  const call = kit.studio(userId), c = await catalogue(call), rate = await kit.usdPerCredit();
  const price = (credits: Record<string, number> | undefined) => Object.fromEntries(Object.entries(credits ?? {}).map(([s, n]) => [s, usdText(centsUp(Number(n), rate))]));
  const person = (x: any, own: boolean) => ({ id: x.id, name: x.name ?? null, kind: own ? "own" : "presenter", description: x.line ?? null, gender: x.gender ?? null, age: x.age ?? null, good_for: x.niches ?? [], image_url: x.image ?? null, clip_url: x.clip ?? null });
  return {
    templates: [
      ...c.stories.map((t) => ({ id: t.id, kind: "story", name: t.name, description: t.line, good_for: t.best_for ?? [], example_video_url: `${DEMO_MEDIA}/product-ads/${t.id}.mp4`, needs_example: false, needs_character: false, takes_character: false, takes_pictures: true })),
      ...c.formats.map((f) => ({ id: f.id, kind: "presenter", name: f.title, description: f.detail ?? f.promise ?? null, good_for: [], example_video_url: null, needs_example: !!f.needs_source, needs_character: !!f.uses_cast, takes_character: !f.hands, takes_pictures: false })),
      { id: "custom", kind: "presenter", name: "Your own idea", description: "Describe the video you want. One video from your words.", good_for: [], example_video_url: null, needs_example: false, needs_character: false, takes_character: true, takes_pictures: false },
    ],
    characters: [...c.cast.map((x) => person(x, false)), ...c.own.map((x) => person(x, true))],
    seconds: SECONDS, default_seconds: 15,
    prices_usd: {
      story: { music: price(c.storyPrices.credits), real: price(c.storyPrices.credits_real) },
      presenter: Object.fromEntries(c.qualities.map((q) => [q.id, { name: q.title, description: q.line ?? null, per_length: price(q.credits), remaking_an_example: price(q.closer) }])),
    },
    limits: { description: 1500, pictures: 3, example_seconds: 60 },
    takes_live_jobs: kit.liveEndpoints().has(PRODUCT_VIDEO),
  };
  }

export function registerProductApi(app: Express, kit: ProductKit): void {
  const V1 = "/v1", { h, ctx, sbFn, rpc } = kit;
  const usd = async (credits: number) => centsUp(credits, await kit.usdPerCredit());
  const scope = (res: Response, s: "create" | "files") => { if (!ctx(res).key.scopes.includes(s)) throw new ApiError(403, "missing_scope", `This key lacks the "${s}" scope.`); };
  /** Steps that cost us money before any charge (reading a product, writing a script) need an account with funds. */
  const funded = async (res: Response) => {
    const { workspace, owner } = ctx(res); if (owner) return;
    const balance = Number(await rpc<number>(sbFn(), "api_balance", { p_workspace: workspace.id }));
    if (!(balance > 0)) throw new ApiError(402, "funds_required", "Add funds to this account's API balance first. Nothing was charged.");
  };
  const me = (res: Response) => { const { workspace } = ctx(res); return { user: workspace.owner_user_id as string, call: kit.studio(workspace.owner_user_id) }; };

  const options = (res: Response) => productOptions(kit, ctx(res).workspace.owner_user_id as string);
  app.get(`${V1}/product-videos/options`, h(async (_req, res) => { scope(res, "create"); res.json(await options(res)); }));
  app.get(`${V1}/characters`, h(async (_req, res) => { scope(res, "create"); res.json({ characters: (await options(res)).characters }); }));

  // an upload slot: the answer says where to PUT the bytes; /complete then marks the file ready
  app.post(`${V1}/files`, h(async (req, res) => {
    scope(res, "files");
    const { call } = me(res), b = req.body ?? {};
    const name = str(b.name, 160), size = Number(b.size), type = str(b.content_type, 80);
    if (!name || !(size > 0)) throw bad("name and size (in bytes) are required");
    const r = await call("POST", "/api/studio/assets/upload-url", { name, size, type }); if (!ok(r)) throw refuse(r);
    if (r.json.existing) return res.json({ file: { id: r.json.asset_id, status: "ready" }, upload: null, note: "This exact file is already in the account. Use its id." });
    const base = String(kit.env.SUPABASE_URL ?? "").replace(/\/+$/, "");
    res.status(201).json({ file: { id: r.json.asset_id, status: "uploading" }, upload: { method: "PUT", url: `${base}/storage/v1/object/upload/sign/${r.json.bucket}/${r.json.path}?token=${encodeURIComponent(r.json.token)}`, headers: { "content-type": type || "application/octet-stream" } }, next: `POST /v1/files/${r.json.asset_id}/complete` });
  }));
  app.post(`${V1}/files/:id/complete`, h(async (req, res) => {
    scope(res, "files");
    if (!UUID.test(req.params.id)) throw new ApiError(404, "file_not_found", "There is no file by that id.");
    const seconds = Number(req.body?.duration_seconds);
    const r = await me(res).call("POST", `/api/studio/assets/${req.params.id}/complete`, seconds > 0 ? { probe: { duration: seconds } } : {});
    if (!ok(r)) throw refuse(r);
    res.json({ file: { id: r.json.asset?.id ?? req.params.id, status: "ready", kind: r.json.asset?.kind ?? null, name: r.json.asset?.name ?? null } });
  }));

  app.post(`${V1}/products`, h(async (req, res) => {
    scope(res, "create"); await funded(res);
    const { user, call } = me(res);
    const p = await ensureProduct(kit, call, user, productRef(req.body));
    res.status(201).json({ product: publicProduct(p) });
  }));
  app.get(`${V1}/products`, h(async (_req, res) => {
    scope(res, "create");
    const r = await me(res).call("GET", "/api/studio/products"); if (!ok(r)) throw refuse(r);
    res.json({ products: (r.json.products ?? []).map(publicProduct) });
  }));

  // the script, to read before paying. Free; it brings the product in if it was given inline.
  app.post(`${V1}/product-videos/plan`, h(async (req, res) => {
    scope(res, "create"); await funded(res);
    const { user, call } = me(res), v = videoRequest(req.body);
    const p = await plan(kit, call, user, { ...v, script: null });
    res.json({ product: publicProduct(p.product), template: p.template, kind: p.kind === "story" ? "story" : "presenter", seconds: p.seconds, price_usd: usdText(await usd(p.credits_hint)), script: p.script,
      next: "POST /v1/product-videos with product.id, the same choices, and this script unchanged" });
  }));

  app.post(`${V1}/product-videos`, h(async (req, res) => {
    scope(res, "create");
    const { key, workspace } = ctx(res), sb = sbFn(), { call } = me(res);
    const v = videoRequest(req.body);
    const c = await catalogue(call), r = route(v, c);
    checkAgainst(v, c, r);
    const micros = await usd(creditsFor(v, c, r));
    let webhook: string | null = null;
    if (req.body?.webhook_url != null) { const raw = String(req.body.webhook_url); try { if (raw.length > 2000) throw new Error("long"); await kit.safeUrl(raw); webhook = new URL(raw).toString(); } catch { throw new ApiError(422, "invalid_webhook_url", "webhook_url must be an https address on the public internet, without a password."); } }
    const mode = key.mode as "live" | "test";
    if (mode === "live" && !kit.liveEndpoints().has(PRODUCT_VIDEO)) throw new ApiError(503, "endpoint_not_open", "Product videos do not take live jobs yet. A test key returns a sample result. Nothing was charged.");
    const made = await rpc<{ job: any; replayed: boolean }>(sb, "api_create_job", { p_workspace: workspace.id, p_key: key.id, p_mode: mode, p_endpoint: PRODUCT_VIDEO, p_request: v, p_quote_micros: micros,
      p_idempotency_key: idempotencyKey(req.header("idempotency-key")), p_request_hash: requestHash(PRODUCT_VIDEO, v, webhook), p_webhook_url: webhook });
    let job = made.job;
    (res.locals as any).jobId = job.id;
    if (made.replayed) { res.setHeader("Idempotent-Replayed", "true"); return res.status(200).json({ job: publicJob(job) }); }
    if (mode === "test") {
      await rpc(sb, "api_start_job", { p_job: job.id, p_studio_job: null });
      job = await rpc<any>(sb, "api_settle_job", { p_job: job.id, p_status: "done", p_charged_micros: 0, p_result: { sample: true, files: [{ kind: "video", seconds: v.seconds, sample: true, url: `${DEMO_MEDIA}/product-ads/${r.kind === "story" && r.template ? r.template : "home_cam"}.mp4` }] }, p_units: { video: 1 }, p_error_code: null, p_error_message: null });
    }
    kit.log(`[api] product video ${JSON.stringify({ workspace: workspace.id, job: job.id, mode, kind: r.kind, template: v.template, price_usd: usdText(micros) })}`);
    res.status(201).json({ job: publicJob(job) });
  }));
}
