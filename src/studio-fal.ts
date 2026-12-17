// Our second picture host (Dec 4 2026): models the main platform does not serve yet, first Seedream 5.5 (ByteDance's
// Nov 2026 picture model: up to 4K, edits from up to 10 pictures, see-through backgrounds). The person sees our own form
// (size + shape, like Seedream 5.0 Pro); this file turns it into the host's request and talks to its queue. The host is
// never named to a person: the catalog's maker reads ByteDance and nothing here reaches a page.
// Needs FAL_KEY on the web service (the same account the Films worker paints with).
import { RecastError } from "./studio-recast.js";

export const FAL_QUEUE = "https://queue.fal.run";
export const falEnabled = (env: Record<string, string | undefined> = process.env) => !!env.FAL_KEY;

/** The host's price per picture by area (its model page, Dec 4 2026): up to 2,601,123 px $0.03, up to 4,624,220 px
 *  $0.0525, up to 8,294,400 px (3840x2160) $0.1185. Our sizes land in one tier each: 1k and 1.5k, 2k, 4k. */
export const SEEDREAM_55_USD: Record<string, number> = { "1k": 0.03, "1.5k": 0.03, "2k": 0.0525, "4k": 0.1185 };
const AREA: Record<string, number> = { "1k": 1024 * 1024, "1.5k": 1536 * 1536, "2k": 2048 * 2048, "4k": 3840 * 2160 };
const TIER_MAX: Record<string, number> = { "1k": 2_601_123, "1.5k": 2_601_123, "2k": 4_624_220, "4k": 8_294_400 };
const MIN_AREA = 921_600;

export class FalSizeError extends Error { constructor(message: string) { super(message); } }

/** The size the host is asked for: "auto" lets it choose (for an edit, the shape of the person's picture) at 1K/1.5K/2K;
 *  a shape gives exact pixels near the size's area, in steps of 16, never above its price tier nor under the minimum. */
export function falSize(resolution = "2k", aspect = "auto"): string | { width: number; height: number } {
  const res = String(resolution).toLowerCase();
  if (!AREA[res]) throw new FalSizeError(`resolution must be one of ${Object.keys(AREA).join(", ")}`);
  if (aspect === "auto") {
    if (res === "4k") throw new FalSizeError("4K needs a shape: pick one other than auto");
    return `auto_${res.toUpperCase()}`;
  }
  const m = /^(\d+):(\d+)$/.exec(aspect);
  if (!m) throw new FalSizeError("aspect_ratio must look like 16:9");
  const a = Number(m[1]) / Number(m[2]);
  let h = Math.floor(Math.sqrt(AREA[res] / a) / 16) * 16, w = Math.floor((h * a) / 16) * 16;
  while (w * h > TIER_MAX[res]) { h -= 16; w = Math.floor((h * a) / 16) * 16; }
  while (w * h < MIN_AREA) { h += 16; w = Math.ceil((h * a) / 16) * 16; }
  return { width: w, height: h };
}

/** The host's request from our validated settings and the signed picture URLs. Safety checks stay on, no watermark,
 *  results by URL (not inline); see-through asks for PNG, everything else for JPEG (what we store anyway). */
export function falBody(params: Record<string, any>, imageUrls: string[] | null): Record<string, any> {
  const transparent = params.background === "transparent";
  const body: Record<string, any> = {
    prompt: String(params.prompt ?? ""), image_size: falSize(params.resolution ?? "2k", params.aspect_ratio ?? (imageUrls?.length ? "auto" : "1:1")),
    num_images: Math.max(1, Math.min(6, Math.floor(Number(params.num_images ?? 1)) || 1)), output_format: transparent ? "png" : "jpeg",
    enable_safety_checker: true, watermark: false, sync_mode: false,
  };
  if (params.background && params.background !== "auto") body.background = params.background;
  if (imageUrls?.length) body.image_urls = imageUrls.slice(-10);
  return body;
}

