// Clone8 Studio: Instruments. Every model on Higgsfield's platform API, offered as one generic tool so a new
// model is a row in the catalog, not a new page, runner and price table.
//
//   catalog   src/data/higgsfield-catalog.json, generated from docs.higgsfield.ai (the complete JSON schema of every
//             documented endpoint, 83 of them on Oct 29, 2026). Our own first-class tools (Recast, Swap, Styles,
//             Trends, Characters) sit on three of these and stay as they are; the rest are "instruments".
//   quote     the person's parameters are validated against the model's schema, media fields are mapped from their
//             library assets, and Higgsfield's own estimate endpoint prices the exact request in USD. Credits follow
//             the same margin rule as every other tool (studio-pricing.ts). A static list-price table backs the
//             estimate up; a model with neither cannot be quoted and says so.
//   run       one runner claims `instrument` jobs, signs the inputs, submits, polls, stores the video or images, and
//             charges what was reserved. Failures refund through studio_fail like every other tool.
import { recordCost, withCostRun } from "./studio-costs.js";
import { studioFail } from "./studio-fail.js";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SupabaseClient } from "@supabase/supabase-js";
import catalogJson from "./data/higgsfield-catalog.json";
import elevenJson from "./data/eleven-catalog.json";
import falJson from "./data/fal-catalog.json";
import { falCheck, falEnabled, falPoll, falRequest, falSubmit, FalSizeError } from "./studio-fal.js";
import { elevenEnabled, runElevenJob } from "./studio-eleven.js";
import { HF_BASE, accountRefusal, billedUsdOf, higgsfieldAuth, RecastError, makePoster, probeSeconds } from "./studio-recast.js";
import { toJpeg } from "./studio-characters.js";
import { reframe } from "./studios-frame.js";
import { creditValueFloor, creditsForCost, higgsfieldDiscount, isSeedanceEndpoint, marginForSecond, seedanceDiscount, MARGIN_TARGET, SEEDANCE_MARGIN, type PlanLike } from "./studio-pricing.js";
import { claimJob } from "./studio-leases.js";
import { presetChoices, withRecipe, type Preset } from "./studio-presets.js";
import { withLookRecipe } from "./studio-product-looks.js";
import { finishLookVideo } from "./studio-products.js";
import { checkShopSpeech, finishShopVideo } from "./studio-tiktok-shop.js";
import { finishStoryForJob, joinTakes, makeStoryRoom, storyCheck, withRoom } from "./studio-product-ads.js";
import { checkShopFaces } from "./studio-shop-reference.js";
import { addHookVoice, hookStillRecipe, restoreHookVoice, withHookRecipe } from "./studio-hooks.js";
import { runAdJob } from "./studio-ads.js";
import { runDramaJob } from "./studio-drama-run.js";
import { runShortsJob } from "./studio-shorts-run.js";
import { runCastJob } from "./studio-cartoon.js";
import { customerReason, engineReason, fitInputs, InputProblem, lengthProblem, lookAt, STILL_AS_VIDEO } from "./instrument-check.js";
import { runDramaJoinJob, runDramaSceneJob } from "./studio-drama-studio.js";
import { runClipHookJob } from "./studio-clip-hook.js";

export type InstrumentKind = "text_to_video" | "image_to_video" | "reference_to_video" | "video_edit" | "video_extend" | "motion_control" | "text_to_image" | "image_edit" | "text_to_audio" | "audio_edit" | "transcribe";
/** How an audio instrument is priced: per thousand characters of text, per minute of sound or clip, per generation, per hour. */
export type Pricing = { per: "kchars" | "minute" | "generation" | "hour"; usd: number };
export type MediaKind = "image" | "video" | "audio";
export type Instrument = {
  id: string; title: string; family: string; provider: string; kind: InstrumentKind; output: "video" | "image" | "audio" | "text";
  summary: string; notes: string[]; media_fields: Record<string, MediaKind>; required: string[]; schema: any; docs: string;
  /** audio instruments: the list price and what it is measured in; `minutes_from` says where the minutes come from */
  pricing?: Pricing; minutes_from?: "source" | "length";
  /** the vendor's path for this model when our public id differs (vendor-named ids get a clone8/ alias) */
  api_path?: string;
  /** a model added to the catalog but not yet run once: offered to admins only, until STUDIO_INSTRUMENTS_PREVIEW_OPEN=true
   *  (owner, Nov 25 2026: the new models show to the owner first) */
  preview?: boolean;
  /** when the model joined the catalog (YYYY-MM-DD): the home's Models tab marks recent ones New */
  added?: string;
  /** who serves it when it is not the main platform: "fal" = our second picture host (studio-fal.ts, Dec 4 2026) */
  host?: "fal";
};
type Catalog = { generated_at: string; source: string; models: Instrument[] };
/** What each kind does, for models whose scraped summary is unusable. */
const KIND_SUMMARY: Record<InstrumentKind, string> = {
  text_to_video: "Footage from a description alone.", image_to_video: "A picture starts moving; a last frame can end it where you want.",
  reference_to_video: "New footage built from pictures, clips and words together.", video_edit: "Change what is in a clip you already have, with words and reference pictures.",
  video_extend: "Make a clip run longer; the model continues the motion.", motion_control: "A picture performs the motion of a video.",
  text_to_image: "A picture from a description.", image_edit: "Edit a picture with words.", text_to_audio: "Sound from words: a voice over, an effect or music.",
  audio_edit: "The sound of a clip changes while the picture stays.", transcribe: "What is said in a clip, written down with timings.",
};
// The catalog was scraped from the vendor's docs. Nothing that names the vendor reaches a person or the assistant:
// vendor-named ids get a clone8/ alias (calls still go to the real path), scraped boilerplate summaries are replaced,
// developer notes and doc links are dropped, and a vendor maker reads as Clone8.
const VENDOR_PATH = /^higgsfield(?:-ai)?\//;
const VENDOR_TEXT = /higgsfiel|documentation index|llms\.txt|https?:\/\//i;
const DEV_NOTE = /higgsfiel|https?:\/\/|\b(GET|POST) \/|endpoint|integration|preset\\?_id|UUID/i;
// Model names are shown as they are (owner rule Dec 6 2026: "as long as it doesn't say Higgsfield, just the model's
// name"); before that the platform's own models were renamed Clone8 Director / Portrait / Film Still / Campaign. The
// platform itself is never named: its own models show no maker. Kept as a map for any future rename.
export const OWN_NAMES: Record<string, string> = {};
const ownTitle = (m: Instrument, name: string) => `${name}${m.title.includes(" — ") ? ` — ${m.title.split(" — ").slice(1).join(" — ")}` : ""}`;
export function cleanInstrument(m: Instrument): Instrument {
  const own = OWN_NAMES[m.family];
  return {
    ...m, ...(own ? { family: own, title: ownTitle(m, own) } : {}), id: VENDOR_PATH.test(m.id) ? m.id.replace(VENDOR_PATH, "clone8/") : m.id, api_path: m.api_path ?? m.id,
    provider: /higgsfield/i.test(m.provider) ? "" : m.provider, summary: !m.summary || VENDOR_TEXT.test(m.summary) ? KIND_SUMMARY[m.kind] : m.summary,
    notes: m.notes.filter((n) => !DEV_NOTE.test(n)), docs: "",
  };
}
/** The vendor's path for a model: what the HTTP calls and the list prices use. */
export const apiPath = (m: Instrument) => m.api_path ?? m.id;
const RAW_CATALOG = catalogJson as unknown as Catalog;
const CATALOG: Catalog = { ...RAW_CATALOG, models: RAW_CATALOG.models.map(cleanInstrument) };
const ELEVEN = elevenJson as unknown as Catalog;
const FAL = falJson as unknown as Catalog;

/** Endpoints our first-class tools already own; they are not offered twice. */
/** Kept for old jobs but not offered: the supplier's ad maker duplicates our own Products and Ads Studio (Nov 28 2026). */
export const NOT_OFFERED = new Set(["higgsfield/ads-studio/v1.0"]);
export const FIRST_CLASS = new Set(["higgsfield/genjutsu/motion-transfer/v1.0", "higgsfield/genjutsu/object-swap/v1.0", "higgsfield/genjutsu/restyle/v1.0"]);
/** Audio references need an asset kind the library does not keep yet; those fields are hidden until it does. */
const UNSUPPORTED_MEDIA: MediaKind[] = ["audio"];

export const KIND_LABEL: Record<InstrumentKind, string> = {
  text_to_video: "Video from words", image_to_video: "Video from a picture", reference_to_video: "Video from references", video_edit: "Edit a video",
  video_extend: "Extend a video", motion_control: "Motion onto a picture", text_to_image: "Picture from words", image_edit: "Edit a picture",
  text_to_audio: "Sound from words", audio_edit: "Change the sound of a clip", transcribe: "Words from a clip",
};

/** Every instrument we know, whatever the keys: the video models and the audio ones. */
export function allInstruments(): Instrument[] {
  return [...CATALOG.models.filter((m) => !FIRST_CLASS.has(apiPath(m))), ...ELEVEN.models, ...FAL.models];
}
/** The instruments on offer: the video models need HIGGSFIELD_API_KEY, the audio ones ELEVENLABS_API_KEY, all behind
 *  STUDIO_INSTRUMENTS_ENABLED=true, narrowed by an allow list or a hidden list. STUDIO_INSTRUMENTS_ADMIN_ONLY (ids or
 *  api paths, Dec 4 2026) lists models only an admin sees and can run (`opts.preview` = an admin asked), even while
 *  STUDIO_INSTRUMENTS_PREVIEW_OPEN opens the other previews to everyone: a model is proven on the owner's account
 *  (Clone8 Halo, refused by the supplier key on Nov 26) before customers get it. */
