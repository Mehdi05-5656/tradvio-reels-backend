// Clone8 API jobs: what a caller may send to each endpoint, how many units that is, the public shape of a job, and
// the fixed sample results a test key gets (docs/api/PLAN.md 5 and 6.4).
//
// The public shape is ours to keep stable. It is built here from the api_jobs row and never from the Studio's own
// job JSON, which changes whenever the app needs it to.
import { createHash } from "node:crypto";
import { endpointById, quoteUnits, usdText, type Endpoint, type Quote } from "./pricing.js";

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public extra: Record<string, unknown> = {}) { super(message); }
}
const bad = (code: string, message: string) => new ApiError(422, code, message);

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
function pick<T extends string>(v: unknown, allowed: readonly T[], fallback: T, field: string): T {
  if (v === undefined || v === null) return fallback;
  if (!allowed.includes(v as T)) throw bad("invalid_input", `${field} must be one of: ${allowed.join(", ")}`);
  return v as T;
}
function whole(v: unknown, min: number, max: number, fallback: number | null, field: string): number {
  if (v === undefined || v === null) { if (fallback === null) throw bad("invalid_input", `${field} is required`); return fallback; }
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw bad("invalid_input", `${field} must be a whole number from ${min} to ${max}`);
  return n;
}
function seconds(v: unknown, min: number, max: number, field: string): number {
  const n = Number(v);
  if (v === undefined || v === null || !Number.isFinite(n) || n < min || n > max) throw bad("invalid_input", `${field} is required: the video's length in seconds, from ${min} to ${max}`);
  return Math.round(n * 1000) / 1000;
}
/** Where the media is: a direct https link to a file, or the id of a file uploaded first. Exactly one. */
function source(input: Record<string, unknown>): { source_url?: string; file_id?: string } {
  const url = input.source_url, file = input.file_id;
  if ((url === undefined || url === null) === (file === undefined || file === null)) throw bad("invalid_input", "Give exactly one of source_url (a direct https link to the file) or file_id");
  if (typeof file === "string") {
    if (!/^[a-f0-9-]{36}$/.test(file)) throw bad("invalid_input", "file_id is not a file id");
    return { file_id: file };
  }
  if (typeof url !== "string" || url.length > 2000) throw bad("invalid_input", "source_url must be a link");
  let u: URL; try { u = new URL(url); } catch { throw bad("invalid_input", "source_url is not a link"); }
  if (u.protocol !== "https:" || u.username || u.password) throw bad("invalid_input", "source_url must be an https link without a password");
  return { source_url: u.toString() };
}
const noExtras = (input: Record<string, unknown>, known: string[]) => {
  const extra = Object.keys(input).filter((k) => !known.includes(k));
  if (extra.length) throw bad("invalid_input", `Unknown field${extra.length > 1 ? "s" : ""}: ${extra.join(", ")}`);
};

export type Checked = { endpoint: Endpoint; input: Record<string, unknown>; units: Record<string, number>; quote: Quote };

const CLIP_LENGTHS = ["short", "standard", "long", "minute"] as const;