type Fetch = typeof fetch;
const auth = (env: Record<string, string | undefined>) => {
  const key = env.FAL_KEY ?? process.env.FAL_KEY;
  if (!key) throw new RecastError("recast_not_configured");
  return { authorization: `Key ${key}`, "content-type": "application/json", accept: "application/json" };
};
async function call(f: Fetch, env: Record<string, string | undefined>, url: string, init: RequestInit = {}): Promise<{ status: number; body: any }> {
  const r = await f(url, { ...init, headers: auth(env), signal: AbortSignal.timeout(60_000) });
  const text = await r.text();
  let body: any = null; try { body = text ? JSON.parse(text) : null; } catch { body = { raw: text.slice(0, 300) }; }
  // the reply body is kept in the error: a refusal says why (Dec 4 2026 lesson: a bare "refused the key" hid a gated model)
  if (r.status === 401 || r.status === 403) throw new RecastError("recast_auth", `picture host refused the key (${r.status}): ${JSON.stringify(body).slice(0, 200)}`);
  if (r.status === 402) throw new RecastError("recast_balance", "picture host balance exhausted");
  if (r.status === 429 || r.status >= 500) throw new RecastError("recast_unavailable", `picture host ${r.status}`, true);
  return { status: r.status, body };
}

/** Sends a request to the host's queue: its id and where to ask about it. */
export async function falSubmit(f: Fetch, env: Record<string, string | undefined>, endpoint: string, body: Record<string, any>): Promise<{ request_id: string; status_url: string; response_url: string }> {
  const r = await call(f, env, `${FAL_QUEUE}/${endpoint}`, { method: "POST", body: JSON.stringify(body) });
  if (r.status !== 200 && r.status !== 201 && r.status !== 202) throw new RecastError("recast_rejected", `picture host ${r.status}: ${JSON.stringify(r.body).slice(0, 200)}`);
  const id = r.body?.request_id;
  if (!id) throw new RecastError("recast_rejected", "no request id in the reply");
  const base = `${FAL_QUEUE}/${endpoint.split("/").slice(0, 2).join("/")}/requests/${encodeURIComponent(id)}`;
  return { request_id: String(id), status_url: String(r.body.status_url ?? `${base}/status`), response_url: String(r.body.response_url ?? base) };
}

/** One look at a queued request: "waiting" while it is queued or drawing, the result once done; a refusal throws. */
export async function falPoll(f: Fetch, env: Record<string, string | undefined>, req: { status_url: string; response_url: string }): Promise<{ state: "waiting"; queued?: boolean } | { state: "done"; result: any }> {
  const st = await call(f, env, req.status_url, { method: "GET" });
  const s = String(st.body?.status ?? "").toUpperCase();
  // queued (still in the host's line) vs drawing: kept so a job's stage times can tell the host's queue from the render
  if (s === "IN_QUEUE" || s === "IN_PROGRESS") return { state: "waiting", queued: s === "IN_QUEUE" };
  if (s !== "COMPLETED") throw new RecastError("recast_failed", `picture host status ${s || st.status}: ${JSON.stringify(st.body).slice(0, 200)}`);
  const r = await call(f, env, req.response_url, { method: "GET" });
  if (r.status === 422 && /content|policy|safety|nsfw/i.test(JSON.stringify(r.body))) throw new RecastError("recast_nsfw");
  if (r.status !== 200) throw new RecastError("recast_failed", `picture host result ${r.status}: ${JSON.stringify(r.body).slice(0, 200)}`);
  if (r.body?.has_nsfw_concepts?.some?.((x: any) => x === true) && !(r.body?.images ?? []).length) throw new RecastError("recast_nsfw");
  return { state: "done", result: r.body };
}

// ------------------------------------------------------------------ more models on the same host (Dec 6 2026)
// Owner, Dec 6 2026 ("make our own versions of these new releases that have a lot of demand"; docs/model-launches/
// PLAN.md): Nano Banana Pro, GPT Image 2.6, Veo 3.1 Fast and Lite, Gemini Omni Flash 1.2. Each family turns our form
// (the catalog schema in data/fal-catalog.json) into the host's request; the host's own names stay out of what a person
// reads (the model's real name and maker are shown, owner rule Dec 6 2026; the host is not).