export function instrumentsEnabled(env: Record<string, string | undefined> = process.env, opts: { preview?: boolean } = {}): Instrument[] {
  if (env.STUDIO_INSTRUMENTS_ENABLED !== "true") return [];
  const allow = split(env.STUDIO_INSTRUMENTS_ALLOW), hide = new Set(split(env.STUDIO_INSTRUMENTS_HIDDEN)), adminOnly = new Set(split(env.STUDIO_INSTRUMENTS_ADMIN_ONLY));
  const previews = opts.preview || env.STUDIO_INSTRUMENTS_PREVIEW_OPEN === "true";
  return allInstruments().filter((m) => (m.provider === "elevenlabs" ? elevenEnabled(env) : m.host === "fal" ? falEnabled(env) : !!env.HIGGSFIELD_API_KEY) && (!m.preview || previews) && (!allow.length || allow.includes(m.id) || allow.includes(apiPath(m))) && !hide.has(m.id) && !hide.has(apiPath(m)) && !NOT_OFFERED.has(apiPath(m))
    && (opts.preview === true || (!adminOnly.has(m.id) && !adminOnly.has(apiPath(m)))));
}
const split = (s?: string) => String(s ?? "").split(",").map((x) => x.trim()).filter(Boolean);
export const instrumentById = (id: unknown, env?: Record<string, string | undefined>, opts: { preview?: boolean } = {}): Instrument | null => instrumentsEnabled(env, opts).find((m) => m.id === id || apiPath(m) === id) ?? null;

// ---------------------------------------------------------------------------------------------------
// Parameters: a small JSON-schema check, enough for what the catalog uses (types, enums, ranges, arrays).
// Media fields are not parameters: the person names library assets and the runner signs them into URLs.
// ---------------------------------------------------------------------------------------------------
export class InstrumentError extends Error { constructor(public code: string, message = code, public status = 400) { super(message); } }
export const MAX_PROMPT = 2000;