/** Check a request against its endpoint and price it. Throws ApiError(422) with a plain reason on anything wrong. */
export function checkRequest(endpointId: unknown, rawInput: unknown): Checked {
  const endpoint = typeof endpointId === "string" ? endpointById(endpointId) : null;
  if (!endpoint) throw new ApiError(404, "unknown_endpoint", "There is no endpoint by that name. GET /v1/catalog lists them.");
  if (!isObj(rawInput)) throw bad("invalid_input", "input must be an object");
  let input: Record<string, unknown>, units: Record<string, number>;
  switch (endpoint.id) {
    case "captions": {
      noExtras(rawInput, ["source_url", "file_id", "duration_seconds", "style", "language"]);
      const d = seconds(rawInput.duration_seconds, 1, 900, "duration_seconds");   // the Captions tool takes up to 15 minutes
      const language = rawInput.language === undefined || rawInput.language === null ? "auto" : String(rawInput.language);
      if (!/^(auto|[a-z]{2}(-[A-Z]{2})?)$/.test(language)) throw bad("invalid_input", "language must be auto or a code such as en or pt-BR");
      // the look's name is checked against the Captions tool's own list when the job is handed to it
      const style = rawInput.style === undefined || rawInput.style === null ? null : String(rawInput.style);
      if (style !== null && !/^[a-z0-9_-]{1,40}$/.test(style)) throw bad("invalid_input", "style must be a caption style's id");
      input = { ...source(rawInput), duration_seconds: d, style, language };
      units = { minute: Math.max(1, Math.ceil(d / 6) / 10) };   // billed to a tenth of a minute, one minute at least
      break;
    }
    case "clips": {
      noExtras(rawInput, ["source_url", "file_id", "duration_seconds", "count", "length", "format", "captions", "quality"]);
      const d = seconds(rawInput.duration_seconds, 120, 3 * 3600, "duration_seconds");   // the Clips tool takes 2 minutes to 3 hours
      const count = whole(rawInput.count, 1, 20, 8, "count");
      input = {
        ...source(rawInput), duration_seconds: d, count,
        length: pick(rawInput.length, CLIP_LENGTHS, "standard", "length"),
        format: pick(rawInput.format, ["vertical", "original"] as const, "vertical", "format"),
        captions: rawInput.captions === undefined ? true : rawInput.captions === true,
        quality: whole(rawInput.quality, 720, 1080, 720, "quality") >= 1080 ? 1080 : 720,
      };
      units = { source_minute: Math.ceil(d / 60), clip: count };
      break;
    }
    case "swap": case "restyle": {
      const known = endpoint.id === "swap" ? ["source_url", "file_id", "duration_seconds", "reference_url", "target"] : ["source_url", "file_id", "duration_seconds", "style"];
      noExtras(rawInput, known);
      const d = seconds(rawInput.duration_seconds, 1, 30, "duration_seconds");
      input = { ...source(rawInput), duration_seconds: d };
      if (endpoint.id === "swap") {
        if (typeof rawInput.reference_url !== "string" || !/^https:\/\//.test(rawInput.reference_url)) throw bad("invalid_input", "reference_url is required: an https link to the picture of who or what to put in");
        input.reference_url = rawInput.reference_url; input.target = typeof rawInput.target === "string" ? rawInput.target.slice(0, 200) : null;
      } else {
        if (typeof rawInput.style !== "string" || !rawInput.style.trim()) throw bad("invalid_input", "style is required");
        input.style = rawInput.style.trim().slice(0, 80);
      }
      units = { second: Math.ceil(d) };
      break;
    }
    case "character": {
      noExtras(rawInput, ["prompt", "count"]);
      if (typeof rawInput.prompt !== "string" || rawInput.prompt.trim().length < 6) throw bad("invalid_input", "prompt is required: a few words describing the character");
      const count = whole(rawInput.count, 1, 4, 1, "count");
      input = { prompt: rawInput.prompt.trim().slice(0, 1000), count };
      units = { image: count };
      break;
    }
    case "product_video": throw bad("use_product_videos", "Product videos have their own route: POST /v1/product-videos");
    default: throw new ApiError(404, "unknown_endpoint", "There is no endpoint by that name.");
  }
  return { endpoint, input, units, quote: quoteUnits(endpoint, units) };
}

/** A stable fingerprint of a request, for idempotency: the same endpoint, input and webhook address give the same hash. */
export function requestHash(endpoint: string, input: unknown, webhookUrl: string | null): string {
  const stable = (v: unknown): unknown => Array.isArray(v) ? v.map(stable) : isObj(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, stable(v[k])])) : v;
  return createHash("sha256").update(JSON.stringify(stable({ endpoint, input, webhook_url: webhookUrl })), "utf8").digest("hex");
}
/** An Idempotency-Key header: 1 to 255 visible ASCII characters, or null when none was sent. */
export function idempotencyKey(header: unknown): string | null {
  if (header === undefined || header === null || header === "") return null;
  const k = String(header);
  if (!/^[\x21-\x7E]{1,255}$/.test(k)) throw bad("invalid_idempotency_key", "Idempotency-Key must be 1 to 255 visible characters, with no spaces");
  return k;
}

/** What a test key gets back at once. Fixed files, marked as samples; nothing is made and nothing is billed. */
export function sampleResult(endpoint: string, input: Record<string, unknown>, base = "https://dev.clone8.io/samples"): { result: Record<string, unknown>; units: Record<string, number> } {
  const file = (name: string, extra: Record<string, unknown> = {}) => ({ url: `${base}/${name}`, sample: true, ...extra });
  switch (endpoint) {
    case "captions": return { result: { sample: true, files: [file("captions.mp4", { kind: "video", seconds: 12 })] }, units: { minute: 1 } };
    case "clips": {
      const n = Math.min(Number(input.count ?? 3), 3);
      return { result: { sample: true, files: Array.from({ length: n }, (_, i) => file(`clip-${i + 1}.mp4`, { kind: "video", seconds: 30 + i * 6, score: 90 - i * 7, title: `Sample clip ${i + 1}` })) }, units: { source_minute: 1, clip: n } };
    }
    case "character": return { result: { sample: true, files: [file("character.jpg", { kind: "image" })] }, units: { image: 1 } };
    default: return { result: { sample: true, files: [file(`${endpoint}.mp4`, { kind: "video", seconds: 5 })] }, units: { second: 5 } };
  }
}

/** A result without the keys we add for ourselves (they start with "_": where a file is stored). */
function scrub(result: any): any {
  if (!result || typeof result !== "object" || !Array.isArray(result.files)) return result;
  return { ...result, files: result.files.map((f: any) => (f && typeof f === "object" ? Object.fromEntries(Object.entries(f).filter(([k]) => !k.startsWith("_"))) : f)) };
}
/** A job as the API shows it. */
export function publicJob(j: any): Record<string, unknown> {
  const done = ["done", "failed", "refused", "canceled"].includes(j.status);
  return {
    id: j.id, object: "job", endpoint: j.endpoint, mode: j.mode, status: j.status,
    created_at: j.created_at, started_at: j.started_at ?? null, finished_at: j.finished_at ?? null,
    quote_usd: usdText(Number(j.quoted_micros ?? 0)),
    held_usd: usdText(Number(j.reserved_micros ?? 0)),
    charged_usd: done ? usdText(Number(j.charged_micros ?? 0)) : null,
    input: Object.fromEntries(Object.entries(j.request ?? {}).filter(([k]) => !k.startsWith("_"))),   // keys we add for ourselves start with "_"
    output: j.status === "done" ? scrub(j.result ?? null) : null,
    units: j.units ?? null,
    error: j.error_code ? { code: j.error_code, message: j.error_message ?? null } : null,
    webhook_url: j.webhook_url ?? null,
  };
}