export type FalFamily = "seedream55" | "nanoBananaPro" | "gptImage26" | "veo31" | "omniFlash";
export function falFamily(endpoint: string): FalFamily | null {
  if (endpoint.startsWith("bytedance/seedream/v5.5/")) return "seedream55";
  if (endpoint.startsWith("fal-ai/nano-banana-pro")) return "nanoBananaPro";
  if (endpoint.startsWith("openai/gpt-image-2.6/")) return "gptImage26";
  if (endpoint.startsWith("fal-ai/veo3.1/")) return "veo31";
  if (endpoint.startsWith("google/gemini-omni-flash/")) return "omniFlash";
  return null;
}

/** GPT Image's sizes are named shapes; ours are ratios. */
const GPT_SIZE: Record<string, string> = { "1:1": "square_hd", "4:3": "landscape_4_3", "3:4": "portrait_4_3", "16:9": "landscape_16_9", "9:16": "portrait_16_9", auto: "auto" };

/** A setting the host cannot take, said before anything is charged (quote time). */
export function falCheck(endpoint: string, params: Record<string, any>, hasImages: boolean): void {
  const fam = falFamily(endpoint);
  if (fam === "seedream55") { falSize(params.resolution ?? "2k", params.aspect_ratio ?? (hasImages ? "auto" : "1:1")); return; }
  if (fam === "gptImage26" && params.aspect_ratio && !GPT_SIZE[params.aspect_ratio]) throw new FalSizeError(`aspect_ratio must be one of ${Object.keys(GPT_SIZE).join(", ")}`);
  if (fam === "veo31" && endpoint.includes("/lite") && params.resolution === "4k") throw new FalSizeError("4K is not offered on Veo 3.1 Lite");
}

/** The host's request for any model on it: `media` holds the signed URLs by our field name. */
export function falRequest(endpoint: string, params: Record<string, any>, media: Record<string, string[]>): Record<string, any> {
  const fam = falFamily(endpoint);
  const images = media.image_urls ?? [], first = (media.image_url ?? [])[0], last = (media.end_image_url ?? [])[0];
  const prompt = String(params.prompt ?? "");
  const n = (max: number) => Math.max(1, Math.min(max, Math.floor(Number(params.num_images ?? 1)) || 1));
  switch (fam) {
    case "seedream55": return falBody(params, images.length ? images : null);
    case "nanoBananaPro": {
      const b: Record<string, any> = { prompt, resolution: String(params.resolution ?? "2K").toUpperCase(), aspect_ratio: params.aspect_ratio ?? (images.length ? "auto" : "1:1"),
        num_images: n(4), output_format: "png", sync_mode: false, limit_generations: true };
      if (images.length) b.image_urls = images.slice(-14);
      return b;
    }
    case "gptImage26": {
      const transparent = params.background === "transparent";
      const b: Record<string, any> = { prompt, image_size: GPT_SIZE[params.aspect_ratio ?? (images.length ? "auto" : "1:1")] ?? "auto", quality: params.quality ?? "high",
        num_images: n(4), output_format: transparent ? "png" : "jpeg", enable_safety_checker: true, sync_mode: false };
      if (params.background && params.background !== "auto") b.background = params.background;
      if (images.length) b.image_urls = images.slice(-10);
      return b;
    }
    case "veo31": {
      const secs = [4, 6, 8].includes(Number(params.duration)) ? Number(params.duration) : 8;
      const b: Record<string, any> = { prompt, duration: `${secs}s`, resolution: params.resolution ?? "720p", generate_audio: true, aspect_ratio: params.aspect_ratio ?? (first ? "auto" : "16:9") };
      if (first) b.image_url = first;
      return b;
    }
    case "omniFlash": {
      const b: Record<string, any> = { prompt, duration: Math.max(4, Math.min(10, Math.round(Number(params.duration ?? 8)) || 8)), resolution: params.resolution ?? "720p", aspect_ratio: params.aspect_ratio ?? "16:9" };
      if (first) b.image_url = first;
      if (last) b.end_image_url = last;
      return b;
    }
    default: throw new RecastError("recast_rejected", `no request mapping for ${endpoint}`);
  }
}