export function validateParams(inst: Instrument, raw: any): Record<string, any> {
  const props: Record<string, any> = inst.schema?.properties ?? {};
  const input = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const out: Record<string, any> = {};
  for (const [name, def] of Object.entries(props)) {
    if (inst.media_fields[name]) continue;
    const v = input[name];
    if (v === undefined || v === null || v === "") continue;
    out[name] = checkValue(name, def, v);
  }
  for (const name of inst.required) {
    if (inst.media_fields[name]) continue;
    if (out[name] === undefined) throw new InstrumentError("param_required", `${name} is required`);
  }
  // the settings it does have are named, so a caller (the chat) can correct the name instead of giving up on the setting
  for (const name of Object.keys(input)) if (!(name in props)) throw new InstrumentError("param_unknown", `${name} is not a setting of this model; its settings are: ${Object.keys(props).filter((n) => !inst.media_fields[n]).join(", ") || "none"}`);
  return out;
}
function checkValue(name: string, def: any, v: any): any {
  const types = ([] as string[]).concat(def.type ?? (def.enum ? typeof def.enum[0] : "string"));
  if (def.enum) { if (!def.enum.includes(v)) throw new InstrumentError("param_invalid", `${name} must be one of ${def.enum.join(", ")}`); return v; }
  if (types.includes("boolean")) { if (typeof v === "boolean") return v; if (v === "true" || v === "false") return v === "true"; throw new InstrumentError("param_invalid", `${name} must be true or false`); }
  if (types.includes("integer") || types.includes("number")) {
    const n = Number(v);
    if (!Number.isFinite(n)) throw new InstrumentError("param_invalid", `${name} must be a number`);
    if (types.includes("integer") && !types.includes("number") && !Number.isInteger(n)) throw new InstrumentError("param_invalid", `${name} must be a whole number`);
    if (def.minimum != null && n < def.minimum) throw new InstrumentError("param_invalid", `${name} must be at least ${def.minimum}`);
    if (def.maximum != null && n > def.maximum) throw new InstrumentError("param_invalid", `${name} must be at most ${def.maximum}`);
    return n;
  }
  if (types.includes("array")) {
    if (!Array.isArray(v)) throw new InstrumentError("param_invalid", `${name} must be a list`);
    if (def.minItems != null && v.length < def.minItems) throw new InstrumentError("param_invalid", `${name} needs at least ${def.minItems}`);
    if (def.maxItems != null && v.length > def.maxItems) throw new InstrumentError("param_invalid", `${name} takes at most ${def.maxItems}`);
    return v.map((x, i) => checkValue(`${name}[${i}]`, def.items ?? { type: "string" }, x));
  }
  if (types.includes("object")) { if (!v || typeof v !== "object" || Array.isArray(v)) throw new InstrumentError("param_invalid", `${name} must be an object`); return v; }
  // string
  const s = String(v);
  const max = Math.min(def.maxLength ?? MAX_PROMPT, MAX_PROMPT);
  if (def.minLength != null && s.length < def.minLength) throw new InstrumentError("param_invalid", `${name} is too short`);
  if (s.length > max) throw new InstrumentError("param_invalid", `${name} is longer than ${max} characters`);
  return s;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Which library assets fill which media fields: { image_url: "<asset id>", image_urls: ["<id>", …] }. */
export function validateInputs(inst: Instrument, raw: any): Record<string, string | string[]> {
  const input = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const out: Record<string, string | string[]> = {};
  for (const [name, kind] of Object.entries(inst.media_fields)) {
    if (UNSUPPORTED_MEDIA.includes(kind)) continue;
    const def = inst.schema?.properties?.[name] ?? {};
    const v = input[name];
    if (v === undefined || v === null || (Array.isArray(v) && !v.length) || v === "") continue;
    if (def.type === "array" || /s$/.test(name)) {
      const ids = ([] as any[]).concat(v).map(String);
      if (!ids.every((id) => UUID_RE.test(id))) throw new InstrumentError("input_invalid", `${name} must name files from your library`);
      if (def.maxItems != null && ids.length > def.maxItems) throw new InstrumentError("input_invalid", `${name} takes at most ${def.maxItems} files`);
      out[name] = ids;
    } else {
      if (Array.isArray(v) || !UUID_RE.test(String(v))) throw new InstrumentError("input_invalid", `${name} must name a file from your library`);
      out[name] = String(v);
    }
  }
  for (const name of inst.required) if (inst.media_fields[name] && !UNSUPPORTED_MEDIA.includes(inst.media_fields[name]) && out[name] === undefined) throw new InstrumentError("input_required", `${name} is required`);
  for (const name of Object.keys(input)) if (!inst.media_fields[name]) throw new InstrumentError("input_unknown", `${name} is not a media field of this model`);
  return out;
}
/** Every asset id an instrument job refers to, in order. */
export const inputAssetIds = (inputs: Record<string, string | string[]>): string[] => [...new Set(Object.values(inputs).flatMap((v) => ([] as string[]).concat(v)))];

// ---------------------------------------------------------------------------------------------------
// Price. Higgsfield's estimate endpoint answers in USD for the exact request; our credits follow from the
// margin rule. The table below is the published list price (open.higgsfield.ai, Oct 29, 2026) for when the
// estimate is unavailable; a family absent from both cannot be quoted.
// ---------------------------------------------------------------------------------------------------
/** `by_resolution`: what a second costs at each output size; `usd` is used when the size is not one of them. */
export type UnitPrice = { per: "second" | "image"; usd: number; by_resolution?: Partial<Record<string, number>>; by_mode?: Partial<Record<string, number>>;
  /** the per-second rate by size when a video is among the references (Seedance reference-to-video) */
  with_video?: Partial<Record<string, number>> };
// Seedance bills by output size. Seedance 2.5 at 720p (its default) lists at $0.4622 a second and 1080p at $1.137
// (open.higgsfield.ai, Oct 30 2026; our Oct 30 bills match); the $0.206 "from" price undercharged every 720p run by more
// than half. Video edit / reference: 480p from the pricing page; text/image-to-video 480p from the page, 720p and 1080p
// taken at the edit rates (unmeasured, on the safe side). Seedance 2.0: the page's 480p, scaled like 2.5 (estimates).
// Seedance bills by output size, at the provider's standard self-serve rates (read from its estimate route with our key,
// Nov 30 2026; the route answers Seedance with this rate card, not a number). A reference run with a video among its
// references bills the higher "with video input" rate. Before Nov 30 this table held the Oct 30 rates ($0.463/s for 2.5
// at 720p, $0.314 for 2.0 reference), 1.75-1.8x what the provider now charges.
const SEEDANCE_25_EDIT = { "480p": 0.1387, "720p": 0.3264, "1080p": 0.7858 }, SEEDANCE_25_GEN = { "480p": 0.1177, "720p": 0.2647, "1080p": 0.6518 };
const SEEDANCE_20_VIDEO = { "480p": 0.0991, "720p": 0.2128, "1080p": 0.5183, "4k": 1.0669 }, SEEDANCE_20_GEN = { "480p": 0.0804, "720p": 0.1735, "1080p": 0.4293, "4k": 0.8907 };
export const LIST_PRICES: Record<string, UnitPrice> = {
  "bytedance/seedance-2.5": { per: "second", usd: 0.3264, by_resolution: SEEDANCE_25_GEN },
  "bytedance/seedance-2.5/video-edit": { per: "second", usd: 0.3264, by_resolution: SEEDANCE_25_EDIT }, "bytedance/seedance-2.5/video-extend": { per: "second", usd: 0.3264, by_resolution: SEEDANCE_25_EDIT },
  "bytedance/seedance-2.5/reference-to-video": { per: "second", usd: 0.3264, by_resolution: SEEDANCE_25_GEN, with_video: SEEDANCE_25_EDIT },
  "bytedance/seedance-2.0": { per: "second", usd: 0.2128, by_resolution: SEEDANCE_20_GEN }, "bytedance/seedance-2.0/reference-to-video": { per: "second", usd: 0.2128, by_resolution: SEEDANCE_20_GEN, with_video: SEEDANCE_20_VIDEO },
  "minimax/h3": { per: "second", usd: 0.13 }, "alibaba/wan-3.0-prime": { per: "second", usd: 0.068 }, "alibaba/wan-3.0": { per: "second", usd: 0.05 },
  "higgsfield/cinema-studio": { per: "second", usd: 0.206 }, "kling-video/v3.0": { per: "second", usd: 0.084 }, "kling-video/v3.0-turbo": { per: "second", usd: 0.084 },
  // Kling video edit (O3: a 3 to 15.5 s source; Omni: 3 to 10 s). Provisional, Nov 2 2026: the platform refuses to
  // estimate these, and the app's credit prices put std at a fifth of Genjutsu ($0.681/s) and pro at a quarter; set on
  // the high side of that until the console's price is read. By mode, not resolution.
  "kling-video/o3/video-edit": { per: "second", usd: 0.18, by_mode: { std: 0.14, pro: 0.18, "4k": 0.36 } },
  "kling-video/omni/video-edit": { per: "second", usd: 0.18, by_mode: { std: 0.14, pro: 0.18 } },
  "lightricks/ltx-2.5/image-to-video/fast": { per: "second", usd: 0.09 }, "lightricks/ltx-2.5/text-to-video/fast": { per: "second", usd: 0.09 },
  "lightricks/ltx-2.5/image-to-video/pro": { per: "second", usd: 0.12 }, "lightricks/ltx-2.5/text-to-video/pro": { per: "second", usd: 0.12 },
  "xai/grok-imagine-video": { per: "second", usd: 0.08 }, "wan/v2.7": { per: "second", usd: 0.1 },
  "xai/grok-imagine-image-2.0": { per: "image", usd: 0.04 }, "marketing-studio/image": { per: "image", usd: 0.016 }, "higgsfield/ads-studio": { per: "image", usd: 0.084 },
  "higgsfield-ai/soul/standard": { per: "image", usd: 0.094 }, "higgsfield-ai/soul/v2/standard": { per: "image", usd: 0.094 }, "higgsfield-ai/soul/cinema": { per: "image", usd: 0.094 },
  "ideogram/v4.0": { per: "image", usd: 0.03 }, "recraft/v4.1": { per: "image", usd: 0.035 }, "alibaba/qwen-image-3": { per: "image", usd: 0.04 }, "z-image/turbo": { per: "image", usd: 0.015 },
  // Added Nov 25 2026 from the platform's published self-serve rates (open.higgsfield.ai model pages). Modes that take a
  // clip are billed on output plus input seconds; the table assumes an input as long as the output (the high side).
  "kling-video/v4.0": { per: "second", usd: 0.1879, by_resolution: { "720p": 0.1257, "1080p": 0.1879, "4k": 0.549 } },
  "kling-video/v4.0/reference-to-video": { per: "second", usd: 0.2336, by_resolution: { "720p": 0.1544, "1080p": 0.2336, "4k": 0.658 } },
  "kling-video/v4.0/video-edit": { per: "second", usd: 0.2336, by_resolution: { "720p": 0.1544, "1080p": 0.2336, "4k": 0.658 } },
  "kling-video/v4.0-flash": { per: "second", usd: 0.094 }, "kling-video/v4.0-flash/reference-to-video": { per: "second", usd: 0.126 }, "kling-video/v4.0-flash/video-edit": { per: "second", usd: 0.126 },
  "kling-image/v4.0": { per: "image", usd: 0.063, by_resolution: { "2k": 0.063, "4k": 0.094, "8k": 0.157 } },
  "sand/magi-2": { per: "second", usd: 0.08 },
  // Dec 4 2026 (Clone's Character mode refused "price_unavailable": the platform gives no estimate for these and the
  // table had none): published self-serve rates, dash.higgsfield.ai pricing, read Dec 4. Motion control bills the
  // driving video's seconds.
  "kling-video/v3/motion-control/std": { per: "second", usd: 0.092 }, "kling-video/v3/motion-control/pro": { per: "second", usd: 0.1189 },
  "kling-video/motion-control/std": { per: "second", usd: 0.0523 }, "kling-video/motion-control/pro": { per: "second", usd: 0.0779 },
  "kling-video/v2.5-turbo/standard": { per: "second", usd: 0.0315 }, "kling-video/v2.5-turbo/pro": { per: "second", usd: 0.0525 },
  // Seedream 5.5 on the second picture host (studio-fal.ts): by size, per picture (host model page, Dec 4 2026)
  "bytedance/seedream/v5.5": { per: "image", usd: 0.0525, by_resolution: { "1k": 0.03, "1.5k": 0.03, "2k": 0.0525, "4k": 0.1185 } },
  // Dec 6 2026, the second host's model pages (docs/model-launches/PLAN.md): Nano Banana Pro $0.15 a picture (4K
  // twice); GPT Image 2.6 is metered by tokens, so the table holds a safe per-picture figure by quality until the first
  // runs are measured; Veo 3.1 with sound per second ($0.15 Fast at 720p/1080p, $0.35 at 4K; Lite $0.05 at 720p, $0.08
  // at 1080p); Gemini Omni Flash 1.2 per second by size (sound included) plus a few input tokens.
  "fal-ai/nano-banana-pro": { per: "image", usd: 0.15, by_resolution: { "1K": 0.15, "2K": 0.15, "4K": 0.30 } },
  "openai/gpt-image-2.6": { per: "image", usd: 0.2, by_mode: { low: 0.03, medium: 0.08, high: 0.2 } },
  "fal-ai/veo3.1/fast": { per: "second", usd: 0.15, by_resolution: { "720p": 0.15, "1080p": 0.15, "4k": 0.35 } },
  "fal-ai/veo3.1/lite": { per: "second", usd: 0.05, by_resolution: { "720p": 0.05, "1080p": 0.08 } },
  "google/gemini-omni-flash/v1.2": { per: "second", usd: 0.085, by_resolution: { "360p": 0.03, "720p": 0.085, "1080p": 0.126, "4k": 0.25 } },
  "bytedance/seedream/v5.0/pro": { per: "image", usd: 0.108, by_resolution: { "1k": 0.054, "1.5k": 0.054, "2k": 0.108 } },
  "minimax/h3-highspeed": { per: "second", usd: 0.06, by_resolution: { "480P": 0.04, "768P": 0.06 } },
  "minimax/h3-highspeed/reference-to-video": { per: "second", usd: 0.12, by_resolution: { "480P": 0.08, "768P": 0.12 } },
  "minimax/h3-lite": { per: "second", usd: 0.04, by_resolution: { "480P": 0.025, "768P": 0.04 } },
  "minimax/h3-lite/reference-to-video": { per: "second", usd: 0.08, by_resolution: { "480P": 0.05, "768P": 0.08 } },
};
export function listPrice(id: string): UnitPrice | null {
  const key = Object.keys(LIST_PRICES).filter((k) => id === k || id.startsWith(k + "/")).sort((a, b) => b.length - a.length)[0];
  return key ? LIST_PRICES[key] : null;
}
/** Units a request will be billed for by the table: seconds asked for (or the source's), or images. */
export function tableUnits(inst: Instrument, params: Record<string, any>, sourceSeconds: number | null): number {
  if (inst.pricing) {
    const p = inst.pricing;
    if (p.per === "kchars") return Math.max(0.1, Math.round((String(params.text ?? params.prompt ?? "").length / 1000) * 100) / 100);
    if (p.per === "generation") return 1;
    const seconds = inst.minutes_from === "length" ? Number(params.length_seconds ?? 30) : Number(sourceSeconds ?? 0);
    if (p.per === "hour") return Math.max(1 / 60, Math.round((seconds / 3600) * 1000) / 1000);
    return Math.max(0.1, Math.round((seconds / 60) * 100) / 100);
  }
  if (inst.output === "image") return Math.max(1, Math.floor(Number(params.batch_size ?? params.num_images ?? 1)) || 1);
  const asked = Number(params.duration);
  if (Number.isFinite(asked) && asked > 0) return Math.ceil(asked);
  if (sourceSeconds && sourceSeconds > 0) return Math.ceil(sourceSeconds + 0.1);
  const d = inst.schema?.properties?.duration?.default;
  return Number.isFinite(Number(d)) && Number(d) > 0 ? Math.ceil(Number(d)) : 5;
}
export function tableUsd(inst: Instrument, params: Record<string, any>, sourceSeconds: number | null, opts: { videoInput?: boolean } = {}): number | null {
  if (inst.pricing) return inst.pricing.usd * tableUnits(inst, params, sourceSeconds);
  const p = listPrice(apiPath(inst));
  if (!p) return null;
  const size = String(params.resolution ?? inst.schema?.properties?.resolution?.default ?? "");
  const mode = String(params.mode ?? params.quality ?? inst.schema?.properties?.mode?.default ?? inst.schema?.properties?.quality?.default ?? "");
  const rate = (opts.videoInput ? p.with_video?.[size] : undefined) ?? p.by_mode?.[mode] ?? p.by_resolution?.[size] ?? p.usd;
  return rate * tableUnits(inst, params, sourceSeconds);
}
/** What a unit is called on a card: "a second", "an image", "a minute", "1,000 characters", "a sound", "an hour". */
export function unitLabel(inst: Instrument): string {
  if (inst.pricing) return ({ kchars: "1,000 characters", minute: "a minute", generation: "a sound", hour: "an hour" } as Record<string, string>)[inst.pricing.per];
  return inst.output === "image" ? "an image" : "a second";
}

export type InstrumentDeps = { fetch?: typeof fetch; env?: Record<string, string | undefined>; log?: (line: string) => void; sleep?: (ms: number) => Promise<void>; now?: () => number;
  toJpeg?: (bytes: Buffer) => Promise<Buffer>; poster?: (video: string, target: string) => Promise<void>; probeSeconds?: (path: string) => Promise<number>;
  /** a product look's finishing step (sound + product check); tests replace it */
  finishLook?: (sb: any, deps: any, job: any, file: string, seconds: number) => Promise<{ ok: boolean | null; problem?: string | null; sound?: boolean }>;
  hookVoice?: (sb: any, deps: any, job: any, body: Record<string, any>) => Promise<void>;
  finishShop?: (deps: any, job: any, file: string, seconds: number) => Promise<boolean>;
  joinTakes?: (problem: string, main: string) => Promise<void>;
  storyRoom?: (sb: any, deps: any, job: any, renew: (p: Record<string, any>) => Promise<void>) => Promise<string | null>;
  finishStory?: (sb: any, deps: any, job: any, file: string, seconds: number) => Promise<{ seconds: number; shots?: Array<{ plan: number; product: string }> } | null>;
  shopSpeech?: (deps: any, job: any, file: string, seconds: number) => Promise<{ ok: boolean; heard: string; fixed?: string | null } | null>;
  shopFaces?: (deps: any, videoUrl: string, userId: string) => Promise<{ ok: boolean; inset: boolean; problem: string } | null>;
  restoreVoice?: (sb: any, deps: any, job: any, file: string) => Promise<unknown>;
  holdTo?: (file: string, seconds: number, target: number) => Promise<void>;
  reframe?: (take: string, box: any, frame: string | null, seconds: number) => Promise<void>;
  trimTo?: (file: string, seconds: number) => Promise<void>;
  /** what a file really is (instrument-check.ts); tests replace it */ lookAt?: typeof lookAt };

/** Cut a take to its first `seconds`, in place. */
export async function trimTo(file: string, seconds: number): Promise<void> {
  const { spawn } = await import("node:child_process");
  const out = `${file}.trim.mp4`;
  await new Promise<void>((resolve, reject) => {
    const p = spawn(process.env.FFMPEG_PATH || "ffmpeg", ["-v", "error", "-nostdin", "-y", "-i", file, "-t", seconds.toFixed(3), "-an", "-c:v", "libx264", "-preset", "veryfast", "-crf", "17", "-movflags", "+faststart", out], { stdio: ["ignore", "ignore", "pipe"] });
    let err = ""; p.stderr.on("data", (d) => { err += d; });
    p.on("close", (c) => (c === 0 ? resolve() : reject(new Error(`trim ${c}: ${err.slice(0, 200)}`))));
  });
  await writeFile(file, await readFile(out)); await rm(out, { force: true });
}

/** A take that came back a hair short of its range: hold its last frame to the range's length, in place. Never stretched:
 *  the engines give back real-speed motion, and a stretch slowed the person and broke lip sync (Move camera r 0.85 ->
 *  0.20, Dec 3 2026). */
export async function holdTo(file: string, seconds: number, target: number): Promise<void> {
  const { spawn } = await import("node:child_process");
  const out = `${file}.hold.mp4`;
  await new Promise<void>((resolve, reject) => {
    const p = spawn(process.env.FFMPEG_PATH || "ffmpeg", ["-v", "error", "-nostdin", "-y", "-i", file, "-vf", `tpad=stop_mode=clone:stop_duration=${(target - seconds + 0.1).toFixed(3)},format=yuv420p`, "-t", target.toFixed(3), "-an", "-c:v", "libx264", "-preset", "veryfast", "-crf", "17", "-movflags", "+faststart", out], { stdio: ["ignore", "ignore", "pipe"] });
    let err = ""; p.stderr.on("data", (d) => { err += d; });
    const t = setTimeout(() => p.kill("SIGKILL"), 120_000);
    p.on("close", (c) => { clearTimeout(t); c === 0 ? resolve() : reject(new Error(`hold ${c}: ${err.slice(0, 200)}`)); });
  });
  await writeFile(file, await readFile(out)); await rm(out, { force: true });
}

/** One platform API call (shared with Kage, which renders its shots on the same models): the status and parsed body. */
export async function hf(deps: InstrumentDeps, path: string, init: RequestInit & { idempotency?: string } = {}): Promise<{ status: number; body: any }> {
  const key = deps.env?.HIGGSFIELD_API_KEY ?? process.env.HIGGSFIELD_API_KEY;
  if (!key) throw new RecastError("recast_not_configured");
  const headers: Record<string, string> = { authorization: higgsfieldAuth(key), "content-type": "application/json", accept: "application/json" };
  if (init.idempotency) headers["idempotency-key"] = init.idempotency;
  const r = await (deps.fetch ?? fetch)(path.startsWith("http") ? path : `${HF_BASE}${path}`, { ...init, headers, signal: AbortSignal.timeout(60_000) });
  const text = await r.text();
  let body: any = null; try { body = text ? JSON.parse(text) : null; } catch { body = { raw: text.slice(0, 300) }; }
  const ours = accountRefusal(r.status, body); if (ours) throw ours;
  if (r.status === 429 || r.status >= 500) throw new RecastError("recast_unavailable", `Higgsfield ${r.status}`, true);
  return { status: r.status, body };
}

/** USD for this exact request from Higgsfield's estimate endpoint, or null when it has no answer. Never throws for a 4xx. */
export async function estimateUsd(deps: InstrumentDeps, endpoint: string, body: Record<string, any>): Promise<number | null> {
  try {
    const r = await hf(deps, `/estimate/${endpoint}`, { method: "POST", body: JSON.stringify(body) });
    if (r.status !== 200) { deps.log?.(`[instrument] estimate refused ${JSON.stringify({ endpoint, status: r.status, body: JSON.stringify(r.body ?? null).slice(0, 200) })}`); return null; }
    const usd = Number(r.body?.usd ?? r.body?.cost?.usd);
    return Number.isFinite(usd) && usd >= 0 ? usd : null;
  } catch (e) { if (e instanceof RecastError && (e.code === "recast_auth" || e.code === "recast_balance" || e.code === "recast_not_configured")) throw e; return null; }
}

/** The discount we get on a model's list price: none on ElevenLabs (its own account, list prices), Seedance's own
 *  (it is billed at list on the platform), the platform's discount on everything else. */
export function instrumentDiscount(inst: Pick<Instrument, "provider" | "id"> & { api_path?: string } | null | undefined, env: Record<string, string | undefined> = process.env): number {
  if (!inst) return higgsfieldDiscount(env);
  if (inst.provider === "elevenlabs" || String(inst.id).startsWith("audio/") || (inst as any).host === "fal") return 0;
  if (/^bytedance\/seedance/.test(String(inst.api_path ?? inst.id))) return seedanceDiscount(env);
  return higgsfieldDiscount(env);
}
/** Credits for a cost, by the margin rule at the cheapest plan's credit value. Video sold by the second takes the premium
 *  margin when it is expensive (30 s would reach $10 at the standard margin); pictures and sound keep the standard one. */
export function instrumentCredits(usd: number, plans: PlanLike[], env: Record<string, string | undefined> = process.env, opts: { inst?: (Pick<Instrument, "provider" | "id" | "output"> & { api_path?: string }) | null; seconds?: number | null } = {}): number {
  const floor = creditValueFloor(plans);
  // list price: a discount we get is our margin, not the person's (instrumentDiscount is for the economics sheet only)
  const cost = usd;
  const perSecond = opts.inst?.output === "video" && opts.seconds && opts.seconds > 0 ? cost / opts.seconds : null;
  const seedance = isSeedanceEndpoint(opts.inst?.api_path ?? opts.inst?.id);
  return Math.max(1, creditsForCost(cost, floor, perSecond != null ? (seedance ? SEEDANCE_MARGIN : marginForSecond(perSecond, plans)) : MARGIN_TARGET));
}

export type InstrumentQuote = { tool: "instrument"; credits: number; options: { endpoint: string; params: Record<string, any>; inputs: Record<string, string | string[]>; usd: number; cost_usd?: number | null; priced_by: "estimate" | "table"; units: number; output: "video" | "image" | "audio" | "text"; /** a preset run: its id (the runner adds its recipe) and its name */ preset?: string; preset_title?: string }; summary: string };

/** Validate, price and describe one instrument request. `signInputs` turns the person's assets into URLs for the estimate. */
/** A preset's starting price, before any upload (UI audit round 8, Nov 29 2026: the preset page showed no price until a
 *  photo was added, while a model page says "from N credits"). It is the list table for the preset's recipe at the
 *  default choices; a real quote never goes under the list table (see quoteInstrument), so this is a true "from".
 *  Null when the model has no table price (it is then shown after the photo, as before). */
export function presetFromCredits(p: Preset, plans: PlanLike[], env: Record<string, string | undefined> = process.env, opts: { preview?: boolean } = {}): number | null {
  try {
    const inst = instrumentById(p.endpoint, env, opts);
    if (!inst) return null;
    // the words on a text preset do not change its price: priced with the field's own example
    const params = validateParams(inst, withRecipe(p.id, presetChoices(p, p.text ? { text: p.text.placeholder } : {})));
    const usd = tableUsd(inst, params, null);
    if (usd == null) return null;
    return instrumentCredits(usd, plans, env, { inst, seconds: inst.output === "video" && !inst.pricing ? tableUnits(inst, params, null) : null });
  } catch { return null; }
}

export async function quoteInstrument(deps: InstrumentDeps, plans: PlanLike[], raw: any, resolveAssets: (ids: string[]) => Promise<Map<string, { url: string; kind: string; seconds: number | null }>>, opts: { preview?: boolean } = {}): Promise<InstrumentQuote> {
  const env = deps.env ?? process.env;
  const inst = instrumentById(raw?.endpoint, env, opts);
  if (!inst) throw new InstrumentError("instrument_unknown", "That model is not offered", 404);
  const params = validateParams(inst, raw?.params);
  const inputs = validateInputs(inst, raw?.inputs);
  const ids = inputAssetIds(inputs);
  const assets = ids.length ? await resolveAssets(ids) : new Map();
  for (const [field, kind] of Object.entries(inst.media_fields)) {
    for (const id of ([] as string[]).concat(inputs[field] ?? [])) {
      const a = assets.get(id);
      if (!a) throw new InstrumentError("input_missing", `A file for ${field} is not in your library`, 404);
      if (a.kind !== kind) throw new InstrumentError("input_kind", `${field} needs ${kind === "image" ? "a picture" : "a video"}`);
    }
  }
  // a file the model is certain to refuse is said now, before anything is taken (instrument-check.ts, Dec 27 2026)
  let trim: number | null = null;
  for (const [field, kind] of Object.entries(inst.media_fields)) if (kind === "video") for (const id of ([] as string[]).concat(inputs[field] ?? [])) {
    const a = assets.get(id)!;
    if (a.seconds == null) { const m = await (deps.lookAt ?? lookAt)(a.url).catch(() => null); if (m?.still) throw new InstrumentError("input_kind", STILL_AS_VIDEO); if (m && m.seconds > 0) a.seconds = m.seconds; }
    const p = lengthProblem(apiPath(inst), inst.title, a.seconds);
    if (p?.keep && raw?.trim === true) { trim = p.keep; a.seconds = p.keep; } else if (p) throw new InstrumentError(p.code, p.message);
  }
  if (inst.host === "fal") { try { falCheck(apiPath(inst), params, ([] as string[]).concat(inputs.image_urls ?? []).length > 0 || !!inst.media_fields.image_urls); } catch (e) { if (e instanceof FalSizeError) throw new InstrumentError("param_invalid", e.message); throw e; } }
  const body = buildBody(params, inputs, (id) => assets.get(id)?.url ?? "");
  const sourceSeconds = Math.max(0, ...ids.map((id) => assets.get(id)?.seconds ?? 0)) || null;
  const units = tableUnits(inst, params, sourceSeconds);
  const videoInput = Object.entries(inst.media_fields).some(([field, kind]) => kind === "video" && ([] as string[]).concat(inputs[field] ?? []).length > 0);
  // audio instruments price from their own table; the video models ask the platform's estimate first
  // the second picture host has no estimate route: its published per-picture table is the price
  // (a trimmed video is priced from the table: the estimate would read the whole file)
  let usd = inst.provider === "elevenlabs" || inst.host === "fal" || (trim && tableUsd(inst, params, sourceSeconds, { videoInput }) != null) ? null : await estimateUsd(deps, apiPath(inst), body), priced_by: "estimate" | "table" = "estimate";
  if (usd == null) { usd = tableUsd(inst, params, sourceSeconds, { videoInput }); priced_by = "table"; }
  // what the job will really cost us (the platform's estimate for our account, else the table), kept for the admin panel
  const costUsd = usd;
  // the estimate may already carry our account's discount: never price under the list table
  if (priced_by === "estimate" && usd != null) { const list = tableUsd(inst, params, sourceSeconds, { videoInput }); if (list != null && list > usd) usd = list; }
  if (usd == null) throw new InstrumentError("price_unavailable", "This model cannot be priced right now; try again in a moment", 503);
  // the premium tier is judged per second of generated video; per-minute audio tools (dubbing) keep the standard margin
  const credits = instrumentCredits(usd, plans, env, { inst, seconds: inst.output === "video" && !inst.pricing ? units : null });
  const summary = inst.pricing ? `${inst.pricing.per === "kchars" ? `${Math.round(units * 1000)} characters` : inst.pricing.per === "minute" ? `${units} min` : inst.pricing.per === "hour" ? `${Math.round(units * 60)} min` : "1 sound"} · ${credits}` : inst.output === "image" ? `${units} ${units === 1 ? "image" : "images"} · ${credits}` : `${units} s · ${credits}`;
  return { tool: "instrument", credits, options: { endpoint: inst.id, params, inputs, usd: Math.round(usd * 1000) / 1000, cost_usd: costUsd != null ? Math.round(costUsd * 10000) / 10000 : null, priced_by, units, output: inst.output, ...(trim ? { trim } : {}) }, summary };
}

/** The request body: validated parameters plus the signed URL of every named asset. */
export function buildBody(params: Record<string, any>, inputs: Record<string, string | string[]>, urlFor: (assetId: string) => string): Record<string, any> {
  const body: Record<string, any> = { ...params };
  for (const [field, v] of Object.entries(inputs)) body[field] = Array.isArray(v) ? v.map(urlFor) : urlFor(v);
  return body;
}

// ---------------------------------------------------------------------------------------------------
// Runner.
// ---------------------------------------------------------------------------------------------------
type Job = { id: string; user_id: string; tool: string; lease_token: string; options: any; credits_reserved: number; progress: any; attempts: number };
const POLL_MS = 10_000, FAL_POLL_MS = 3_000, MAX_WAIT_MS = 40 * 60_000, VIDEO_LIMIT = 268_435_456, IMAGE_LIMIT = 33_554_432;

async function renew(sb: SupabaseClient, job: Job, progress: Record<string, any>) {
  const r = await sb.rpc("studio_renew", { p_job: job.id, p_token: job.lease_token, p_progress: { ...(job.progress ?? {}), ...progress } });
  if (r.error) throw r.error;
  if (r.data !== true) throw new RecastError("lease_lost");
  job.progress = { ...(job.progress ?? {}), ...progress };
}

/** What a finished request handed back: the video url, or every image url. */
export function outputUrls(raw: any): { videos: string[]; images: string[] } {
  const videos: string[] = [], images: string[] = [];
  const push = (list: string[], u: any) => { if (typeof u === "string" && /^https?:/.test(u)) list.push(u); };
  push(videos, raw?.video?.url); for (const v of raw?.videos ?? []) push(videos, v?.url);
  push(images, raw?.image?.url); for (const i of raw?.images ?? raw?.output?.images ?? []) push(images, i?.url);
  return { videos, images };
}

/** A story's problem take sent (take 0), or sent again after a refusal (take 1). */
async function sendProblemTake(sb: SupabaseClient, deps: InstrumentDeps, job: Job, take: number): Promise<void> {
  const p = job.options.shop.problem, inputs = p.inputs ?? {};
  const urls = await signInputs(sb, job, inputAssetIds(inputs));
  const body = buildBody(p.params ?? {}, inputs, (id) => urls.get(id) ?? "");
  // with the room picture the take follows it (the reference model); without it, words alone as planned
  const room = job.options.shop.room ? await (deps.storyRoom ?? makeStoryRoom)(sb, deps, job, (x) => renew(sb, job, x)) : null;
  const endpoint = room ? String(job.options.shop.room.endpoint) : String(p.endpoint);
  if (room) withRoom(body, room, String(job.options.shop.room.line));
  const r = await hf(deps, `/${endpoint}`, { method: "POST", body: JSON.stringify(body), idempotency: take > 0 ? `${job.id}-problem-r${take}` : `${job.id}-problem` });
  if (![200, 201, 202].includes(r.status) || !r.body?.request_id) throw new RecastError("recast_rejected", `problem take ${r.status}: ${JSON.stringify(r.body).slice(0, 200)}`);
  await renew(sb, job, { problem: { request: String(r.body.request_id), take } });
  (deps.log ?? (() => undefined))(`[product-ads] problem take submitted ${JSON.stringify({ job: job.id, endpoint, room: !!room, take, request: String(r.body.request_id) })}`);
}
/** Waits for the problem take, books its cost once, downloads it; one more try after a refusal, then the job fails
 *  (a story without its problem is not the story the person paid for). */
async function waitProblemTake(sb: SupabaseClient, deps: InstrumentDeps, job: Job, dir: string): Promise<string> {
  const sleep = deps.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms))), now = deps.now ?? Date.now, log = deps.log ?? (() => undefined);
  const p = job.options.shop.problem, started = now();
  for (;;) {
    if (now() - started > MAX_WAIT_MS) throw new RecastError("recast_timeout");
    const pr = job.progress?.problem ?? {};
    let st: { status: number; body: any };
    try { st = await hf(deps, `/requests/${encodeURIComponent(String(pr.request))}/status`, { method: "GET" }); }
    catch (e: any) { if (e instanceof RecastError && e.retry) { await sleep(POLL_MS); continue; } throw e; }
    const status = String(st.body?.status ?? "unknown").toLowerCase();
    if (status === "failed" || status === "nsfw" || status === "canceled" || status === "cancelled") {
      log(`[product-ads] problem take ${status} ${JSON.stringify({ job: job.id, take: pr.take ?? 0, detail: JSON.stringify(st.body).slice(0, 300) })}`);
      if ((pr.take ?? 0) < 1 && status !== "canceled" && status !== "cancelled") { await sendProblemTake(sb, deps, job, (pr.take ?? 0) + 1); continue; }
      throw new RecastError(status === "nsfw" ? "recast_nsfw" : "recast_failed", "the problem shots could not be made");
    }
    if (status !== "completed") { await renew(sb, job, { note: "Rendering the opening" }); await sleep(POLL_MS); continue; }
    if (!pr.booked) {
      const billed = billedUsdOf(st.body), est = Number(p.cost_usd), table = Number(p.usd);
      const usd = billed ?? (Number.isFinite(est) && est > 0 ? est : Number.isFinite(table) ? table : 0);
      if (usd > 0) recordCost({ job_id: job.id, user_id: job.user_id ?? null, tool: "instrument", provider: "higgsfield", product: String(job.progress?.room_key ? job.options.shop.room?.endpoint ?? p.endpoint : p.endpoint), source: "product_ads_problem_take", units: { requests: 1, units: Number(p.seconds) || 1 },
        usd, basis: billed != null ? "metered" : Number.isFinite(est) && est > 0 ? "list" : "estimated", ref: `higgsfield:${pr.request}`, note: "a story's problem shots, made without the product photo" });
      await renew(sb, job, { problem: { ...pr, booked: true } });
    }
    const url = outputUrls(st.body).videos[0];
    if (!url) throw new RecastError("recast_bad_output", "the problem take came back without a video");
    const dl = await (deps.fetch ?? fetch)(url, { signal: AbortSignal.timeout(300_000) });
    if (!dl.ok) throw new RecastError("recast_bad_output", `problem take download ${dl.status}`, true);
    const f = join(dir, "problem.mp4");
    await writeFile(f, Buffer.from(await dl.arrayBuffer()));
    return f;
  }
}

export async function runInstrumentJob(sb: SupabaseClient, deps: InstrumentDeps, job: Job): Promise<string> {
  const log = deps.log ?? (() => undefined), sleep = deps.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms))), now = deps.now ?? Date.now;
  const fail = async (code: string, retry: boolean, detail?: unknown) => {
    try { const r = await studioFail(sb, { p_job: job.id, p_token: job.lease_token, p_reason: code, p_retry: retry, p_detail: detail == null ? null : String((detail as any)?.message ?? detail).slice(0, 4000) }); if (r.error) throw r.error; }
    catch { return "failure_unconfirmed"; }
    return retry && job.attempts < 3 ? "requeued" : "failed";
  };
  let dir: string | null = null;
  try {
    const o = job.options ?? {};
    // a full ad (studio-ads.ts): cut together here, no model call
    if (o.ad) return await runAdJob(sb, deps, job, { renew: (p) => renew(sb, job, p), fail });
    // a Cliffhanger episode (studio-drama-run.ts): directed, cast, every scene rendered at once, joined here
    if (o.drama) return await runDramaJob(sb, deps, job, { renew: (p) => renew(sb, job, p), fail, hf: (path, init) => hf(deps, path, init) });
    // Cliffhanger Studio (studio-drama-studio.ts): one scene re-made, or a re-cut of the picked takes
    if (o.drama_scene) return await runDramaSceneJob(sb, deps, job, { renew: (p) => renew(sb, job, p), fail, hf: (path, init) => hf(deps, path, init) });
    if (o.drama_join) return await runDramaJoinJob(sb, deps, job, { renew: (p) => renew(sb, job, p), fail, hf: (path, init) => hf(deps, path, init) });
    if (o.clip_hook) return await runClipHookJob(sb, deps as any, job, { renew: (p) => renew(sb, job, p), fail, hf: (path, init) => hf(deps, path, init) }); // clip hooks (studio-clip-hook.ts)
    if (o.clip_hook_pack) return await (await import("./studio-clip-hook-run.js")).runClipHookPack(sb, deps as any, job, { renew: (p) => renew(sb, job, p), fail, hf: (path, init) => hf(deps, path, init) }); // a run's hooks (studio-clip-hook-run.ts)
    if (o.cartoon_cast) return await runCastJob(sb, deps as any, job, { renew: (p) => renew(sb, job, p), fail }); // a drawn cast member (studio-cartoon.ts)
    if (o.anime_take) return await (await import("./studio-anime-take.js")).runAnimeTakeJob(sb, deps as any, job, { renew: (p) => renew(sb, job, p), fail, hf: (path, init) => hf(deps, path, init) }); // an Anime Studio take (studio-anime-take.ts)
    if (o.anime_paint) return await (await import("./studio-anime-art.js")).runAnimePaintJob(sb, deps as any, job, { renew: (p) => renew(sb, job, p), fail }); // an Anime Studio painting (studio-anime-art.ts)
    if (o.anime_make) return await (await import("./studio-show-make.js")).runAnimeMakeJob(sb, deps as any, job, { renew: (p) => renew(sb, job, p), fail }); // a project's characters and places in one go (studio-show-make.ts)
    if (o.anime_place) return await (await import("./studio-show-place.js")).runAnimePlaceJob(sb, deps as any, job, { renew: (p) => renew(sb, job, p), fail }); // a place of an Anime Studio show (studio-show-place.ts)
    if (o.shorts) return await runShortsJob(sb, deps as any, job, { renew: (p) => renew(sb, job, p), fail, hf: (path, init) => hf(deps, path, init) }); // a Short (studio-shorts-run.ts)
    const inst = allInstruments().find((m) => m.id === o.endpoint || apiPath(m) === o.endpoint) ?? null;
    if (!inst) throw new RecastError("instrument_unknown");
    if (inst.provider === "elevenlabs") return await runElevenJob(sb, deps, job, inst);
    let requestId: string | null = job.progress?.request_id ?? null;
    if (!requestId) {
      await renew(sb, job, { done: 0, total: 1, note: "Preparing your files" });
      // a TikTok Shop video already moved to its plain version (a refusal, then a restart): it stays plain
      const plain = !!(o.shop && job.progress?.fallback && o.shop.fallback_params);
      const inputs = plain ? withoutVideo(o.inputs ?? {}) : (o.inputs ?? {});
      const urls = await signInputs(sb, job, inputAssetIds(inputs));
      // a winner whose face was covered (studio-shop-reference.ts): the covered copy goes in its place
      if (o.shop?.covered_key && !plain) {
        const vid = (Array.isArray(o.inputs?.video_urls) ? o.inputs.video_urls : [])[0];
        const c = await sb.storage.from("studio-uploads").createSignedUrl(String(o.shop.covered_key), 7200);
        if (vid && !c.error && c.data) urls.set(vid, c.data.signedUrl);
      }
      // each file is looked at once more and fitted to the model: a very wide logo gets room around it, an agreed trim is
      // made, and a file it is certain to refuse stops here (instrument-check.ts)
      if (inst.host !== "fal") await fitInputs({ look: deps.lookAt, log, put: (b, type) => putFile(deps, b, type) }, { path: apiPath(inst), title: inst.title, job: job.id, fields: inst.media_fields, inputs, urls, trim: Number(o.trim) || null })
        .catch(async (e) => { if (!(e instanceof InputProblem)) throw e; await renew(sb, job, { why: e.message }); throw new RecastError(e.code, `${inst.title}: ${e.message}`); });
      // a preset's recipe is ours and stays on the server: the job keeps only what the person chose, the recipe joins here
      const body = buildBody(o.shop ? ((plain ? o.shop.fallback_params : o.shop.params) ?? {}) : o.look ? withLookRecipe(o.look, o.params ?? {}) : o.hook ? withHookRecipe(o.hook, o.params ?? {}) : o.hook_still ? hookStillRecipe(o.hook_still, o.params?.setting ?? "") : withRecipe(o.preset, o.params ?? {}), inputs, (id) => urls.get(id) ?? "");
      // a two-take story: the picture of its room, made once, is the last reference of both takes (studio-product-ads.ts)
      if (o.shop?.room) { const room = await (deps.storyRoom ?? makeStoryRoom)(sb, deps, job, (p) => renew(sb, job, p)); if (room) withRoom(body, room, String(o.shop.room.line)); }
      // a hook: the line in the character's voice joins the request (studio-hooks.ts)
      if (o.hook) { await renew(sb, job, { note: "Recording the voice" }); await (deps.hookVoice ?? addHookVoice)(sb, deps, job, body); }
      await renew(sb, job, { note: "Sending the request to the renderer" });
      if (inst.host === "fal") {
        // the second host: our form becomes its request, per model family (studio-fal.ts falRequest)
        const media = Object.fromEntries(Object.keys(inst.media_fields).map((f) => [f, ([] as string[]).concat(o.inputs?.[f] ?? []).map((id: string) => urls.get(id) ?? "").filter(Boolean)]));
        const fb = falRequest(apiPath(inst), o.params ?? {}, media);
        const q = await falSubmit(deps.fetch ?? fetch, deps.env ?? process.env, apiPath(inst), fb);
        requestId = q.request_id;
        await renew(sb, job, { request_id: requestId, status_url: q.status_url, response_url: q.response_url, submitted_at: new Date(now()).toISOString(), note: "In the renderer's queue" });
        log(`[instrument] submitted ${JSON.stringify({ job: job.id, endpoint: inst.id, request: requestId, host: "fal" })}`);
      } else {
        const r = await hf(deps, `/${apiPath(inst)}`, { method: "POST", body: JSON.stringify(body), idempotency: job.id });
        if (r.status !== 200 && r.status !== 201 && r.status !== 202) throw new RecastError("recast_rejected", `Higgsfield ${r.status}: ${JSON.stringify(r.body).slice(0, 200)}`);
        if (!r.body?.request_id) throw new RecastError("recast_rejected", "no request id in the reply");
        requestId = String(r.body.request_id);
        await renew(sb, job, { request_id: requestId, submitted_at: new Date(now()).toISOString(), note: "In the renderer's queue" });
        log(`[instrument] submitted ${JSON.stringify({ job: job.id, endpoint: inst.id, request: requestId })}`);
      }
    }
    // a two-take story (studio-product-ads.ts splitStory): its problem shots, made without the product photo, are sent
    // beside the main take and joined in front of it once both are back
    if (o.shop?.problem && !job.progress?.problem?.request) await sendProblemTake(sb, deps, job, 0);
    let started = Date.parse(job.progress?.submitted_at ?? "") || now();
    // TikTok Shop: the video once more without the reference, when the renderer refused the reference or the face did
    // not come out clear (studio-shop-reference.ts). Once per job; the person pays what a video without it costs.
    const canPlain = () => !!(o.shop?.fallback_params && !job.progress?.fallback);
    const makePlain = async (why: string, detail: string) => {
      const inputs = withoutVideo(o.inputs ?? {});
      const urls = await signInputs(sb, job, inputAssetIds(inputs));
      const body = buildBody(o.shop.fallback_params, inputs, (id) => urls.get(id) ?? "");
      await renew(sb, job, { fallback: why, note: "Making it again without the reference video" });
      const r = await hf(deps, `/${apiPath(inst)}`, { method: "POST", body: JSON.stringify(body), idempotency: `${job.id}-plain` });
      if ((r.status !== 200 && r.status !== 201 && r.status !== 202) || !r.body?.request_id) throw new RecastError("shop_refused", `plain ${r.status}: ${JSON.stringify(r.body).slice(0, 200)}`);
      requestId = String(r.body.request_id); started = now();
      await renew(sb, job, { request_id: requestId, submitted_at: new Date(started).toISOString(), note: "In the renderer's queue" });
      log(`[tiktok-shop] reference fallback ${JSON.stringify({ job: job.id, why, covered: !!o.shop?.covered_key, detail: detail.slice(0, 200), request: requestId })}`);
    };
    let result: any = null;
    for (;;) {
      if (now() - started > MAX_WAIT_MS) throw new RecastError("recast_timeout");
      if (inst.host === "fal") {
        let p: Awaited<ReturnType<typeof falPoll>>;
        try { p = await falPoll(deps.fetch ?? fetch, deps.env ?? process.env, { status_url: String(job.progress?.status_url ?? ""), response_url: String(job.progress?.response_url ?? "") }); }
        catch (e: any) { if (e instanceof RecastError && e.retry) { await renew(sb, job, { note: "Waiting for the renderer" }); await sleep(POLL_MS); continue; } throw e; }
        if (p.state === "waiting") { await renew(sb, job, { note: inst.output === "image" ? "Drawing" : "Rendering" }); await sleep(FAL_POLL_MS); continue; }
        result = p.result;
        // the host bills finished pictures at its published table, which is what the quote priced (cost_usd)
        const o = job.options ?? {}, est = Number(o.cost_usd), table = Number(o.usd), usd = Number.isFinite(est) && est > 0 ? est : Number.isFinite(table) ? table : 0;
        if (usd > 0 && job.progress?.cost_booked !== requestId) {
          recordCost({ job_id: job.id, user_id: job.user_id ?? null, tool: "instrument", provider: "fal", product: String(o.endpoint ?? inst.id), source: "instrument_render", units: { requests: 1, ...(inst.output === "image" ? { images: Number(o.units) || 1 } : { seconds: Number(o.units) || 1 }) },
            usd, basis: "list", ref: `fal:${requestId}`, note: inst.output === "image" ? "the host's published per-picture price" : "the host's published per-second price" });
          await renew(sb, job, { cost_booked: requestId });
        }
        break;
      }
      let st: { status: number; body: any };
      try { st = await hf(deps, `/requests/${encodeURIComponent(requestId)}/status`, { method: "GET" }); }
      catch (e: any) { if (e instanceof RecastError && e.retry) { await renew(sb, job, { note: "Waiting for the renderer" }); await sleep(POLL_MS); continue; } throw e; }
      const status = String(st.body?.status ?? "unknown").toLowerCase();
      if (status === "completed") {
        // a covered winner: the new face must be clear, else the plain version (the render is paid either way)
        let faceBad: string | null = null;
        if (job.options?.shop?.covered_key && canPlain()) {
          const first = outputUrls(st.body).videos[0];
          const f = first ? await (deps.shopFaces ?? checkShopFaces)({ env: deps.env, log, fetch: deps.fetch }, first, job.user_id) : null;
          if (f && !f.ok) faceBad = f.problem || "the face did not come out clear";
          if (f) await renew(sb, job, { face_check: { ok: f.ok, inset: f.inset, problem: f.problem } });
        }
        result = st.body;
        // the cost ledger (audit Nov 24 2026: instruments wrote no row): what Higgsfield billed when the status says,
        // else its estimate at quote time, else our rate table. Failed and moderated renders are not billed.
        const o = job.options ?? {}, billed = billedUsdOf(st.body), est = Number(o.cost_usd), table = Number(o.usd);
        const usd = billed ?? (Number.isFinite(est) && est > 0 ? est : Number.isFinite(table) ? table : 0);
        // booked once per request: a retry after this point (a failed download or store) resumes the same request, which
        // was billed once (Dec 4 2026: a Seedream 5.5 picture was booked three times while its PNG could not be stored)
        if (usd > 0 && job.progress?.cost_booked !== requestId) {
          recordCost({ job_id: job.id, user_id: job.user_id ?? null, tool: "instrument", provider: "higgsfield", product: String(o.endpoint ?? inst.id), source: "instrument_render", units: { requests: 1, units: Number(o.units) || 1 },
            usd, basis: billed != null ? "metered" : Number.isFinite(est) && est > 0 ? "list" : "estimated", ref: `higgsfield:${requestId}`, note: billed != null ? null : Number.isFinite(est) && est > 0 ? "Higgsfield's estimate at quote time" : "our rate table" });
          await renew(sb, job, { cost_booked: requestId });
        }
        if (faceBad) { await makePlain("face", faceBad); continue; }
        break;
      }
      if (status === "failed" || status === "nsfw" || status === "canceled" || status === "cancelled") {
        log(`[instrument] ${status} ${JSON.stringify({ job: job.id, request: requestId, detail: JSON.stringify(st.body).slice(0, 300) })}`);
        if ((status === "failed" || status === "nsfw") && canPlain()) { await makePlain(status, String(st.body?.error ?? "")); continue; }
        if (o.shop && job.progress?.fallback) throw new RecastError("shop_refused");
        // the person reads why (progress.why); the row and the alert carry the engine's own words
        const said = engineReason(st.body);
        await renew(sb, job, { why: customerReason(inst.title, status, said) });
        throw new RecastError(status === "nsfw" ? "recast_nsfw" : status === "failed" ? "recast_failed" : "recast_canceled", `${inst.title}: ${said || `${status}, no reason given`}`);
      }
      await renew(sb, job, { note: inst.output === "image" ? "Drawing" : "Rendering" });
      await sleep(POLL_MS);
    }
    const found = outputUrls(result);
    const urls = inst.output === "image" ? (found.images.length ? found.images : found.videos) : (found.videos.length ? found.videos : found.images);
    if (!urls.length) throw new RecastError("recast_bad_output", "completed without an output url");
    await renew(sb, job, { note: "Fetching the result", total: urls.length });
    dir = await mkdtemp(join(tmpdir(), "studio-instrument-"));
    const outputs: any[] = [];
    const lookChecks: Array<{ ok: boolean | null; problem?: string | null; sound?: boolean }> = [];
    for (let i = 0; i < urls.length; i++) {
      const dl = await (deps.fetch ?? fetch)(urls[i], { signal: AbortSignal.timeout(300_000) });
      if (!dl.ok) throw new RecastError("recast_bad_output", `download ${dl.status}`, true);
      let bytes: Buffer = Buffer.from(await dl.arrayBuffer());
      const isVideo = /video/.test(String(dl.headers.get("content-type") ?? "")) || /\.(mp4|mov|webm)(\?|$)/i.test(urls[i]) || (inst.output === "video" && !/image/.test(String(dl.headers.get("content-type") ?? "")));
      if (!bytes.length || bytes.length > (isVideo ? VIDEO_LIMIT : IMAGE_LIMIT)) throw new RecastError("output_too_large");
      const n = i + 1, base = `${job.user_id}/${job.id}/${job.lease_token}/${n}`;
      if (isVideo) {
        const file = join(dir, `${n}.mp4`), still = join(dir, `${n}.jpg`);
        await writeFile(file, bytes);
        let seconds = await (deps.probeSeconds ?? probeSeconds)(file).catch(() => 0);
        // a product look: its sound under the clip, then the product check (studio-products.ts); a clip that changed
        // the product or its label is not charged
        if (o.look) { const check = await (deps.finishLook ?? finishLookVideo)(sb, deps, job, file, seconds); bytes = await readFile(file); lookChecks.push(check); }
        // a TikTok Shop video (studio-tiktok-shop.ts): the same product check, then the hook line and the AI note on top
        if (o.shop) {
          const story = o.shop.variant?.story;
          if (story) {
            if (o.shop.problem) { await (deps.joinTakes ?? joinTakes)(await waitProblemTake(sb, deps, job, dir!), file); seconds = await (deps.probeSeconds ?? probeSeconds)(file).catch(() => seconds); }
            // a "Caught on camera" story (studio-product-ads.ts): its product check is the real-shot labels (the end-frame
            // check marked live job ff398c2b "changed" because the story ends on the cat, the toy out of shot); the words
            // check only when Seedance made sound ("real"): a music-only clip has no sound track to hear (it logged
            // "media_process_failed" on ff398c2b)
            const words = story.sound === "real" ? await (deps.shopSpeech ?? checkShopSpeech)(deps, job, file, seconds) : null;
            const f = await (deps.finishStory ?? finishStoryForJob)(sb, deps, job, file, seconds);
            if (f) seconds = f.seconds;
            const check = storyCheck(f, story);
            lookChecks.push(words && !words.ok ? { ...check, ok: false, problem: "The words came out different from the plan" } : { ...check, ...(words?.fixed ? { words: words.fixed } : {}) } as any);
          } else {
            const check = await (deps.finishLook ?? finishLookVideo)(sb, deps, job, file, seconds);
            // the words heard against the plan: stray speech in a silent video is replaced, drifted words are not charged
            const words = await (deps.shopSpeech ?? checkShopSpeech)(deps, job, file, seconds);
            lookChecks.push(words && !words.ok ? { ok: false, problem: "The words came out different from the plan", sound: check.sound } : { ...check, ...(words?.fixed ? { words: words.fixed } : {}) } as any);
            await (deps.finishShop ?? finishShopVideo)(deps, job, file, seconds);
          }
          bytes = await readFile(file);
        }
        // an Editing Studios take that came back a little short or long (Seedance gives 4.71 s for 5.0 s): stretched to
        // exactly its range, so the edit never ends early and shows the picture under it
        // the range's real length (a Move camera / Change angle take is sent longer and cut back here; "fit" = jobs started
        // before Dec 3 2026): longer is cut below by trim, a hair shorter holds its last frame, nothing is stretched
        const fit = Number(o.studios?.hold ?? o.studios?.fit);
        if (Number.isFinite(fit) && fit > 0 && seconds > 0 && seconds > fit + 0.02 && !(Number(o.studios?.trim) > 0)) { await (deps.trimTo ?? trimTo)(file, fit); bytes = await readFile(file); seconds = fit; }
        // a short shot sent padded (forward then back up to the engine's minimum): the take keeps its real length
        const trim = Number(o.studios?.trim);
        if (Number.isFinite(trim) && trim > 0 && seconds > trim + 0.02) { await (deps.trimTo ?? trimTo)(file, trim); bytes = await readFile(file); seconds = trim; }
        if (Number.isFinite(fit) && fit > 0 && seconds > 0 && seconds < fit - 0.02) { await (deps.holdTo ?? holdTo)(file, seconds, fit); bytes = await readFile(file); seconds = fit; }
        // a framed video (bars or a blurred fill around the picture): the engine got the real picture only; the take goes
        // back into the person's frame (studios-frame.ts)
        if (o.studios?.box) {
          let frame: string | null = null;
          if (o.studios.box.fill === "bars" && o.studios.frame_key) { const d = await sb.storage.from("studio-outputs").download(String(o.studios.frame_key)); if (!d.error && d.data) { frame = join(dir, `${n}-frame.mp4`); await writeFile(frame, Buffer.from(await d.data.arrayBuffer())); } }
          await (deps.reframe ?? reframe)(file, o.studios.box, frame, seconds || fit); bytes = await readFile(file);
        }
        // a Best hook: the character's own voice back on the clip, matched to the lips (studio-hooks.ts)
        if (o.hook?.tier === "best") { await (deps.restoreVoice ?? restoreHookVoice)(sb, deps, job, file); bytes = await readFile(file); }
        let posterOk = true;
        try { await (deps.poster ?? makePoster)(file, still); } catch { posterOk = false; }
        const up = await sb.storage.from("studio-outputs").upload(`${base}.mp4`, bytes, { contentType: "video/mp4", upsert: false });
        if (up.error) throw up.error;
        if (posterOk) { const p = await sb.storage.from("studio-outputs").upload(`${base}.jpg`, await readFile(still), { contentType: "image/jpeg", upsert: false }); if (p.error) posterOk = false; }
        outputs.push({ index: n, key: `${base}.mp4`, poster_key: posterOk ? `${base}.jpg` : undefined, kind: "video", bytes: bytes.length, duration: Math.round(seconds * 1000) / 1000, request_id: requestId, tool: "instrument", endpoint: inst.id,
          ...((o.look || o.shop) && lookChecks.length ? { check: lookChecks[lookChecks.length - 1] } : {}) });
      } else {
        const ct = String(dl.headers.get("content-type") ?? "");
        // a see-through picture stays a PNG (a JPEG has no transparency); everything else is stored as JPEG
        const keepPng = o.params?.background === "transparent" && (/png/.test(ct) || bytes[0] === 0x89);
        if (!keepPng && (/png|webp/.test(ct) || bytes[0] === 0x89)) bytes = await (deps.toJpeg ?? toJpeg)(bytes);
        const ext = keepPng ? "png" : "jpg";
        const up = await sb.storage.from("studio-outputs").upload(`${base}.${ext}`, bytes, { contentType: keepPng ? "image/png" : "image/jpeg", upsert: false });
        if (up.error) throw up.error;
        outputs.push({ index: n, key: `${base}.${ext}`, poster_key: `${base}.${ext}`, kind: "image", bytes: bytes.length, request_id: requestId, tool: "instrument", endpoint: inst.id });
      }
      await renew(sb, job, { done: n, total: urls.length, note: "Storing the result" });
    }
    // What was reserved is what the estimate priced; Higgsfield bills that request, so it is what we charge.
    // A product look whose clip changed the product or its label is on us (studio-products.ts).
    const charged = creditsCharged(o, lookChecks, job.credits_reserved, !!job.progress?.fallback);
    try {
      const done = await sb.rpc("studio_complete", { p_job: job.id, p_token: job.lease_token, p_outputs: outputs, p_credits_charged: charged });
      if (done.error) throw done.error;
    } catch { return "completion_unconfirmed"; }
    log(`[instrument] done ${JSON.stringify({ job: job.id, endpoint: inst.id, outputs: outputs.length, charged })}`);
    return "done";
  } catch (e: any) {
    if (e instanceof RecastError && e.code === "lease_lost") return "lease_lost";
    const code = e instanceof RecastError ? e.code : "worker_error";
    const retry = e instanceof RecastError ? e.retry : true;
    log(`[instrument] ${code} ${JSON.stringify({ job: job.id, detail: String(e?.message ?? e).slice(0, 200) })}`);
    return fail(code, retry, e);
  } finally {
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** What a finished instrument job is charged: what was reserved. A product look whose clip changed the product is on us.
 *  TikTok Shop videos are always charged (owner, Dec 1 2026: "we do NOT offer that ... cost is too much right now to just
 *  take the hit"); their checks still run (stray speech replaced, the result kept on the output) but free nothing. */
export function creditsCharged(o: any, checks: Array<{ ok?: boolean }>, reserved: number, plain = false): number {
  const onUs = !!o?.look && !o?.shop && checks.some((c) => c.ok === false);
  if (onUs) return 0;
  // a TikTok Shop video made without the reference after a refusal: what a video without it costs
  const plainCredits = Number(o?.shop?.fallback_credits);
  if (plain && o?.shop && Number.isFinite(plainCredits) && plainCredits > 0) return Math.min(reserved, plainCredits);
  return Math.min(reserved, Math.max(1, Number(reserved)));
}

/** The request's inputs without the reference video. */
export function withoutVideo(inputs: Record<string, any>): Record<string, any> {
  const { video_urls: _v, ...rest } = inputs ?? {};
  return rest;
}

/** Signed links for the person's assets used as inputs (all must be ready). */
/** A file of ours handed to the engine's own storage; its address there. */
async function putFile(deps: InstrumentDeps, bytes: Buffer, type: string): Promise<string> {
  const up = await hf(deps, "/files/generate-upload-url", { method: "POST", body: JSON.stringify({ content_type: type }) });
  if (up.status !== 200 || !up.body?.upload_url || !up.body?.public_url) throw new Error(`no upload address (${up.status})`);
  const put = await (deps.fetch ?? fetch)(String(up.body.upload_url), { method: "PUT", headers: { "Content-Type": type, ...(up.body.upload_headers ?? {}) }, body: bytes as any, signal: AbortSignal.timeout(120_000) });
  if (!put.ok) throw new Error(`upload ${put.status}`);
  return String(up.body.public_url);
}

async function signInputs(sb: SupabaseClient, job: Job, ids: string[]): Promise<Map<string, string>> {
  const urls = new Map<string, string>();
  if (!ids.length) return urls;
  const a = await sb.from("studio_assets").select("id,object_key,kind,status").eq("user_id", job.user_id).in("id", ids);
  if (a.error) throw a.error;
  for (const id of ids) {
    const row = (a.data ?? []).find((x: any) => x.id === id);
    if (!row || row.status !== "ready") throw new RecastError("source_missing");
    const s = await sb.storage.from("studio-uploads").createSignedUrl(row.object_key, 7200);
    if (s.error || !s.data) throw s.error ?? new RecastError("source_missing");
    urls.set(id, s.data.signedUrl);
  }
  return urls;
}

/** How many instrument jobs one server runs at once, and how often it looks for the next one. STUDIO_INSTRUMENT_PARALLEL
 *  (1-16) raises the count from 4; above 4 the loop also claims every 5 s instead of 15 so the extra slots fill
 *  (owner's batch runs, Nov 9 2026). Unset: 4 at once, every 15 s, as before. */
export function instrumentLoopSettings(env: Record<string, string | undefined> = process.env): { parallel: number; tickMs: number } {
  const n = Math.floor(Number(env.STUDIO_INSTRUMENT_PARALLEL));
  const parallel = Number.isFinite(n) && n >= 1 ? Math.min(16, n) : 4;
  return { parallel, tickMs: parallel > 4 ? 5_000 : 15_000 };
}

export function startInstrumentLoop(sbFn: () => SupabaseClient, deps: InstrumentDeps = {}, intervalMs = 15_000, maxParallel = 4): NodeJS.Timeout | null {
  const env = deps.env ?? process.env;
  if (!instrumentsEnabled(env).length) return null;
  const log = deps.log ?? ((l: string) => console.log(l));
  const worker = `instrument-${randomUUID()}`;
  let running = 0;
  const tick = async () => {
    if (running >= maxParallel) return;
    try {
      const sb = sbFn();
      const r = await claimJob(sb, "instrument", worker);
      if (r.error) throw r.error;
      const job = r.data as Job | null;
      if (!job || !job.id) return;
      running++;
      withCostRun({ job_id: job.id, user_id: (job as any).user_id ?? null, tool: String((job as any).tool ?? "instrument") }, () => runInstrumentJob(sb, { ...deps, log }, job)).then((s) => log(`[instrument] ${s} ${job.id}`)).catch((e) => log(`[instrument] crashed ${job.id} ${e?.message ?? e}`)).finally(() => { running--; });
    } catch (e: any) { log(`[instrument] claim failed ${String(e?.message ?? e).slice(0, 200)}`); }
  };
  const t = setInterval(tick, intervalMs);
  setTimeout(tick, 13_000);
  return t;
}

/** What the dashboard needs to draw a form: the schema's fields, in a flat shape, plus the price hint. */
export function publicInstrument(inst: Instrument, env: Record<string, string | undefined> = process.env, plans: PlanLike[] = []) {
  const props: Record<string, any> = inst.schema?.properties ?? {};
  const fields = Object.entries(props).filter(([n]) => !inst.media_fields[n]).map(([name, d]) => ({
    name, type: Array.isArray(d.type) ? d.type[0] : d.type ?? (d.enum ? typeof d.enum[0] : "string"), description: String(d.description ?? "").slice(0, 300), default: d.default ?? null,
    enum: d.enum ?? null, minimum: d.minimum ?? null, maximum: d.maximum ?? null, minItems: d.minItems ?? null, maxItems: d.maxItems ?? null, required: inst.required.includes(name),
    format: d.format ?? null, maxLength: d.maxLength ?? null,
  }));
  const media = Object.entries(inst.media_fields).filter(([, k]) => !UNSUPPORTED_MEDIA.includes(k)).map(([name, kind]) => {
    const d = props[name] ?? {};
    return { name, kind, multiple: d.type === "array", maxItems: d.maxItems ?? null, description: String(d.description ?? "").slice(0, 300), required: inst.required.includes(name) };
  });
  const price = inst.pricing ?? listPrice(apiPath(inst));
  const unitUsd = price ? ((price as any).by_resolution?.[String(inst.schema?.properties?.resolution?.default ?? "")] ?? price.usd) : 0;
  const hint = price && plans.length ? { per: price.per, credits: instrumentCredits(unitUsd, plans, env, { inst, seconds: inst.output === "video" && !inst.pricing ? 1 : null }), unit: unitLabel(inst) } : null;
  // the provider is ours to know; the person sees a Clone8 family
  return { id: inst.id, title: inst.title, family: inst.family, provider: inst.provider === "elevenlabs" ? "ElevenLabs" : inst.provider, kind: inst.kind, kind_label: KIND_LABEL[inst.kind], output: inst.output, summary: inst.summary, notes: inst.notes.slice(0, 6), fields, media, docs: null, price_hint: hint,
    added: inst.added ?? null, preview: !!inst.preview };
}
